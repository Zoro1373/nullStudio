const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SESSION_COOKIE_NAME = 'ns_session';
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DEFAULT_SHARE_TTL_SECONDS = 24 * 60 * 60; // 24 hours
const MAX_SHARE_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const LEGACY_BACKUP_SUFFIX = '.pre-auth.bak';

const WEAK_SECRET_PATTERNS = new Set([
  'changeme',
  'change-me',
  'secret',
  'default',
  'password',
  'replace_me',
  'replace-this',
  'your-secret-here',
  'session_secret',
  'test',
  'dev',
  'development',
  '123456',
  'admin'
]);

/**
 * Loads `.env` key/value pairs into `process.env` when variables are not already set.
 * @param {string} rootDir
 */
function loadDotEnvIfPresent(rootDir) {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore unreadable .env rather than crashing dev; production validates explicit secret strength below.
  }
}

function isWeakSecret(secret) {
  if (typeof secret !== 'string') return true;
  const trimmed = secret.trim();
  if (trimmed.length < 32) return true;
  if (WEAK_SECRET_PATTERNS.has(trimmed.toLowerCase())) return true;
  if (/^(.)\1+$/.test(trimmed)) return true;
  return false;
}

/**
 * Initializes signing secrets, admin key, and origin allowlists; fails closed in production on weak `SESSION_SECRET`.
 * @param {{ env?: NodeJS.ProcessEnv, requireExplicitSecret?: boolean }} [options]
 */
function initSecurityConfig(options = {}) {
  const env = options.env || process.env;
  const isProd = env.NODE_ENV === 'production';
  const configuredSecret = typeof env.SESSION_SECRET === 'string' ? env.SESSION_SECRET.trim() : '';

  if (isProd && isWeakSecret(configuredSecret)) {
    throw new Error(
      'Fatal security configuration: SESSION_SECRET must be set to a cryptographically strong secret (>= 32 characters) in production.'
    );
  }

  let sessionSecret = configuredSecret;
  let generatedEphemeral = false;
  if (!sessionSecret) {
    if (options.requireExplicitSecret) {
      throw new Error('SESSION_SECRET environment variable is required.');
    }
    sessionSecret = crypto.randomBytes(32).toString('hex');
    generatedEphemeral = true;
  }

  const adminKey = typeof env.ADMIN_KEY === 'string' ? env.ADMIN_KEY.trim() : '';
  const allowedOrigins = new Set(
    String(env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => normalizeOrigin(s))
      .filter(Boolean)
  );

  // Dev-only Vite proxy Origin compatibility: never applied in production (NODE_ENV === 'production').
  if (!isProd) {
    const vitePort = Number(env.VITE_PORT || 5173);
    if (Number.isInteger(vitePort) && vitePort > 0 && vitePort <= 65535) {
      allowedOrigins.add(`http://localhost:${vitePort}`);
      allowedOrigins.add(`http://127.0.0.1:${vitePort}`);
      allowedOrigins.add(`http://[::1]:${vitePort}`);
    }
    if (typeof env.VITE_DEV_ORIGIN === 'string' && env.VITE_DEV_ORIGIN.trim()) {
      const normalizedDevOrigin = normalizeOrigin(env.VITE_DEV_ORIGIN);
      if (normalizedDevOrigin) {
        allowedOrigins.add(normalizedDevOrigin);
      }
    }
  }

  return {
    isProd,
    sessionSecret,
    generatedEphemeral,
    adminKey,
    allowedOrigins
  };
}

function constantTimeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB) && a.length === b.length;
}

function base64UrlEncode(bufOrStr) {
  return Buffer.from(bufOrStr).toString('base64url');
}

function base64UrlDecodeToString(b64u) {
  return Buffer.from(String(b64u), 'base64url').toString('utf8');
}

function signPayload(payloadObj, secret) {
  const payloadStr = base64UrlEncode(JSON.stringify(payloadObj));
  const sig = crypto.createHmac('sha256', secret).update(payloadStr).digest('base64url');
  return `${payloadStr}.${sig}`;
}

function verifySignedToken(token, secret) {
  if (typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || token.indexOf('.', dotIdx + 1) !== -1) return null;
  const payloadStr = token.slice(0, dotIdx);
  const sigStr = token.slice(dotIdx + 1);
  if (!payloadStr || !sigStr) return null;

  const expectedSig = crypto.createHmac('sha256', secret).update(payloadStr).digest('base64url');
  const bufProvided = Buffer.from(sigStr, 'utf8');
  const bufExpected = Buffer.from(expectedSig, 'utf8');
  if (bufProvided.length !== bufExpected.length) return null;
  if (!crypto.timingSafeEqual(bufProvided, bufExpected)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecodeToString(payloadStr));
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.exp !== 'number' || Date.now() >= parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Mints a signed, time-limited, room-scoped editor or viewer share token (`jti`).
 */
function createShareToken({ roomId, role, secret, ttlSeconds = DEFAULT_SHARE_TTL_SECONDS }) {
  if (role !== 'editor' && role !== 'viewer') {
    throw new Error('Share role must be "editor" or "viewer"');
  }
  const safeTtl = Math.min(
    Math.max(Math.floor(Number(ttlSeconds) || DEFAULT_SHARE_TTL_SECONDS), 60),
    MAX_SHARE_TTL_SECONDS
  );
  const now = Date.now();
  const jti = `shr_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const exp = now + safeTtl * 1000;
  const payload = {
    v: 1,
    typ: 'share',
    jti,
    roomId,
    role,
    iat: now,
    exp
  };
  return {
    token: signPayload(payload, secret),
    jti,
    role,
    createdAt: now,
    expiresAt: exp
  };
}

/**
 * Verifies an HMAC-signed share token and validates `typ`, `jti`, `roomId`, and `role`.
 */
function verifyShareToken(token, secret) {
  const payload = verifySignedToken(token, secret);
  if (!payload || payload.typ !== 'share') return null;
  if (typeof payload.jti !== 'string' || !payload.jti) return null;
  if (typeof payload.roomId !== 'string' || !payload.roomId) return null;
  if (payload.role !== 'editor' && payload.role !== 'viewer') return null;
  return payload;
}

function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return out;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function isRequestSecure(req, isProd) {
  if (isProd) return true;
  if (req && req.socket && req.socket.encrypted) return true;
  const xfProto = req && req.headers ? String(req.headers['x-forwarded-proto'] || '').toLowerCase() : '';
  return xfProto === 'https';
}

function formatSessionCookie(signedValue, req, isProd, maxAgeSec = Math.floor(DEFAULT_SESSION_TTL_MS / 1000)) {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${signedValue}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`
  ];
  if (isRequestSecure(req, isProd)) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function formatClearSessionCookie(req, isProd) {
  return formatSessionCookie('', req, isProd, 0);
}

function normalizeOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) return null;
  try {
    const u = new URL(rawOrigin.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function getExpectedSameOrigins(req) {
  const host = req && req.headers ? String(req.headers.host || '').trim() : '';
  if (!host) return [];
  const xfProto = req.headers['x-forwarded-proto'];
  const proto = xfProto
    ? String(xfProto).split(',')[0].trim().toLowerCase()
    : req.socket && req.socket.encrypted
    ? 'https'
    : 'http';
  const origins = [`${proto}://${host}`];
  // Also accept matching http/https host scheme directly seen on TLS-terminating reverse proxies
  if (proto === 'http' && req.socket && req.socket.encrypted) {
    origins.push(`https://${host}`);
  }
  return origins;
}

/**
 * Validates `rawOrigin` against configured `ALLOWED_ORIGINS` or expected same-origin host/protocol.
 */
function isOriginAllowed(rawOrigin, req, allowedOriginsSet) {
  const origin = normalizeOrigin(rawOrigin);
  if (!origin) return false;
  if (allowedOriginsSet && allowedOriginsSet.has(origin)) return true;
  const expected = getExpectedSameOrigins(req);
  return expected.includes(origin);
}

function normalizeCanonicalRoomId(rawId, isValidRoomIdFn) {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  if (!isValidRoomIdFn(trimmed)) return null;
  return trimmed.startsWith('board-v1-') ? trimmed : `board-v1-${trimmed}`;
}

/**
 * Idempotently migrates pre-auth `rooms.json` entries as ownerless (`legacyUnowned: true`) after backing up.
 * @param {string} roomsFilePath
 */
function migrateLegacyRoomsStore(roomsFilePath) {
  if (!fs.existsSync(roomsFilePath)) {
    return { migratedCount: 0, backupPath: null, rooms: {} };
  }

  let parsed;
  const rawContent = fs.readFileSync(roomsFilePath, 'utf8');
  try {
    parsed = rawContent.trim() ? JSON.parse(rawContent) : {};
  } catch (err) {
    throw new Error(`Failed to parse ${roomsFilePath}: ${err.message}`, { cause: err });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid rooms store structure in ${roomsFilePath}`);
  }

  let needsMigration = false;
  for (const [, room] of Object.entries(parsed)) {
    if (!room || typeof room !== 'object') continue;
    if (
      room.migratedV2 !== true ||
      !Object.prototype.hasOwnProperty.call(room, 'ownerId') ||
      typeof room.revokedTokens !== 'object' ||
      room.revokedTokens === null ||
      typeof room.shares !== 'object' ||
      room.shares === null
    ) {
      needsMigration = true;
      break;
    }
  }

  if (!needsMigration) {
    return { migratedCount: 0, backupPath: null, rooms: parsed };
  }

  // Backup existing rooms.json before modifying anything.
  const backupPath = fs.existsSync(`${roomsFilePath}${LEGACY_BACKUP_SUFFIX}`)
    ? `${roomsFilePath}.bak.${Date.now()}`
    : `${roomsFilePath}${LEGACY_BACKUP_SUFFIX}`;
  fs.copyFileSync(roomsFilePath, backupPath);

  const migrated = {};
  let migratedCount = 0;

  for (const [key, room] of Object.entries(parsed)) {
    if (!room || typeof room !== 'object') continue;
    const isAlreadyMigrated =
      room.migratedV2 === true && Object.prototype.hasOwnProperty.call(room, 'ownerId');
    const canonicalId = String(room.id || key);
    if (!isAlreadyMigrated) {
      migratedCount++;
    }
    const nextRoom = {
      ...room,
      id: canonicalId,
      name: String(room.name || canonicalId),
      workspace: String(room.workspace || 'Core Studio'),
      createdAt: Number(room.createdAt) || Date.now(),
      updatedAt: Number(room.updatedAt) || Date.now(),
      ownerId: isAlreadyMigrated ? room.ownerId : null,
      legacyUnowned: isAlreadyMigrated ? Boolean(room.legacyUnowned) : true,
      migratedV2: true,
      shares: room.shares && typeof room.shares === 'object' ? room.shares : {},
      revokedTokens:
        room.revokedTokens && typeof room.revokedTokens === 'object' ? room.revokedTokens : {}
    };
    migrated[canonicalId] = nextRoom;
  }

  const tmpPath = `${roomsFilePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(migrated, null, 2), 'utf8');
  fs.renameSync(tmpPath, roomsFilePath);

  return { migratedCount, backupPath, rooms: migrated };
}

module.exports = {
  SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_MS,
  DEFAULT_SHARE_TTL_SECONDS,
  MAX_SHARE_TTL_SECONDS,
  loadDotEnvIfPresent,
  isWeakSecret,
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
};
