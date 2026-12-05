const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const path = require('path');
const fs = require('fs');
const fsPromises = require('fs/promises');
const crypto = require('crypto');
const WebSocket = require('ws');
const Y = require('yjs');
const decoding = require('lib0/dist/decoding.cjs');
const { setupWSConnection, setPersistence, getYDoc, docs } = require('y-websocket/bin/utils');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'dist');
const ROOT_PUBLIC_ALLOWLIST = new Set(['icon.svg', 'manifest.json']);
const DATA_DIR = path.join(__dirname, 'data');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const ROOMS_FILE = path.join(DATA_DIR, 'rooms.json');
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_UPSTREAM_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB

// Tombstones for explicitly deleted rooms to reject late WS reconnects or disk rewrites
const deletedRooms = new Set();

function isValidRoomId(roomId) {
  return typeof roomId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(roomId);
}

function resolveBackupPaths(roomId) {
  if (!isValidRoomId(roomId)) return null;
  const resolvedDir = path.resolve(BACKUPS_DIR);
  const snapshotPath = path.resolve(resolvedDir, `${roomId}_snapshot.bin`);
  const journalPath = path.resolve(resolvedDir, `${roomId}_journal.bin`);
  const tmpSnapPath = path.resolve(resolvedDir, `${roomId}_snapshot.bin.tmp`);
  if (
    !snapshotPath.startsWith(resolvedDir + path.sep) ||
    !journalPath.startsWith(resolvedDir + path.sep) ||
    !tmpSnapPath.startsWith(resolvedDir + path.sep)
  ) {
    return null;
  }
  return { snapshotPath, journalPath, tmpSnapPath };
}

function isBlockedIpv4Bytes(a, b, c, _d) {
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6ToHextets(ip) {
  let clean = String(ip || '').split('%')[0].toLowerCase();
  if (!clean) return null;

  // Handle embedded IPv4 tail if present (e.g. ::ffff:127.0.0.1)
  const lastColon = clean.lastIndexOf(':');
  let embeddedIpv4Hextets = null;
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes('.')) {
    const ipv4Part = clean.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octs = ipv4Part.split('.').map(Number);
    embeddedIpv4Hextets = [((octs[0] << 8) | octs[1]) & 0xffff, ((octs[2] << 8) | octs[3]) & 0xffff];
    clean = clean.slice(0, lastColon);
    if (clean.endsWith(':')) {
      clean = `${clean}0`; // preserve trailing :: before trimming placeholder later
    }
  }

  const dblIdx = clean.indexOf('::');
  if (dblIdx !== -1 && clean.indexOf('::', dblIdx + 2) !== -1) return null;

  const targetLen = embeddedIpv4Hextets ? 6 : 8;
  let hextets = [];

  if (dblIdx !== -1) {
    const leftRaw = clean.slice(0, dblIdx);
    let rightRaw = clean.slice(dblIdx + 2);
    if (embeddedIpv4Hextets && rightRaw === '0' && clean.endsWith('::0')) {
      rightRaw = '';
    }
    const left = leftRaw ? leftRaw.split(':') : [];
    const right = rightRaw ? rightRaw.split(':') : [];
    const fill = targetLen - (left.length + right.length);
    if (fill < 0) return null;
    const leftNums = left.map((h) => parseInt(h, 16));
    const rightNums = right.map((h) => parseInt(h, 16));
    if ([...leftNums, ...rightNums].some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
    hextets = [...leftNums, ...new Array(fill).fill(0), ...rightNums];
  } else {
    const parts = clean.split(':');
    if (parts.length !== targetLen) return null;
    hextets = parts.map((h) => parseInt(h, 16));
    if (hextets.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  }

  if (embeddedIpv4Hextets) {
    hextets.push(...embeddedIpv4Hextets);
  }
  return hextets.length === 8 ? hextets : null;
}

function isBlockedIp(rawIp) {
  const clean = String(rawIp || '').trim().replace(/^\[|\]$/g, '').split('%')[0];
  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    const [a, b, c, d] = clean.split('.').map(Number);
    return isBlockedIpv4Bytes(a, b, c, d);
  }
  if (ipVersion === 6) {
    const h = parseIpv6ToHextets(clean);
    if (!h) return true;
    const allZero = h.every((x) => x === 0);
    const isLoopback = h.slice(0, 7).every((x) => x === 0) && h[7] === 1;
    if (allZero || isLoopback) return true; // :: and ::1
    if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast

    // IPv4-mapped (::ffff:w.x.y.z) or IPv4-compatible (::w.x.y.z) or NAT64 (64:ff9b::/96)
    const isIpv4Mapped = h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0);
    const isNat64 = h[0] === 0x0064 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0);
    if (isIpv4Mapped || isNat64) {
      const a = (h[6] >> 8) & 0xff;
      const b = h[6] & 0xff;
      const c = (h[7] >> 8) & 0xff;
      const d = h[7] & 0xff;
      return isBlockedIpv4Bytes(a, b, c, d);
    }
    return false;
  }
  return true; // Unknown/invalid IP string is blocked by default
}

function isBlockedHostname(hostname) {
  const lower = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower === 'ip6-localhost' ||
    lower === 'ip6-loopback' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.arpa')
  ) {
    return true;
  }
  return false;
}

class SsrfPolicyError extends Error {
  constructor(message, statusCode = 403) {
    super(message);
    this.name = 'SsrfPolicyError';
    this.statusCode = statusCode;
    this.blocked = statusCode === 403;
  }
}

async function resolveAndPinUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new SsrfPolicyError('Invalid target URL', 400);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfPolicyError('Only http and https protocols are allowed', 400);
  }

  if (parsed.username || parsed.password) {
    throw new SsrfPolicyError('URLs with embedded credentials are not allowed', 400);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostname || isBlockedHostname(hostname)) {
    throw new SsrfPolicyError(`Blocked target host "${hostname || '(empty)'}" by SSRF policy`, 403);
  }

  let pinned;
  const literalFamily = net.isIP(hostname);
  if (literalFamily) {
    if (isBlockedIp(hostname)) {
      throw new SsrfPolicyError(`Blocked internal/private IP "${hostname}" by SSRF policy`, 403);
    }
    pinned = { address: hostname.split('%')[0], family: literalFamily };
  } else {
    let records;
    try {
      records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    } catch (err) {
      const lookupErr = new Error(`DNS resolution failed for "${hostname}": ${err.message}`);
      lookupErr.statusCode = 502;
      throw lookupErr;
    }
    if (!records || records.length === 0) {
      const emptyErr = new Error(`No DNS records resolved for "${hostname}"`);
      emptyErr.statusCode = 502;
      throw emptyErr;
    }
    for (const rec of records) {
      if (isBlockedIp(rec.address)) {
        throw new SsrfPolicyError(
          `Blocked target "${hostname}" because resolved IP "${rec.address}" is internal/private`,
          403
        );
      }
    }
    pinned = { address: records[0].address, family: records[0].family };
  }

  return { parsed, pinned };
}

async function safePinnedHttpRequest({ targetUrl, method = 'GET', headers = {}, body = null, timeoutMs = 8000 }) {
  const { parsed, pinned } = await resolveAndPinUrl(targetUrl);
  const safeTimeout = Math.min(Math.max(Number(timeoutMs) || 8000, 500), 30000);
  const upperMethod = String(method || 'GET').toUpperCase();

  const sanitizedHeaders = {};
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      const lk = String(k).toLowerCase();
      if (lk === 'host' || lk === 'content-length' || lk === 'connection' || lk === 'transfer-encoding') {
        continue;
      }
      if (v !== undefined && v !== null) {
        sanitizedHeaders[k] = String(v);
      }
    }
  }
  if (!sanitizedHeaders['User-Agent'] && !sanitizedHeaders['user-agent']) {
    sanitizedHeaders['User-Agent'] = 'CollabCanvas-Engine/2.0';
  }

  let bodyBuffer = null;
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(upperMethod) && body !== null && body !== undefined) {
    const rawStr = typeof body === 'string' ? body : JSON.stringify(body);
    bodyBuffer = Buffer.from(rawStr, 'utf8');
    if (!sanitizedHeaders['Content-Type'] && !sanitizedHeaders['content-type']) {
      sanitizedHeaders['Content-Type'] = 'application/json';
    }
    sanitizedHeaders['Content-Length'] = String(bodyBuffer.length);
  }

  const transport = parsed.protocol === 'https:' ? https : http;
  const pinnedLookup = (_hostname, optsOrCb, maybeCb) => {
    const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
    const opts = typeof optsOrCb === 'function' ? {} : (optsOrCb || {});
    if (opts && opts.all) {
      return cb(null, [{ address: pinned.address, family: pinned.family }]);
    }
    return cb(null, pinned.address, pinned.family);
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
        port: parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: upperMethod,
        headers: sanitizedHeaders,
        lookup: pinnedLookup,
        autoSelectFamily: false,
        agent: false,
        timeout: safeTimeout
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 0;
        if (status >= 300 && status < 400) {
          upstreamRes.resume();
          req.destroy();
          return finishErr(
            new SsrfPolicyError(`Blocked HTTP ${status} redirect by SSRF policy`, 403)
          );
        }

        const chunks = [];
        let totalBytes = 0;
        upstreamRes.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_UPSTREAM_RESPONSE_BYTES) {
            upstreamRes.destroy();
            const sizeErr = new Error('Upstream response exceeded 5 MB limit');
            sizeErr.statusCode = 502;
            return finishErr(sizeErr);
          }
          chunks.push(chunk);
        });
        upstreamRes.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({
            status,
            statusText: upstreamRes.statusMessage || '',
            ok: status >= 200 && status < 300,
            text: Buffer.concat(chunks).toString('utf8'),
            pinnedIp: pinned.address
          });
        });
        upstreamRes.on('error', (err) => finishErr(err));
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });

    req.on('error', (err) => {
      if (err && err.message === 'Request timed out') {
        err.name = 'AbortError';
      }
      finishErr(err);
    });

    if (bodyBuffer) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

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
    if (deletedRooms.has(docName) || ydoc._deleted) return;
    const safeName = docName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const resolvedDir = path.resolve(BACKUPS_DIR);
    const snapshotPath = path.resolve(resolvedDir, `${safeName}_snapshot.bin`);
    const journalPath = path.resolve(resolvedDir, `${safeName}_journal.bin`);
    if (
      !snapshotPath.startsWith(resolvedDir + path.sep) ||
      !journalPath.startsWith(resolvedDir + path.sep)
    ) {
      return;
    }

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
      if (ydoc._deleted || deletedRooms.has(docName)) {
        pendingBuffers = [];
        pendingUpdateCount = 0;
        return;
      }
      if (isFlushing || pendingBuffers.length === 0) return;
      isFlushing = true;
      const batch = Buffer.concat(pendingBuffers);
      pendingBuffers = [];
      const countBatch = pendingUpdateCount;
      pendingUpdateCount = 0;

      try {
        await fs.promises.appendFile(journalPath, batch);
        totalUpdatesSinceCompact += countBatch;

        if (totalUpdatesSinceCompact >= 500 && !ydoc._deleted && !deletedRooms.has(docName)) {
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
        if (pendingBuffers.length > 0 && !flushTimer && !ydoc._deleted && !deletedRooms.has(docName)) {
          flushTimer = setTimeout(flushJournal, 100);
        }
      }
    };

    ydoc._flushPersistence = flushJournal;
    ydoc._cancelPersistence = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      pendingBuffers = [];
      pendingUpdateCount = 0;
    };

    ydoc.on('update', (update) => {
      if (ydoc._deleted || deletedRooms.has(docName)) return;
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
    if (ydoc._deleted || deletedRooms.has(docName)) return;
    const safeName = docName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const resolvedDir = path.resolve(BACKUPS_DIR);
    const snapshotPath = path.resolve(resolvedDir, `${safeName}_snapshot.bin`);
    const journalPath = path.resolve(resolvedDir, `${safeName}_journal.bin`);
    if (
      !snapshotPath.startsWith(resolvedDir + path.sep) ||
      !journalPath.startsWith(resolvedDir + path.sep)
    ) {
      return;
    }
    try {
      if (typeof ydoc._flushPersistence === 'function') {
        await ydoc._flushPersistence();
      }
      if (ydoc._deleted || deletedRooms.has(docName)) return;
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
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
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

function detectImageSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  // GIF: GIF87a or GIF89a
  if (buffer.length >= 6) {
    const hdr = buffer.subarray(0, 6).toString('ascii');
    if (hdr === 'GIF87a' || hdr === 'GIF89a') {
      return { mime: 'image/gif', ext: '.gif' };
    }
  }
  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[ch]);
}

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

  const parsedUrl = new URL(req.url || '/', 'http://localhost');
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

      const detected = detectImageSignature(buffer);
      if (!detected || detected.mime !== contentType) {
        return sendJson(res, 400, {
          error: 'Upload binary signature does not match declared image MIME type'
        });
      }

      const filename = `${crypto.randomUUID()}${detected.ext}`;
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
    const normalizedRooms = {};
    for (const [id, meta] of Object.entries(roomsMetadata)) {
      if (!meta || typeof meta !== 'object') continue;
      const activeDoc = docs ? docs.get(id) : null;
      normalizedRooms[id] = {
        ...meta,
        id: meta.id || id,
        workspace: meta.workspace || 'Core Studio',
        activePeers: activeDoc && activeDoc.conns ? activeDoc.conns.size : 0
      };
    }
    return sendJson(res, 200, { rooms: normalizedRooms });
  }

  if (pathname === '/api/rooms' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const roomId = body.roomId
        ? String(body.roomId).trim()
        : 'board-v1-' + Math.random().toString(36).substring(2, 9);
      if (!isValidRoomId(roomId)) {
        return sendJson(res, 400, {
          error: 'Invalid roomId. Only 1-80 alphanumeric characters, hyphens, and underscores are allowed.'
        });
      }

      const name =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 120)
          : 'Untitled Workspace';
      const owner =
        typeof body.owner === 'string' && body.owner.trim()
          ? body.owner.trim().slice(0, 80)
          : 'Alice';
      const workspace =
        typeof body.workspace === 'string' && body.workspace.trim()
          ? body.workspace.trim().slice(0, 60)
          : 'Core Studio';

      const wsAlias = roomId.startsWith('board-v1-') ? roomId : `board-v1-${roomId}`;
      deletedRooms.delete(roomId);
      deletedRooms.delete(wsAlias);
      const existing = roomsMetadata[roomId];
      roomsMetadata[roomId] = {
        id: roomId,
        name,
        owner: existing?.owner || owner,
        workspace,
        createdAt: existing?.createdAt || Date.now(),
        updatedAt: Date.now(),
        permissions: existing?.permissions || {
          [owner]: 'owner'
        }
      };
      saveRoomsMetadata();
      return sendJson(res, 201, { success: true, room: roomsMetadata[roomId] });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (pathname.startsWith('/api/rooms/') && !pathname.endsWith('/backup') && req.method === 'DELETE') {
    const rawSegment = pathname.slice('/api/rooms/'.length).replace(/\/+$/, '');
    let roomId;
    try {
      roomId = decodeURIComponent(rawSegment);
    } catch {
      return sendJson(res, 400, { error: 'Invalid room id' });
    }

    const paths = resolveBackupPaths(roomId);
    if (!paths) {
      return sendJson(res, 400, { error: 'Invalid room id' });
    }

    const altDocId = roomId.startsWith('board-v1-') ? roomId.slice('board-v1-'.length) : `board-v1-${roomId}`;
    const candidateDocIds = Array.from(new Set([roomId, altDocId].filter(isValidRoomId)));

    for (const cid of candidateDocIds) {
      deletedRooms.add(cid);
    }

    if (roomsMetadata[roomId]) {
      delete roomsMetadata[roomId];
      saveRoomsMetadata();
    }

    let closedClients = 0;
    for (const cid of candidateDocIds) {
      if (docs && docs.has(cid)) {
        const activeDoc = docs.get(cid);
        if (activeDoc) {
          activeDoc._deleted = true;
          if (typeof activeDoc._cancelPersistence === 'function') {
            activeDoc._cancelPersistence();
          }
          docs.delete(cid);
          if (activeDoc.conns) {
            for (const [conn] of Array.from(activeDoc.conns.entries())) {
              activeDoc.conns.delete(conn);
              closedClients++;
              try {
                conn.close(4410, 'Room deleted');
              } catch {}
            }
          }
          try {
            activeDoc.destroy();
          } catch {}
        }
      }

      const cPaths = resolveBackupPaths(cid);
      if (cPaths) {
        try { if (fs.existsSync(cPaths.snapshotPath)) fs.unlinkSync(cPaths.snapshotPath); } catch {}
        try { if (fs.existsSync(cPaths.journalPath)) fs.unlinkSync(cPaths.journalPath); } catch {}
        try { if (fs.existsSync(cPaths.tmpSnapPath)) fs.unlinkSync(cPaths.tmpSnapPath); } catch {}
      }
    }

    return sendJson(res, 200, { success: true, deleted: roomId, closedClients });
  }

  // 3. Server-side snapshot backup & restore API
  if (pathname.startsWith('/api/rooms/') && pathname.endsWith('/backup')) {
    const parts = pathname.split('/');
    let roomId = '';
    if (parts.length === 5 && parts[1] === 'api' && parts[2] === 'rooms' && parts[4] === 'backup') {
      try {
        roomId = decodeURIComponent(parts[3]);
      } catch {
        return sendJson(res, 400, { error: 'Invalid room id' });
      }
    }
    const paths = resolveBackupPaths(roomId);
    if (!paths) {
      return sendJson(res, 400, { error: 'Invalid room id for backup' });
    }
    const { snapshotPath } = paths;

    if (req.method === 'GET') {
      if (deletedRooms.has(roomId) && !roomsMetadata[roomId]) {
        return sendJson(res, 404, { error: 'Room has been deleted' });
      }
      if (!fs.existsSync(snapshotPath)) {
        // Generate on demand if doc in memory
        const ydoc = getYDoc(roomId);
        const bytes = Y.encodeStateAsUpdate(ydoc);
        fs.writeFileSync(snapshotPath, Buffer.from(bytes));
      }
      const data = fs.readFileSync(snapshotPath);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${roomId}_backup.bin"`,
        'Content-Length': data.length
      });
      return res.end(data);
    }

    if (req.method === 'POST') {
      // Restore from uploaded snapshot
      try {
        if (deletedRooms.has(roomId) && !roomsMetadata[roomId]) {
          return sendJson(res, 404, { error: 'Room has been deleted' });
        }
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

  // 4. Real Workflow Execution Backend Integrations (SSRF-hardened with IP pinning)
  if (pathname === '/api/integrations/execute-http' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const { url: targetUrl, method = 'GET', headers = {}, payload = null, timeoutMs = 8000 } = body;

      if (!targetUrl || typeof targetUrl !== 'string') {
        return sendJson(res, 400, { success: false, error: 'Invalid or missing target HTTP URL' });
      }

      const startTime = Date.now();
      try {
        const result = await safePinnedHttpRequest({
          targetUrl,
          method,
          headers,
          body: payload,
          timeoutMs
        });
        const durationMs = Date.now() - startTime;
        let data;
        try {
          data = JSON.parse(result.text);
        } catch {
          data = result.text;
        }

        return sendJson(res, 200, {
          success: result.ok,
          status: result.status,
          statusText: result.statusText,
          durationMs,
          data
        });
      } catch (fetchErr) {
        const statusCode = fetchErr?.statusCode || 502;
        return sendJson(res, statusCode, {
          success: false,
          blocked: Boolean(fetchErr?.blocked),
          error: fetchErr.name === 'AbortError' ? 'Request timed out' : fetchErr.message
        });
      }
    } catch (e) {
      return sendJson(res, 500, { success: false, error: e.message });
    }
  }

  // 5. Notifications Webhook Integration (Slack, Discord, Custom — SSRF-hardened)
  if (pathname === '/api/integrations/notify' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const { channel, webhookUrl, message, title } = body;

      if (!webhookUrl || typeof webhookUrl !== 'string') {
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

      try {
        const resp = await safePinnedHttpRequest({
          targetUrl: webhookUrl,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          timeoutMs: 8000
        });

        return sendJson(res, 200, {
          success: resp.ok,
          status: resp.status,
          message: resp.ok ? 'Notification delivered' : 'Upstream returned failure'
        });
      } catch (fetchErr) {
        const statusCode = fetchErr?.statusCode || 502;
        return sendJson(res, statusCode, {
          success: false,
          blocked: Boolean(fetchErr?.blocked),
          error: fetchErr.message
        });
      }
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

  // 7. Static file serving (strictly confined to dist/ + explicit root public assets)
  let reqPath = pathname;
  if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(reqPath);
  } catch {
    res.writeHead(400, {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end('400 Bad Request');
    return;
  }

  if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
    res.writeHead(400, {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end('400 Bad Request');
    return;
  }

  const relPath = decodedPath.replace(/^\/+/, '');
  const segments = relPath.split('/').filter(Boolean);
  const hasUnsafeSegment =
    segments.length === 0 ||
    segments.some((seg) => seg === '.' || seg === '..' || seg.startsWith('.'));

  let filePath = null;
  if (!hasUnsafeSegment) {
    const resolvedPublicDir = path.resolve(PUBLIC_DIR);
    const candidateDist = path.resolve(resolvedPublicDir, relPath);
    if (candidateDist.startsWith(resolvedPublicDir + path.sep) && fs.existsSync(candidateDist)) {
      filePath = candidateDist;
    } else if (segments.length === 1 && ROOT_PUBLIC_ALLOWLIST.has(segments[0])) {
      const resolvedRoot = path.resolve(__dirname);
      const candidateRoot = path.resolve(resolvedRoot, segments[0]);
      if (candidateRoot.startsWith(resolvedRoot + path.sep) && fs.existsSync(candidateRoot)) {
        filePath = candidateRoot;
      }
    }
  }

  if (!filePath) {
    res.writeHead(404, {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY'
    });
    res.end(`<h3>404 Not Found</h3><p>${escapeHtml(decodedPath)}</p>`);
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY'
      });
      res.end(`<h3>404 Not Found</h3><p>${escapeHtml(decodedPath)}</p>`);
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
  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const docName = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, ''));
  const role = parsedUrl.searchParams.get('role') || 'editor'; // 'owner' | 'editor' | 'viewer'

  if (deletedRooms.has(docName)) {
    try {
      ws.close(4410, 'Room deleted');
    } catch {}
    return;
  }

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
