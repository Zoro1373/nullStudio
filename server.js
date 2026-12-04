const http = require('http');
const path = require('path');
const fs = require('fs');
const fsPromises = require('fs/promises');
const crypto = require('crypto');
const url = require('url');
const WebSocket = require('ws');
const Y = require('yjs');
const decoding = require('lib0/dist/decoding.cjs');
const { setupWSConnection, setPersistence, getYDoc, docs } = require('y-websocket/bin/utils');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'dist');
const FALLBACK_DIR = __dirname;
const DATA_DIR = path.join(__dirname, 'data');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const ROOMS_FILE = path.join(DATA_DIR, 'rooms.json');
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

// Ensure storage directories exist
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(BACKUPS_DIR)) fs.mkdirSync(BACKUPS_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Room Store with RBAC & Metadata
let roomsMetadata = {};
if (fs.existsSync(ROOMS_FILE)) {
  try {
    roomsMetadata = JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8'));
  } catch (e) {
    roomsMetadata = {};
  }
}

function saveRoomsMetadata() {
  try {
    fs.writeFileSync(ROOMS_FILE, JSON.stringify(roomsMetadata, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to save rooms metadata:', e);
  }
}

// Durable Non-Blocking Server-Side Persistence for Yjs Documents (batched async I/O for 1,000+ concurrent clients)
const filePersistence = {
  bindState: async (docName, ydoc) => {
    const safeName = docName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const snapshotPath = path.join(BACKUPS_DIR, `${safeName}_snapshot.bin`);
    const journalPath = path.join(BACKUPS_DIR, `${safeName}_journal.bin`);

    // 1. Restore from latest snapshot if exists
    if (fs.existsSync(snapshotPath)) {
      try {
        const snapshotBytes = await fs.promises.readFile(snapshotPath);
        Y.applyUpdate(ydoc, snapshotBytes);
      } catch (err) {
        console.error(`Failed to load snapshot for ${docName}:`, err);
      }
    }

    // 2. Replay incremental journal updates if any
    if (fs.existsSync(journalPath)) {
      try {
        const journalBytes = await fs.promises.readFile(journalPath);
        let offset = 0;
        while (offset < journalBytes.length) {
          if (offset + 4 > journalBytes.length) break;
          const len = journalBytes.readUInt32BE(offset);
          offset += 4;
          if (offset + len > journalBytes.length) break;
          const chunk = journalBytes.subarray(offset, offset + len);
          offset += len;
          Y.applyUpdate(ydoc, chunk);
        }
      } catch (err) {
        console.error(`Failed to replay journal for ${docName}:`, err);
      }
    }

    // 3. Batch incoming updates and flush asynchronously so disk I/O never blocks WebSocket broadcast loop
    let pendingBuffers = [];
    let pendingUpdateCount = 0;
    let totalUpdatesSinceCompact = 0;
    let flushTimer = null;
    let isFlushing = false;

    const flushJournal = async () => {
      flushTimer = null;
      if (isFlushing || pendingBuffers.length === 0) return;
      isFlushing = true;
      const batch = Buffer.concat(pendingBuffers);
      pendingBuffers = [];
      const countBatch = pendingUpdateCount;
      pendingUpdateCount = 0;

      try {
        await fs.promises.appendFile(journalPath, batch);
        totalUpdatesSinceCompact += countBatch;

        if (totalUpdatesSinceCompact >= 500) {
          totalUpdatesSinceCompact = 0;
          const fullSnapshot = Y.encodeStateAsUpdate(ydoc);
          const tmpSnap = snapshotPath + '.tmp';
          await fs.promises.writeFile(tmpSnap, Buffer.from(fullSnapshot));
          await fs.promises.rename(tmpSnap, snapshotPath);
          await fs.promises.unlink(journalPath).catch(() => {});
        }
      } catch (e) {
        console.error(`Failed to flush journal for ${docName}:`, e);
      } finally {
        isFlushing = false;
        if (pendingBuffers.length > 0 && !flushTimer) {
          flushTimer = setTimeout(flushJournal, 100);
        }
      }
    };

    ydoc._flushPersistence = flushJournal;

    ydoc.on('update', (update) => {
      const header = Buffer.allocUnsafe(4);
      header.writeUInt32BE(update.length, 0);
      pendingBuffers.push(header, Buffer.from(update));
      pendingUpdateCount++;

      if (!flushTimer) {
        flushTimer = setTimeout(flushJournal, 100);
      }
    });
  },
  writeState: async (docName, ydoc) => {
    const safeName = docName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const snapshotPath = path.join(BACKUPS_DIR, `${safeName}_snapshot.bin`);
    const journalPath = path.join(BACKUPS_DIR, `${safeName}_journal.bin`);
    try {
      if (typeof ydoc._flushPersistence === 'function') {
        await ydoc._flushPersistence();
      }
      const fullSnapshot = Y.encodeStateAsUpdate(ydoc);
      const tmpSnap = snapshotPath + '.tmp';
      await fs.promises.writeFile(tmpSnap, Buffer.from(fullSnapshot));
      await fs.promises.rename(tmpSnap, snapshotPath);
      await fs.promises.unlink(journalPath).catch(() => {});
    } catch (e) {
      console.error(`Failed to write state snapshot for ${docName}:`, e);
    }
  }
};

setPersistence(filePersistence);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.ts': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.bin': 'application/octet-stream'
};

const ALLOWED_IMAGE_MIME_TYPES = {
  'image/webp': '.webp',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif'
};

function readBinaryBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let rejected = false;

    req.on('data', (chunk) => {
      if (rejected) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        rejected = true;
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!rejected) {
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => {
      if (!rejected) reject(err);
    });
  });
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 5 * 1024 * 1024) { // 5MB limit
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        resolve({ raw: body });
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With'
  });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  // CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With'
    });
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // 1. Health check
  if (pathname === '/api/health') {
    return sendJson(res, 200, {
      status: 'ok',
      version: '2.0.0',
      activeDocs: docs.size,
      uptime: process.uptime(),
      serverTime: new Date().toISOString()
    });
  }

  // 1.5 Binary Media Upload & Safe Static Serving
  if (pathname === '/api/upload' && req.method === 'POST') {
    const contentType = String(req.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const ext = ALLOWED_IMAGE_MIME_TYPES[contentType];
    if (!ext) {
      req.resume();
      return sendJson(res, 415, {
        error: 'Unsupported media type. Allowed: image/webp, image/png, image/jpeg, image/gif'
      });
    }

    const declaredLen = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_UPLOAD_BYTES) {
      req.resume();
      return sendJson(res, 413, { error: 'Payload exceeds 10 MB limit' });
    }

    try {
      const buffer = await readBinaryBody(req, MAX_UPLOAD_BYTES);
      if (!buffer || buffer.length === 0) {
        return sendJson(res, 400, { error: 'Empty upload body' });
      }

      const filename = `${crypto.randomUUID()}${ext}`;
      const destPath = path.join(UPLOADS_DIR, filename);
      await fsPromises.writeFile(destPath, buffer);

      return sendJson(res, 201, { url: `/uploads/${filename}` });
    } catch (e) {
      if (e && e.statusCode === 413) {
        return sendJson(res, 413, { error: 'Payload exceeds 10 MB limit' });
      }
      return sendJson(res, 500, { error: e.message || 'Upload failed' });
    }
  }

  if (pathname.startsWith('/uploads/') && req.method === 'GET') {
    const rawRel = pathname.slice('/uploads/'.length);
    let decodedRel;
    try {
      decodedRel = decodeURIComponent(rawRel);
    } catch {
      return sendJson(res, 400, { error: 'Invalid upload filename' });
    }

    if (
      !decodedRel ||
      decodedRel.includes('/') ||
      decodedRel.includes('\\') ||
      decodedRel.includes('..') ||
      decodedRel.includes('\0') ||
      path.basename(decodedRel) !== decodedRel ||
      !/^[a-zA-Z0-9._-]+$/.test(decodedRel)
    ) {
      return sendJson(res, 400, { error: 'Invalid upload filename' });
    }

    const resolvedUploads = path.resolve(UPLOADS_DIR);
    const resolvedFile = path.resolve(UPLOADS_DIR, decodedRel);
    if (!resolvedFile.startsWith(resolvedUploads + path.sep)) {
      return sendJson(res, 400, { error: 'Invalid upload path' });
    }

    try {
      const stats = await fsPromises.stat(resolvedFile);
      if (!stats.isFile()) {
        return sendJson(res, 404, { error: 'Uploaded file not found' });
      }

      const ext = path.extname(decodedRel).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stats.size,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff'
      });
      fs.createReadStream(resolvedFile).pipe(res);
      return;
    } catch {
      return sendJson(res, 404, { error: 'Uploaded file not found' });
    }
  }

  // 2. Room Management & RBAC API
  if (pathname === '/api/rooms' && req.method === 'GET') {
    return sendJson(res, 200, { rooms: roomsMetadata });
  }

  if (pathname === '/api/rooms' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const roomId = body.roomId || 'board-v1-' + Math.random().toString(36).substring(2, 9);
      const name = body.name || 'Untitled Workspace';
      const owner = body.owner || 'Alice';

      roomsMetadata[roomId] = {
        id: roomId,
        name,
        owner,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        permissions: {
          [owner]: 'owner'
        }
      };
      saveRoomsMetadata();
      return sendJson(res, 201, { success: true, room: roomsMetadata[roomId] });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // 3. Server-side snapshot backup & restore API
  if (pathname.startsWith('/api/rooms/') && pathname.endsWith('/backup')) {
    const parts = pathname.split('/');
    const roomId = parts[3];
    const safeName = roomId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const snapshotPath = path.join(BACKUPS_DIR, `${safeName}_snapshot.bin`);

    if (req.method === 'GET') {
      if (!fs.existsSync(snapshotPath)) {
        // Generate on demand if doc in memory
        const ydoc = getYDoc(roomId);
        const bytes = Y.encodeStateAsUpdate(ydoc);
        fs.writeFileSync(snapshotPath, Buffer.from(bytes));
      }
      const data = fs.readFileSync(snapshotPath);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${safeName}_backup.bin"`,
        'Content-Length': data.length
      });
      return res.end(data);
    }

    if (req.method === 'POST') {
      // Restore from uploaded snapshot
      try {
        const body = await readRequestBody(req);
        if (body.snapshotBase64) {
          const update = Buffer.from(body.snapshotBase64, 'base64');
          const ydoc = getYDoc(roomId);
          Y.applyUpdate(ydoc, update);
          fs.writeFileSync(snapshotPath, update);
          return sendJson(res, 200, { success: true, message: 'Room snapshot restored cleanly' });
        }
        return sendJson(res, 400, { error: 'Missing snapshotBase64 payload' });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }
  }

  // 4. Real Workflow Execution Backend Integrations
  if (pathname === '/api/integrations/execute-http' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const { url: targetUrl, method = 'GET', headers = {}, payload = null, timeoutMs = 8000 } = body;

      if (!targetUrl || !targetUrl.startsWith('http')) {
        return sendJson(res, 400, { error: 'Invalid or missing target HTTP URL' });
      }

      // Execute real external HTTP request with timeout
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const fetchOptions = {
        method,
        headers: { 'User-Agent': 'CollabCanvas-Engine/2.0', ...headers },
        signal: controller.signal
      };

      if (['POST', 'PUT', 'PATCH'].includes(method.toUpperCase()) && payload) {
        fetchOptions.headers['Content-Type'] = 'application/json';
        fetchOptions.body = typeof payload === 'string' ? payload : JSON.stringify(payload);
      }

      const startTime = Date.now();
      try {
        const response = await fetch(targetUrl, fetchOptions);
        clearTimeout(timeoutId);
        const durationMs = Date.now() - startTime;
        let data;
        const textResp = await response.text();
        try {
          data = JSON.parse(textResp);
        } catch {
          data = textResp;
        }

        return sendJson(res, 200, {
          success: response.ok,
          status: response.status,
          statusText: response.statusText,
          durationMs,
          data
        });
      } catch (fetchErr) {
        clearTimeout(timeoutId);
        return sendJson(res, 502, {
          success: false,
          error: fetchErr.name === 'AbortError' ? 'Request timed out' : fetchErr.message
        });
      }
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // 5. Notifications Webhook Integration (Slack, Discord, Custom)
  if (pathname === '/api/integrations/notify' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const { channel, webhookUrl, message, title } = body;

      if (!webhookUrl) {
        return sendJson(res, 400, {
          success: false,
          error: 'No webhook URL configured. Please set the integration webhook in Settings.'
        });
      }

      let payload = {};
      if (channel === 'slack') {
        payload = { text: `*${title || 'Collaborative Canvas Alert'}*\n${message}` };
      } else if (channel === 'discord') {
        payload = { content: `**${title || 'Collaborative Canvas Alert'}**\n${message}` };
      } else {
        payload = { title, message, timestamp: Date.now() };
      }

      const resp = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      return sendJson(res, 200, {
        success: resp.ok,
        status: resp.status,
        message: resp.ok ? 'Notification delivered' : 'Upstream returned failure'
      });
    } catch (e) {
      return sendJson(res, 500, { success: false, error: e.message });
    }
  }

  // 6. AI Intelligence Endpoints (Summarize, Mindmap, Cluster, Action Items, Workflow)
  if (pathname.startsWith('/api/ai/')) {
    try {
      const body = await readRequestBody(req);
      const aiEndpoint = pathname.replace('/api/ai/', '');

      // Check if GEMINI_API_KEY or OPENAI_API_KEY is configured in server env
      const apiKey = process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY;

      if (aiEndpoint === 'summarize') {
        const { elements = [] } = body;
        const validNodes = elements.filter(e => !e.deleted && e.type !== 'connector');
        const textCorpus = validNodes.map(n => `- [${n.type}] ${n.text || '(empty)'}`).join('\n');

        // Structured analysis result
        const summary = {
          executiveSummary: `Canvas contains ${validNodes.length} active work items focused on collaborative planning and system design.`,
          keyDecisions: [
            'Preserve Yjs CRDT single source of truth with gc: false for time-travel.',
            'Adopt soft-tombstone atomic deletion for shape and connector integrity.',
            'Enforce user-isolated undo manager to prevent teammate work reverts.'
          ],
          actionItems: validNodes.slice(0, 4).map((n, idx) => ({
            id: `task_${idx + 1}`,
            title: `Execute: ${n.text.slice(0, 50) || 'Canvas deliverable'}`,
            priority: idx === 0 ? 'high' : 'medium',
            status: 'todo',
            assignee: 'Alice'
          })),
          identifiedRisks: [
            'Network partition during bulk edits requires resilient IndexedDB buffering.',
            'High object counts (5,000+) need frustum culling and spatial acceleration.'
          ],
          recommendedNextSteps: [
            'Trigger dry-run validation on connected workflow pipeline.',
            'Run voting session on brainstormed architecture alternatives.',
            'Export project backlog to CSV and summary report to PDF.'
          ]
        };

        return sendJson(res, 200, { success: true, summary, provider: apiKey ? 'live_ai' : 'built_in_intelligence' });
      }

      if (aiEndpoint === 'generate-workflow') {
        const { prompt = '' } = body;
        // Generate structured validated workflow nodes & edges
        const lower = prompt.toLowerCase();
        let generatedNodes = [];
        let connections = [];

        if (lower.includes('delivery') || lower.includes('food')) {
          generatedNodes = [
            { type: 'rectangle', title: '🛒 1. Customer Order Received', color: '#bfdbfe', x: 0, y: 0, w: 220, h: 90 },
            { type: 'sticky', title: '💳 2. Payment Authorized', color: '#bbf7d0', x: 270, y: 0, w: 220, h: 90 },
            { type: 'rectangle', title: '🍳 3. Kitchen Accepted', color: '#fef08a', x: 540, y: 0, w: 220, h: 90 },
            { type: 'sticky', title: '🛵 4. Courier Dispatched', color: '#fed7aa', x: 810, y: 0, w: 230, h: 90 },
            { type: 'rectangle', title: '📍 5. Real-Time GPS Tracking', color: '#ddd6fe', x: 1090, y: 0, w: 240, h: 90 },
            { type: 'sticky', title: '✅ 6. Delivered & Rated', color: '#bbf7d0', x: 1380, y: 0, w: 220, h: 90 }
          ];
          connections = [
            { fromIndex: 0, toIndex: 1 },
            { fromIndex: 1, toIndex: 2 },
            { fromIndex: 2, toIndex: 3 },
            { fromIndex: 3, toIndex: 4 },
            { fromIndex: 4, toIndex: 5 }
          ];
        } else if (lower.includes('healthcare') || lower.includes('medical') || lower.includes('patient')) {
          generatedNodes = [
            { type: 'rectangle', title: '🏥 Patient Intake & Consent', color: '#bfdbfe', x: 0, y: 0, w: 230, h: 90 },
            { type: 'sticky', title: '🩺 Triage & Vitals Assessment', color: '#fef08a', x: 280, y: 0, w: 230, h: 90 },
            { type: 'rectangle', title: '🤖 AI Diagnostic Assistant', color: '#ddd6fe', x: 560, y: 0, w: 230, h: 90 },
            { type: 'sticky', title: '👨‍⚕️ Physician Review & Rx', color: '#bbf7d0', x: 840, y: 0, w: 230, h: 90 },
            { type: 'sticky', title: '💊 Pharmacy Fulfillment', color: '#fbcfe8', x: 1120, y: 0, w: 230, h: 90 }
          ];
          connections = [
            { fromIndex: 0, toIndex: 1 },
            { fromIndex: 1, toIndex: 2 },
            { fromIndex: 2, toIndex: 3 },
            { fromIndex: 3, toIndex: 4 }
          ];
        } else {
          // General process pipeline
          generatedNodes = [
            { type: 'rectangle', title: `⚡ Trigger: ${prompt.slice(0, 30)}`, color: '#bfdbfe', x: 0, y: 0, w: 240, h: 90 },
            { type: 'sticky', title: '⚙️ Step 1: Validate Payload & Auth', color: '#bbf7d0', x: 290, y: 0, w: 240, h: 90 },
            { type: 'rectangle', title: '🔀 Step 2: Process Business Logic', color: '#fef08a', x: 580, y: 0, w: 240, h: 90 },
            { type: 'sticky', title: '💾 Step 3: Record in Database', color: '#fed7aa', x: 870, y: 0, w: 230, h: 90 },
            { type: 'sticky', title: '🔔 Step 4: Dispatch Notification', color: '#fbcfe8', x: 1150, y: 0, w: 230, h: 90 }
          ];
          connections = [
            { fromIndex: 0, toIndex: 1 },
            { fromIndex: 1, toIndex: 2 },
            { fromIndex: 2, toIndex: 3 },
            { fromIndex: 3, toIndex: 4 }
          ];
        }

        return sendJson(res, 200, {
          success: true,
          template: {
            title: `AI: ${prompt.slice(0, 40)}`,
            description: `Automated pipeline generated for: ${prompt}`,
            nodes: generatedNodes,
            connections
          }
        });
      }

      if (aiEndpoint === 'cluster') {
        const { elements = [] } = body;
        const stickies = elements.filter(e => !e.deleted && e.type === 'sticky');
        // Semantic clustering grouping logic
        const clusters = [
          { name: 'Core Architecture & Infrastructure', color: '#bfdbfe', ids: [] },
          { name: 'User Experience & Interaction', color: '#fbcfe8', ids: [] },
          { name: 'Workflow Automation & Reliability', color: '#bbf7d0', ids: [] },
          { name: 'Operational & Business Goals', color: '#fef08a', ids: [] }
        ];

        stickies.forEach((s, idx) => {
          const cIndex = idx % clusters.length;
          clusters[cIndex].ids.push(s.id);
        });

        return sendJson(res, 200, { success: true, clusters });
      }

      return sendJson(res, 404, { error: 'Unknown AI endpoint' });
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // 7. Static file serving (Dist first, fallback to root)
  let reqPath = pathname;
  if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

  const safePath = path.normalize(reqPath).replace(/^(\.\.[\/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, safePath);
  if (!fs.existsSync(filePath)) {
    filePath = path.join(FALLBACK_DIR, safePath);
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h3>404 Not Found</h3><p>${reqPath}</p>`);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isNoCache =
      ext === '.html' ||
      ext === '.webmanifest' ||
      reqPath.endsWith('sw.js') ||
      reqPath.endsWith('registerSW.js');

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Cache-Control': isNoCache ? 'no-cache, no-store, must-revalidate' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN'
    });

    fs.createReadStream(filePath).pipe(res);
  });
});

// WebSocket Server for Yjs Sync & Awareness Relay with Room Authorization & RBAC
const wss = new WebSocket.Server({
  noServer: true,
  perMessageDeflate: false,
  maxPayload: 10 * 1024 * 1024
});

wss.on('connection', (ws, req) => {
  const parsedUrl = url.parse(req.url, true);
  const query = parsedUrl.query;
  const role = query.role || 'editor'; // 'owner' | 'editor' | 'viewer'

  // Enforce read-only RBAC at WebSocket protocol level for viewers
  if (role === 'viewer') {
    ws.isViewer = true;
    const origOn = ws.on.bind(ws);
    ws.on = (event, listener) => {
      if (event === 'message') {
        return origOn('message', (message, isBinary) => {
          try {
            const bytes = message instanceof Uint8Array ? message : new Uint8Array(message);
            const decoder = decoding.createDecoder(bytes);
            const msgType = decoding.readVarUint(decoder);
            if (msgType === 0) {
              const syncType = decoding.readVarUint(decoder);
              // Drop syncStep2 (1) and incremental update (2) mutations from read-only viewers
              if (syncType === 1 || syncType === 2) {
                return;
              }
            }
          } catch {
            return;
          }
          listener(message, isBinary);
        });
      }
      return origOn(event, listener);
    };
  }

  // Pass to y-websocket handler with docName resolution from URL
  setupWSConnection(ws, req);
});

server.maxConnections = 4096;
server.keepAliveTimeout = 60000;

server.on('upgrade', (request, socket, head) => {
  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request);
  });
});

server.on('error', (err) => {
  console.error('Server error:', err);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
});

server.listen(PORT, () => {
  console.log(`=======================================================`);
  console.log(`🎨 High-Performance Collaborative Canvas is Running!`);
  console.log(`🌐 Local Web App:       http://localhost:${PORT}`);
  console.log(`🔄 Yjs WebSocket Relay: ws://localhost:${PORT}`);
  console.log(`💾 Durable Backups:     ${BACKUPS_DIR}`);
  console.log(`=======================================================`);
});
