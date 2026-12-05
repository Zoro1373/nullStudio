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
const {
  SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_MS,
  loadDotEnvIfPresent,
  initSecurityConfig,
  constantTimeEqualStrings,
  signPayload,
  verifySignedToken,
  createShareToken,
  verifyShareToken,
  parseCookies,
  formatSessionCookie,
  formatClearSessionCookie,
  isOriginAllowed,
  normalizeCanonicalRoomId,
  migrateLegacyRoomsStore
} = require('./lib/roomAuth');

loadDotEnvIfPresent(__dirname);

let security;
try {
  security = initSecurityConfig();
} catch (cfgErr) {
  console.error(cfgErr.message);
  process.exit(1);
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST ? String(process.env.HOST).trim() : '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'dist');
const ROOT_PUBLIC_ALLOWLIST = new Set(['icon.svg', 'manifest.json']);
const DATA_DIR = process.env.DATA_ROOT ? path.resolve(process.env.DATA_ROOT) : path.join(__dirname, 'data');
const BACKUPS_DIR = process.env.BACKUPS_DIR ? path.resolve(process.env.BACKUPS_DIR) : path.join(DATA_DIR, 'backups');
const UPLOADS_DIR = process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.join(__dirname, 'uploads');
const ROOMS_FILE = path.join(DATA_DIR, 'rooms.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_UPSTREAM_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB

// Tombstones for explicitly deleted rooms to reject late WS reconnects or disk rewrites
const deletedRooms = new Set();
const deletedRoomAuthorizedSubs = new Map(); // canonicalRoomId -> Set<string> of former authorized subs/grants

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

// Room Store with Server-Side Ownership, Share Tokens & Idempotent Legacy Migration
let roomsMetadata = {};
const migrationResult = migrateLegacyRoomsStore(ROOMS_FILE);
roomsMetadata = migrationResult.rooms;
if (migrationResult.migratedCount > 0) {
  console.log(
    `[auth-migration] Migrated ${migrationResult.migratedCount} legacy room(s) as ownerless; backup written to ${path.basename(migrationResult.backupPath)}`
  );
}

function saveRoomsMetadata() {
  try {
    const tmpPath = `${ROOMS_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(roomsMetadata, null, 2), 'utf8');
    fs.renameSync(tmpPath, ROOMS_FILE);
  } catch (e) {
    console.error('Failed to save rooms metadata:', e);
  }
}

// Server-side Session & Room Grant Store (keyed by signed cookie sid)
let sessionsStore = {};
if (fs.existsSync(SESSIONS_FILE)) {
  try {
    const rawSess = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    if (rawSess && typeof rawSess === 'object' && !Array.isArray(rawSess)) {
      const now = Date.now();
      for (const [sid, s] of Object.entries(rawSess)) {
        if (s && typeof s.expiresAt === 'number' && s.expiresAt > now) {
          sessionsStore[sid] = s;
        }
      }
    }
  } catch {
    sessionsStore = {};
  }
}

function saveSessionsStore() {
  try {
    const tmpPath = `${SESSIONS_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(sessionsStore, null, 2), 'utf8');
    fs.renameSync(tmpPath, SESSIONS_FILE);
  } catch (e) {
    console.error('Failed to save sessions store:', e);
  }
}

// Active WebSocket connection registry per canonical roomId (enables immediate disconnect on revoke/delete)
const activeRoomSockets = new Map(); // canonicalRoomId -> Set<WebSocket>

function registerRoomSocket(canonicalRoomId, ws) {
  if (!activeRoomSockets.has(canonicalRoomId)) {
    activeRoomSockets.set(canonicalRoomId, new Set());
  }
  activeRoomSockets.get(canonicalRoomId).add(ws);
}

function unregisterRoomSocket(canonicalRoomId, ws) {
  const set = activeRoomSockets.get(canonicalRoomId);
  if (set) {
    set.delete(ws);
    if (set.size === 0) activeRoomSockets.delete(canonicalRoomId);
  }
}

function resolveExistingRoomKey(rawId) {
  if (!isValidRoomId(rawId)) return null;
  if (roomsMetadata[rawId]) return rawId;
  const altId = rawId.startsWith('board-v1-') ? rawId.slice('board-v1-'.length) : `board-v1-${rawId}`;
  if (isValidRoomId(altId) && roomsMetadata[altId]) return altId;
  return null;
}

function getRoomCandidateIds(rawId) {
  if (!isValidRoomId(rawId)) return [];
  const altId = rawId.startsWith('board-v1-') ? rawId.slice('board-v1-'.length) : `board-v1-${rawId}`;
  return Array.from(new Set([rawId, altId].filter(isValidRoomId)));
}

function createServerSessionRecord({ isAdmin = false } = {}) {
  const now = Date.now();
  const sid = crypto.randomUUID();
  const sub = isAdmin ? 'admin' : `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const exp = now + DEFAULT_SESSION_TTL_MS;
  const record = {
    sid,
    sub,
    isAdmin: Boolean(isAdmin),
    grants: {},
    createdAt: now,
    expiresAt: exp
  };
  sessionsStore[sid] = record;
  saveSessionsStore();
  const cookiePayload = {
    v: 1,
    typ: 'session',
    sid,
    sub,
    isAdmin: Boolean(isAdmin),
    iat: now,
    exp
  };
  const signedCookie = signPayload(cookiePayload, security.sessionSecret);
  return { record, signedCookie };
}

function getAuthenticatedSession(req) {
  const providedAdminKey = req.headers['x-admin-key'];
  if (providedAdminKey !== undefined) {
    if (!security.adminKey || !constantTimeEqualStrings(String(providedAdminKey), security.adminKey)) {
      return { invalidAdminKey: true, session: null };
    }
    return {
      invalidAdminKey: false,
      session: {
        sid: null,
        sub: 'admin',
        isAdmin: true,
        viaAdminKey: true,
        grants: {}
      }
    };
  }

  const cookies = parseCookies(req.headers.cookie);
  const rawCookie = cookies[SESSION_COOKIE_NAME];
  if (!rawCookie) {
    return { invalidAdminKey: false, session: null };
  }

  const payload = verifySignedToken(rawCookie, security.sessionSecret);
  if (!payload || payload.typ !== 'session' || typeof payload.sid !== 'string') {
    return { invalidAdminKey: false, session: null };
  }

  const stored = sessionsStore[payload.sid];
  if (!stored || typeof stored.expiresAt !== 'number' || stored.expiresAt <= Date.now()) {
    if (stored) {
      delete sessionsStore[payload.sid];
      saveSessionsStore();
    }
    return { invalidAdminKey: false, session: null };
  }

  return { invalidAdminKey: false, session: stored };
}

function resolveRoomAccess(session, roomKey) {
  if (!session || !roomKey) return null;
  const room = roomsMetadata[roomKey];
  if (!room) return null;
  if (session.isAdmin) {
    return { role: 'admin', viaJti: null, expiresAt: null };
  }
  if (room.ownerId && room.ownerId === session.sub) {
    return { role: 'owner', viaJti: null, expiresAt: null };
  }
  const grant = session.grants && session.grants[roomKey];
  if (!grant) return null;
  if (typeof grant.expiresAt !== 'number' || grant.expiresAt <= Date.now()) {
    delete session.grants[roomKey];
    if (session.sid) saveSessionsStore();
    return null;
  }
  if (
    grant.viaJti &&
    ((room.revokedTokens && room.revokedTokens[grant.viaJti]) ||
      (room.shares && room.shares[grant.viaJti] && room.shares[grant.viaJti].revoked))
  ) {
    delete session.grants[roomKey];
    if (session.sid) saveSessionsStore();
    return null;
  }
  if (grant.role !== 'editor' && grant.role !== 'viewer') return null;
  return {
    role: grant.role,
    viaJti: grant.viaJti || null,
    expiresAt: grant.expiresAt
  };
}

function sanitizeRoomForClient(roomKey, meta, role) {
  const candidateIds = getRoomCandidateIds(roomKey);
  let activePeers = 0;
  for (const cid of candidateIds) {
    const activeDoc = docs ? docs.get(cid) : null;
    if (activeDoc && activeDoc.conns) {
      activePeers += activeDoc.conns.size;
    }
  }
  const canManageShares = role === 'owner' || role === 'admin';
  const shareCount = canManageShares && meta.shares
    ? Object.values(meta.shares).filter((s) => s && !s.revoked && s.expiresAt > Date.now()).length
    : undefined;

  return {
    id: meta.id || roomKey,
    name: meta.name || roomKey,
    owner: meta.owner || (meta.legacyUnowned ? 'Legacy Room' : 'Workspace Owner'),
    workspace: meta.workspace || 'Core Studio',
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    legacyUnowned: Boolean(meta.legacyUnowned),
    activePeers,
    myRole: role,
    ...(canManageShares ? { activeShareCount: shareCount } : {})
  };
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

function getCorsHeaders(req) {
  const originHeader = req && req.headers ? req.headers.origin : undefined;
  if (originHeader && isOriginAllowed(originHeader, req, security.allowedOrigins)) {
    return {
      'Access-Control-Allow-Origin': originHeader.trim(),
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key, X-Requested-With',
      Vary: 'Origin'
    };
  }
  return { Vary: 'Origin' };
}

function sendJson(res, statusCode, data, req = null, extraHeaders = {}) {
  const corsHeaders = req ? getCorsHeaders(req) : { Vary: 'Origin' };
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    ...corsHeaders,
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function requireAuthSession(req, res) {
  const { invalidAdminKey, session } = getAuthenticatedSession(req);
  if (invalidAdminKey) {
    sendJson(res, 403, { error: 'Invalid admin key' }, req);
    return null;
  }
  if (!session) {
    sendJson(res, 401, { error: 'Authentication required' }, req);
    return null;
  }
  return session;
}

const server = http.createServer(async (req, res) => {
  const originHeader = req.headers.origin;
  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const pathname = parsedUrl.pathname;

  // Enforce Origin check: reject disallowed cross-origin browser requests
  if (originHeader && !isOriginAllowed(originHeader, req, security.allowedOrigins)) {
    if (
      req.method === 'OPTIONS' ||
      pathname.startsWith('/api/') ||
      pathname.startsWith('/uploads/') ||
      (req.method !== 'GET' && req.method !== 'HEAD')
    ) {
      return sendJson(res, 403, { error: 'Cross-origin request blocked by CORS policy' }, req);
    }
  }

  // CORS Preflight (same-origin / explicitly configured ALLOWED_ORIGINS only)
  if (req.method === 'OPTIONS') {
    res.writeHead(204, getCorsHeaders(req));
    res.end();
    return;
  }

  // 0. Authentication & Share-Token Exchange Endpoints
  if (pathname === '/api/auth/session' && req.method === 'GET') {
    const { invalidAdminKey, session } = getAuthenticatedSession(req);
    if (invalidAdminKey) {
      return sendJson(res, 403, { authenticated: false, error: 'Invalid admin key' }, req);
    }
    if (!session) {
      return sendJson(res, 200, { authenticated: false, userId: null, isAdmin: false }, req);
    }
    return sendJson(
      res,
      200,
      { authenticated: true, userId: session.sub, isAdmin: Boolean(session.isAdmin) },
      req
    );
  }

  if (pathname === '/api/auth/session' && req.method === 'POST') {
    const existing = getAuthenticatedSession(req);
    if (existing.invalidAdminKey) {
      return sendJson(res, 403, { error: 'Invalid admin key' }, req);
    }
    if (existing.session && existing.session.sid) {
      const payload = {
        v: 1,
        typ: 'session',
        sid: existing.session.sid,
        sub: existing.session.sub,
        isAdmin: Boolean(existing.session.isAdmin),
        iat: Date.now(),
        exp: existing.session.expiresAt
      };
      const signed = signPayload(payload, security.sessionSecret);
      return sendJson(
        res,
        200,
        { authenticated: true, userId: existing.session.sub, isAdmin: Boolean(existing.session.isAdmin) },
        req,
        { 'Set-Cookie': formatSessionCookie(signed, req, security.isProd) }
      );
    }
    const { record, signedCookie } = createServerSessionRecord({ isAdmin: false });
    return sendJson(
      res,
      201,
      { authenticated: true, userId: record.sub, isAdmin: false },
      req,
      { 'Set-Cookie': formatSessionCookie(signedCookie, req, security.isProd) }
    );
  }

  if (pathname === '/api/auth/admin' && req.method === 'POST') {
    if (!security.adminKey) {
      return sendJson(res, 503, { error: 'ADMIN_KEY is not configured on the server' }, req);
    }
    try {
      const body = await readRequestBody(req);
      const suppliedKey = String(req.headers['x-admin-key'] || body.adminKey || '');
      if (!constantTimeEqualStrings(suppliedKey, security.adminKey)) {
        return sendJson(res, 403, { error: 'Invalid admin key' }, req);
      }
      const existing = getAuthenticatedSession(req);
      if (existing.session && existing.session.sid && sessionsStore[existing.session.sid]) {
        const rec = sessionsStore[existing.session.sid];
        rec.isAdmin = true;
        saveSessionsStore();
        const signed = signPayload(
          {
            v: 1,
            typ: 'session',
            sid: rec.sid,
            sub: rec.sub,
            isAdmin: true,
            iat: Date.now(),
            exp: rec.expiresAt
          },
          security.sessionSecret
        );
        return sendJson(
          res,
          200,
          { authenticated: true, userId: rec.sub, isAdmin: true },
          req,
          { 'Set-Cookie': formatSessionCookie(signed, req, security.isProd) }
        );
      }
      const { record, signedCookie } = createServerSessionRecord({ isAdmin: true });
      return sendJson(
        res,
        200,
        { authenticated: true, userId: record.sub, isAdmin: true },
        req,
        { 'Set-Cookie': formatSessionCookie(signedCookie, req, security.isProd) }
      );
    } catch {
      return sendJson(res, 400, { error: 'Invalid admin authentication request' }, req);
    }
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const existing = getAuthenticatedSession(req);
    if (existing.session && existing.session.sid && sessionsStore[existing.session.sid]) {
      const targetSid = existing.session.sid;
      delete sessionsStore[targetSid];
      saveSessionsStore();
      for (const [, sockSet] of activeRoomSockets.entries()) {
        for (const ws of Array.from(sockSet)) {
          if (ws._authSid === targetSid) {
            try {
              ws.close(4401, 'Session ended');
            } catch {}
          }
        }
      }
    }
    return sendJson(res, 200, { success: true }, req, {
      'Set-Cookie': formatClearSessionCookie(req, security.isProd)
    });
  }

  if (pathname === '/api/auth/exchange' && req.method === 'POST') {
    try {
      const body = await readRequestBody(req);
      const token = typeof body.token === 'string' ? body.token.trim() : '';
      if (!token) {
        return sendJson(res, 400, { error: 'Missing share token' }, req);
      }
      const tokenPayload = verifyShareToken(token, security.sessionSecret);
      if (!tokenPayload) {
        return sendJson(res, 401, { error: 'Invalid or expired share token' }, req);
      }

      const tokenRoomKey = resolveExistingRoomKey(tokenPayload.roomId);
      if (!tokenRoomKey || !roomsMetadata[tokenRoomKey]) {
        return sendJson(res, 404, { error: 'Shared room no longer exists' }, req);
      }

      if (body.roomId) {
        const requestedKey = resolveExistingRoomKey(String(body.roomId).trim());
        const normalizedReq = normalizeCanonicalRoomId(String(body.roomId).trim(), isValidRoomId);
        const matchesTokenRoom =
          requestedKey === tokenRoomKey ||
          (normalizedReq &&
            normalizeCanonicalRoomId(tokenRoomKey, isValidRoomId) === normalizedReq);
        if (!matchesTokenRoom) {
          return sendJson(res, 403, { error: 'Share token does not match the requested room' }, req);
        }
      }

      const room = roomsMetadata[tokenRoomKey];
      if (
        (room.revokedTokens && room.revokedTokens[tokenPayload.jti]) ||
        (room.shares && room.shares[tokenPayload.jti] && room.shares[tokenPayload.jti].revoked)
      ) {
        return sendJson(res, 403, { error: 'This share link has been revoked by the room owner' }, req);
      }

      const existing = getAuthenticatedSession(req);
      if (existing.invalidAdminKey) {
        return sendJson(res, 403, { error: 'Invalid admin key' }, req);
      }

      let sessRecord;
      let signedCookie;
      if (existing.session && existing.session.sid && sessionsStore[existing.session.sid]) {
        sessRecord = sessionsStore[existing.session.sid];
        signedCookie = signPayload(
          {
            v: 1,
            typ: 'session',
            sid: sessRecord.sid,
            sub: sessRecord.sub,
            isAdmin: Boolean(sessRecord.isAdmin),
            iat: Date.now(),
            exp: sessRecord.expiresAt
          },
          security.sessionSecret
        );
      } else {
        const created = createServerSessionRecord({ isAdmin: false });
        sessRecord = created.record;
        signedCookie = created.signedCookie;
      }

      if (!sessRecord.grants || typeof sessRecord.grants !== 'object') {
        sessRecord.grants = {};
      }
      sessRecord.grants[tokenRoomKey] = {
        role: tokenPayload.role,
        viaJti: tokenPayload.jti,
        expiresAt: tokenPayload.exp
      };
      saveSessionsStore();

      return sendJson(
        res,
        200,
        {
          success: true,
          roomId: tokenRoomKey,
          role: tokenPayload.role,
          expiresAt: tokenPayload.exp,
          userId: sessRecord.sub
        },
        req,
        { 'Set-Cookie': formatSessionCookie(signedCookie, req, security.isProd) }
      );
    } catch {
      return sendJson(res, 400, { error: 'Invalid exchange request' }, req);
    }
  }

  // 1. Health check (lightweight public status)
  if (pathname === '/api/health') {
    return sendJson(
      res,
      200,
      {
        status: 'ok',
        version: '2.0.0',
        uptime: process.uptime(),
        serverTime: new Date().toISOString()
      },
      req
    );
  }

  // 1.5 Binary Media Upload & Authenticated Static Serving
  if (pathname === '/api/upload' && req.method === 'POST') {
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return;
    }

    const reqRoomParam = parsedUrl.searchParams.get('roomId');
    if (reqRoomParam) {
      const roomKey = resolveExistingRoomKey(reqRoomParam);
      const access = roomKey ? resolveRoomAccess(session, roomKey) : null;
      if (!access || access.role === 'viewer') {
        req.resume();
        return sendJson(res, 403, { error: 'Write permission required to upload media to this room' }, req);
      }
    }

    const contentType = String(req.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const ext = ALLOWED_IMAGE_MIME_TYPES[contentType];
    if (!ext) {
      req.resume();
      return sendJson(
        res,
        415,
        {
          error: 'Unsupported media type. Allowed: image/webp, image/png, image/jpeg, image/gif'
        },
        req
      );
    }

    const declaredLen = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_UPLOAD_BYTES) {
      req.resume();
      return sendJson(res, 413, { error: 'Payload exceeds 10 MB limit' }, req);
    }

    try {
      const buffer = await readBinaryBody(req, MAX_UPLOAD_BYTES);
      if (!buffer || buffer.length === 0) {
        return sendJson(res, 400, { error: 'Empty upload body' }, req);
      }

      const detected = detectImageSignature(buffer);
      if (!detected || detected.mime !== contentType) {
        return sendJson(
          res,
          400,
          {
            error: 'Upload binary signature does not match declared image MIME type'
          },
          req
        );
      }

      const filename = `${crypto.randomUUID()}${detected.ext}`;
      const destPath = path.join(UPLOADS_DIR, filename);
      await fsPromises.writeFile(destPath, buffer);

      return sendJson(res, 201, { url: `/uploads/${filename}` }, req);
    } catch (e) {
      if (e && e.statusCode === 413) {
        return sendJson(res, 413, { error: 'Payload exceeds 10 MB limit' }, req);
      }
      return sendJson(res, 500, { error: 'Upload failed' }, req);
    }
  }

  if (pathname.startsWith('/uploads/') && req.method === 'GET') {
    const session = requireAuthSession(req, res);
    if (!session) return;

    const rawRel = pathname.slice('/uploads/'.length);
    let decodedRel;
    try {
      decodedRel = decodeURIComponent(rawRel);
    } catch {
      return sendJson(res, 400, { error: 'Invalid upload filename' }, req);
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
      return sendJson(res, 400, { error: 'Invalid upload filename' }, req);
    }

    const resolvedUploads = path.resolve(UPLOADS_DIR);
    const resolvedFile = path.resolve(UPLOADS_DIR, decodedRel);
    if (!resolvedFile.startsWith(resolvedUploads + path.sep)) {
      return sendJson(res, 400, { error: 'Invalid upload path' }, req);
    }

    try {
      const stats = await fsPromises.stat(resolvedFile);
      if (!stats.isFile()) {
        return sendJson(res, 404, { error: 'Uploaded file not found' }, req);
      }

      const ext = path.extname(decodedRel).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stats.size,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        ...getCorsHeaders(req)
      });
      fs.createReadStream(resolvedFile).pipe(res);
      return;
    } catch {
      return sendJson(res, 404, { error: 'Uploaded file not found' }, req);
    }
  }

  // 2. Room Management, Share Links & Server-Side RBAC API
  if (pathname === '/api/rooms' && req.method === 'GET') {
    const session = requireAuthSession(req, res);
    if (!session) return;

    const visibleRooms = {};
    for (const [id, meta] of Object.entries(roomsMetadata)) {
      if (!meta || typeof meta !== 'object') continue;
      const access = resolveRoomAccess(session, id);
      if (!access) continue;
      visibleRooms[id] = sanitizeRoomForClient(id, meta, access.role);
    }
    return sendJson(res, 200, { rooms: visibleRooms }, req);
  }

  if (pathname === '/api/rooms' && req.method === 'POST') {
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return;
    }

    try {
      const body = await readRequestBody(req);
      const requestedId = body.roomId
        ? String(body.roomId).trim()
        : 'board-v1-' + crypto.randomUUID().slice(0, 8);
      if (!isValidRoomId(requestedId)) {
        return sendJson(
          res,
          400,
          {
            error: 'Invalid roomId. Only 1-80 alphanumeric characters, hyphens, and underscores are allowed.'
          },
          req
        );
      }

      const existingKey = resolveExistingRoomKey(requestedId);
      if (existingKey && roomsMetadata[existingKey]) {
        const access = resolveRoomAccess(session, existingKey);
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          return sendJson(res, 403, { error: 'Forbidden: room already exists' }, req);
        }
      }

      const targetKey = existingKey || requestedId;
      const existing = roomsMetadata[targetKey];

      const name =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 120)
          : existing?.name || 'Untitled Workspace';
      const ownerDisplay =
        typeof body.owner === 'string' && body.owner.trim()
          ? body.owner.trim().slice(0, 80)
          : existing?.owner || 'Workspace Owner';
      const workspace =
        typeof body.workspace === 'string' && body.workspace.trim()
          ? body.workspace.trim().slice(0, 60)
          : existing?.workspace || 'Core Studio';

      for (const cid of getRoomCandidateIds(targetKey)) {
        deletedRooms.delete(cid);
        deletedRoomAuthorizedSubs.delete(cid);
      }

      roomsMetadata[targetKey] = {
        id: targetKey,
        name,
        owner: existing?.owner || ownerDisplay,
        ownerId: existing ? existing.ownerId : session.isAdmin ? null : session.sub,
        legacyUnowned: existing ? Boolean(existing.legacyUnowned) : false,
        migratedV2: true,
        workspace,
        createdAt: existing?.createdAt || Date.now(),
        updatedAt: Date.now(),
        shares: existing?.shares || {},
        revokedTokens: existing?.revokedTokens || {}
      };
      saveRoomsMetadata();

      const assignedRole = session.isAdmin
        ? 'admin'
        : roomsMetadata[targetKey].ownerId === session.sub
        ? 'owner'
        : 'owner';
      return sendJson(
        res,
        existing ? 200 : 201,
        { success: true, room: sanitizeRoomForClient(targetKey, roomsMetadata[targetKey], assignedRole) },
        req
      );
    } catch (e) {
      return sendJson(res, 400, { error: 'Invalid room creation payload' }, req);
    }
  }

  if (pathname.startsWith('/api/rooms/')) {
    const parts = pathname.split('/').filter(Boolean); // ['api', 'rooms', roomId, ...]
    if (parts.length >= 3 && parts[0] === 'api' && parts[1] === 'rooms') {
      let rawRoomId;
      try {
        rawRoomId = decodeURIComponent(parts[2]);
      } catch {
        return sendJson(res, 400, { error: 'Invalid room id' }, req);
      }

      if (!isValidRoomId(rawRoomId)) {
        return sendJson(res, 400, { error: 'Invalid room id' }, req);
      }

      const session = requireAuthSession(req, res);
      if (!session) {
        req.resume();
        return;
      }

      const roomKey = resolveExistingRoomKey(rawRoomId);
      const access = roomKey ? resolveRoomAccess(session, roomKey) : null;

      // GET /api/rooms/:id
      if (parts.length === 3 && req.method === 'GET') {
        if (!roomKey) {
          const candidateIds = getRoomCandidateIds(rawRoomId);
          if (deletedRooms.has(rawRoomId) || candidateIds.some((cid) => deletedRooms.has(cid))) {
            return sendJson(res, 410, { error: 'Room has been deleted' }, req);
          }
          return sendJson(res, 404, { error: 'Board not found' }, req);
        }
        if (!access) {
          return sendJson(res, 403, { error: 'Forbidden: you do not have access to this room' }, req);
        }
        return sendJson(
          res,
          200,
          { room: sanitizeRoomForClient(roomKey, roomsMetadata[roomKey], access.role) },
          req
        );
      }

      // DELETE /api/rooms/:id (Owner or Admin only)
      if (parts.length === 3 && req.method === 'DELETE') {
        if (!roomKey || !roomsMetadata[roomKey]) {
          return sendJson(res, 404, { error: 'Room not found' }, req);
        }
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          return sendJson(res, 403, { error: 'Only the room owner or an admin can delete this room' }, req);
        }

        const candidateDocIds = getRoomCandidateIds(roomKey);
        const formerSubs = new Set();
        if (roomsMetadata[roomKey].ownerId) formerSubs.add(roomsMetadata[roomKey].ownerId);
        for (const sess of Object.values(sessionsStore)) {
          if (sess && sess.grants && sess.grants[roomKey]) {
            formerSubs.add(sess.sub);
            delete sess.grants[roomKey];
          }
        }
        saveSessionsStore();

        for (const cid of candidateDocIds) {
          deletedRooms.add(cid);
          deletedRoomAuthorizedSubs.set(cid, formerSubs);
        }

        delete roomsMetadata[roomKey];
        saveRoomsMetadata();

        let closedClients = 0;
        const activeSockets = activeRoomSockets.get(roomKey);
        if (activeSockets) {
          for (const conn of Array.from(activeSockets)) {
            closedClients++;
            try {
              conn.close(4410, 'Room deleted');
            } catch {}
          }
          activeRoomSockets.delete(roomKey);
        }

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

        return sendJson(res, 200, { success: true, deleted: roomKey, closedClients }, req);
      }

      // Share Token Management: POST /api/rooms/:id/share, GET /api/rooms/:id/shares, DELETE /api/rooms/:id/share/:jti
      if (parts[3] === 'share' && parts.length === 4 && req.method === 'POST') {
        if (!roomKey || !roomsMetadata[roomKey]) {
          return sendJson(res, 404, { error: 'Room not found' }, req);
        }
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          return sendJson(res, 403, { error: 'Only the room owner or an admin can create share links' }, req);
        }
        try {
          const body = await readRequestBody(req);
          const role = body.role === 'viewer' ? 'viewer' : body.role === 'editor' ? 'editor' : null;
          if (!role) {
            return sendJson(res, 400, { error: 'Share role must be "editor" or "viewer"' }, req);
          }
          const created = createShareToken({
            roomId: roomKey,
            role,
            secret: security.sessionSecret,
            ttlSeconds: body.ttlSeconds
          });
          const room = roomsMetadata[roomKey];
          if (!room.shares || typeof room.shares !== 'object') room.shares = {};
          room.shares[created.jti] = {
            jti: created.jti,
            role: created.role,
            createdAt: created.createdAt,
            expiresAt: created.expiresAt,
            revoked: false
          };
          saveRoomsMetadata();
          return sendJson(res, 201, {
            success: true,
            roomId: roomKey,
            jti: created.jti,
            role: created.role,
            expiresAt: created.expiresAt,
            token: created.token
          }, req);
        } catch {
          return sendJson(res, 400, { error: 'Invalid share token request' }, req);
        }
      }

      if (parts[3] === 'shares' && parts.length === 4 && req.method === 'GET') {
        if (!roomKey || !roomsMetadata[roomKey]) {
          return sendJson(res, 404, { error: 'Room not found' }, req);
        }
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          return sendJson(res, 403, { error: 'Only the room owner or an admin can inspect share links' }, req);
        }
        const room = roomsMetadata[roomKey];
        const shares = Object.values(room.shares || {}).map((s) => ({
          jti: s.jti,
          role: s.role,
          createdAt: s.createdAt,
          expiresAt: s.expiresAt,
          revoked: Boolean(s.revoked || (room.revokedTokens && room.revokedTokens[s.jti]))
        }));
        return sendJson(res, 200, { shares }, req);
      }

      if (parts[3] === 'share' && parts.length === 5 && req.method === 'DELETE') {
        if (!roomKey || !roomsMetadata[roomKey]) {
          return sendJson(res, 404, { error: 'Room not found' }, req);
        }
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          return sendJson(res, 403, { error: 'Only the room owner or an admin can revoke share links' }, req);
        }
        const jti = decodeURIComponent(parts[4]);
        if (!/^[a-zA-Z0-9_-]{4,64}$/.test(jti)) {
          return sendJson(res, 400, { error: 'Invalid share token id' }, req);
        }
        const room = roomsMetadata[roomKey];
        if (!room.revokedTokens || typeof room.revokedTokens !== 'object') room.revokedTokens = {};
        room.revokedTokens[jti] = true;
        if (room.shares && room.shares[jti]) {
          room.shares[jti].revoked = true;
        }
        saveRoomsMetadata();

        let revokedSessions = 0;
        for (const sess of Object.values(sessionsStore)) {
          if (sess && sess.grants && sess.grants[roomKey] && sess.grants[roomKey].viaJti === jti) {
            delete sess.grants[roomKey];
            revokedSessions++;
          }
        }
        if (revokedSessions > 0) saveSessionsStore();

        let disconnectedSockets = 0;
        const sockSet = activeRoomSockets.get(roomKey);
        if (sockSet) {
          for (const ws of Array.from(sockSet)) {
            if (ws._viaJti === jti) {
              disconnectedSockets++;
              unregisterRoomSocket(roomKey, ws);
              try {
                ws.close(4403, 'Share access revoked');
              } catch {}
            }
          }
        }
        return sendJson(res, 200, { success: true, revoked: jti, disconnectedSockets }, req);
      }

      // 3. Server-side snapshot backup & restore API
      if (parts[3] === 'backup' && parts.length === 4) {
        if (!roomKey || !roomsMetadata[roomKey]) {
          return sendJson(res, 404, { error: 'Room not found or has been deleted' }, req);
        }
        if (!access) {
          return sendJson(res, 403, { error: 'Forbidden: no access to this room backup' }, req);
        }
        const paths = resolveBackupPaths(roomKey);
        if (!paths) {
          return sendJson(res, 400, { error: 'Invalid room id for backup' }, req);
        }
        const { snapshotPath } = paths;

        if (req.method === 'GET') {
          if (!fs.existsSync(snapshotPath)) {
            const ydoc = getYDoc(roomKey);
            const bytes = Y.encodeStateAsUpdate(ydoc);
            fs.writeFileSync(snapshotPath, Buffer.from(bytes));
          }
          const data = fs.readFileSync(snapshotPath);
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${roomKey}_backup.bin"`,
            'Content-Length': data.length,
            'X-Content-Type-Options': 'nosniff',
            ...getCorsHeaders(req)
          });
          return res.end(data);
        }

        if (req.method === 'POST') {
          if (access.role !== 'owner' && access.role !== 'admin') {
            req.resume();
            return sendJson(res, 403, { error: 'Only the room owner or an admin can restore backups' }, req);
          }
          try {
            const body = await readRequestBody(req);
            if (body.snapshotBase64 && typeof body.snapshotBase64 === 'string') {
              const update = Buffer.from(body.snapshotBase64, 'base64');
              const checkDoc = new Y.Doc();
              try {
                Y.applyUpdate(checkDoc, update);
              } finally {
                checkDoc.destroy();
              }
              const ydoc = getYDoc(roomKey);
              Y.applyUpdate(ydoc, update);
              fs.writeFileSync(snapshotPath, update);
              return sendJson(res, 200, { success: true, message: 'Room snapshot restored cleanly' }, req);
            }
            return sendJson(res, 400, { error: 'Missing snapshotBase64 payload' }, req);
          } catch {
            return sendJson(res, 400, { error: 'Invalid Yjs backup payload' }, req);
          }
        }
      }
    }
  }

  // 4. Real Workflow Execution Backend Integrations (SSRF-hardened with IP pinning + Auth)
  if (pathname === '/api/integrations/execute-http' && req.method === 'POST') {
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return;
    }

    try {
      const body = await readRequestBody(req);
      if (body.roomId) {
        const rk = resolveExistingRoomKey(String(body.roomId));
        const access = rk ? resolveRoomAccess(session, rk) : null;
        if (!access || access.role === 'viewer') {
          return sendJson(res, 403, { success: false, error: 'Write access required for workflow execution' }, req);
        }
      }
      const { url: targetUrl, method = 'GET', headers = {}, payload = null, timeoutMs = 8000 } = body;

      if (!targetUrl || typeof targetUrl !== 'string') {
        return sendJson(res, 400, { success: false, error: 'Invalid or missing target HTTP URL' }, req);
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
        }, req);
      } catch (fetchErr) {
        const statusCode = fetchErr?.statusCode || 502;
        return sendJson(res, statusCode, {
          success: false,
          blocked: Boolean(fetchErr?.blocked),
          error: fetchErr.name === 'AbortError' ? 'Request timed out' : fetchErr.message
        }, req);
      }
    } catch {
      return sendJson(res, 500, { success: false, error: 'HTTP integration request failed' }, req);
    }
  }

  // 5. Notifications Webhook Integration (Slack, Discord, Custom — SSRF-hardened + Auth)
  if (pathname === '/api/integrations/notify' && req.method === 'POST') {
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return;
    }

    try {
      const body = await readRequestBody(req);
      const { channel, webhookUrl, message, title } = body;

      if (!webhookUrl || typeof webhookUrl !== 'string') {
        return sendJson(res, 400, {
          success: false,
          error: 'No webhook URL configured. Please set the integration webhook in Settings.'
        }, req);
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
        }, req);
      } catch (fetchErr) {
        const statusCode = fetchErr?.statusCode || 502;
        return sendJson(res, statusCode, {
          success: false,
          blocked: Boolean(fetchErr?.blocked),
          error: fetchErr.message
        }, req);
      }
    } catch {
      return sendJson(res, 500, { success: false, error: 'Notification dispatch failed' }, req);
    }
  }

  // 6. AI Intelligence Endpoints (Summarize, Mindmap, Cluster, Action Items, Workflow — Auth required)
  if (pathname.startsWith('/api/ai/')) {
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return;
    }

    try {
      const body = await readRequestBody(req);
      const aiEndpoint = pathname.replace('/api/ai/', '');

      if (aiEndpoint === 'summarize') {
        const { elements = [] } = body;
        const validNodes = elements.filter(e => !e.deleted && e.type !== 'connector');

        const summary = {
          executiveSummary: `Canvas contains ${validNodes.length} active work items focused on collaborative planning and system design.`,
          keyDecisions: [
            'Preserve Yjs CRDT single source of truth with gc: false for time-travel.',
            'Adopt soft-tombstone atomic deletion for shape and connector integrity.',
            'Enforce user-isolated undo manager to prevent teammate work reverts.'
          ],
          actionItems: validNodes.slice(0, 4).map((n, idx) => ({
            id: `task_${idx + 1}`,
            title: `Execute: ${String(n.text || '').slice(0, 50) || 'Canvas deliverable'}`,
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

        return sendJson(res, 200, { success: true, summary, provider: 'heuristic' }, req);
      }

      if (aiEndpoint === 'generate-workflow') {
        const { prompt = '' } = body;
        const safePrompt = String(prompt);
        const lower = safePrompt.toLowerCase();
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
          generatedNodes = [
            { type: 'rectangle', title: `⚡ Trigger: ${safePrompt.slice(0, 30)}`, color: '#bfdbfe', x: 0, y: 0, w: 240, h: 90 },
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
            title: `AI: ${safePrompt.slice(0, 40)}`,
            description: `Automated pipeline generated for: ${safePrompt}`,
            nodes: generatedNodes,
            connections
          }
        }, req);
      }

      if (aiEndpoint === 'cluster') {
        const { elements = [] } = body;
        const stickies = elements.filter(e => !e.deleted && e.type === 'sticky');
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

        return sendJson(res, 200, { success: true, clusters }, req);
      }

      return sendJson(res, 404, { error: 'Unknown AI endpoint' }, req);
    } catch {
      return sendJson(res, 500, { error: 'AI processing failed' }, req);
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

wss.on('connection', (ws, req, authCtx) => {
  if (!authCtx || authCtx.deletedRoom) {
    try {
      ws.close(4410, 'Room deleted');
    } catch {}
    return;
  }

  const { roomKey, role, sid, viaJti, expiresAt } = authCtx;
  ws._authRoomId = roomKey;
  ws._authRole = role;
  ws._authSid = sid;
  ws._viaJti = viaJti;

  registerRoomSocket(roomKey, ws);
  ws.on('close', () => {
    unregisterRoomSocket(roomKey, ws);
  });

  // Enforce server-determined read-only RBAC at WebSocket protocol level for viewers,
  // and live share expiration / revocation checks for all shared sockets.
  const origOn = ws.on.bind(ws);
  ws.on = (event, listener) => {
    if (event === 'message') {
      return origOn('message', (message, isBinary) => {
        if (expiresAt && Date.now() >= expiresAt) {
          try {
            ws.close(4403, 'Share access expired');
          } catch {}
          return;
        }
        const liveAccess = resolveRoomAccess(
          sid ? sessionsStore[sid] : { sub: 'admin', isAdmin: true, grants: {} },
          roomKey
        );
        if (!liveAccess) {
          try {
            ws.close(4403, 'Share access revoked');
          } catch {}
          return;
        }
        if (role === 'viewer' || liveAccess.role === 'viewer') {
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
        }
        listener(message, isBinary);
      });
    }
    return origOn(event, listener);
  };

  if (role === 'viewer') {
    ws.isViewer = true;
  }

  // Pass to y-websocket handler with server-verified authorization
  setupWSConnection(ws, req);
});

server.maxConnections = 4096;
server.keepAliveTimeout = 60000;

function rejectUpgrade(socket, statusLine, message) {
  if (!socket || socket.destroyed) return;
  const body = String(message || statusLine);
  const response =
    `HTTP/1.1 ${statusLine}\r\n` +
    `Connection: close\r\n` +
    `Content-Type: text/plain; charset=utf-8\r\n` +
    `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n` +
    `\r\n` +
    body;
  try {
    if (socket.writable) {
      socket.end(response);
      const cleanupTimer = setTimeout(() => {
        if (!socket.destroyed) socket.destroy();
      }, 2000);
      if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
    } else {
      socket.destroy();
    }
  } catch {
    try {
      socket.destroy();
    } catch {}
  }
}

server.on('upgrade', (request, socket, head) => {
  socket.on('error', () => {});
  // 1. Validate WebSocket Origin header strictly against same-origin / ALLOWED_ORIGINS
  const wsOrigin = request.headers.origin;
  if (!wsOrigin || !isOriginAllowed(wsOrigin, request, security.allowedOrigins)) {
    return rejectUpgrade(socket, '403 Forbidden', 'Origin not allowed');
  }

  // 2. Require authenticated session cookie or valid admin key
  const { invalidAdminKey, session } = getAuthenticatedSession(request);
  if (invalidAdminKey) {
    return rejectUpgrade(socket, '403 Forbidden', 'Invalid admin key');
  }
  if (!session) {
    return rejectUpgrade(socket, '401 Unauthorized', 'Authentication required');
  }

  // 3. Parse and validate room ID cleanly
  const parsedUrl = new URL(request.url || '/', 'http://localhost');
  let docName;
  try {
    docName = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, ''));
  } catch {
    return rejectUpgrade(socket, '400 Bad Request', 'Malformed room name');
  }

  if (!isValidRoomId(docName)) {
    return rejectUpgrade(socket, '400 Bad Request', 'Invalid room identifier');
  }

  // Check if room was deleted and session was previously authorized (triggers client 4410 cleanup)
  const roomKey = resolveExistingRoomKey(docName);
  if (!roomKey) {
    const candidateIds = getRoomCandidateIds(docName);
    const deletedMatch = candidateIds.some((cid) => deletedRooms.has(cid));
    if (deletedMatch) {
      const wasAuthorized =
        session.isAdmin ||
        candidateIds.some((cid) => deletedRoomAuthorizedSubs.get(cid)?.has(session.sub));
      if (wasAuthorized) {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request, { deletedRoom: true });
        });
        return;
      }
    }
    return rejectUpgrade(socket, '404 Not Found', 'Board not found');
  }

  // 4. Enforce room permission strictly from server state (never client query params)
  const access = resolveRoomAccess(session, roomKey);
  if (!access) {
    return rejectUpgrade(socket, '403 Forbidden', 'Forbidden: no access to this room');
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request, {
      deletedRoom: false,
      roomKey,
      docName,
      role: access.role,
      sid: session.sid || null,
      viaJti: access.viaJti || null,
      expiresAt: access.expiresAt || null
    });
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

server.listen(PORT, HOST, () => {
  const displayHost = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST;
  console.log(`=======================================================`);
  console.log(`🎨 High-Performance Collaborative Canvas is Running!`);
  console.log(`🌐 Local Web App:       http://${displayHost}:${PORT}`);
  console.log(`🔄 Yjs WebSocket Relay: ws://${displayHost}:${PORT}`);
  console.log(`💾 Durable Backups:     ${BACKUPS_DIR}`);
  console.log(`=======================================================`);
});
