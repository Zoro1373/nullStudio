const {
  SESSION_COOKIE_NAME,
  parseCookies,
  isOriginAllowed
} = require('./roomAuth');

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const UNSAFE_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * HTTP request body validation/size-limit error carrying an HTTP status code.
 */
class HttpPayloadError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.name = 'HttpPayloadError';
    this.statusCode = statusCode;
  }
}

function isRequestSecure(req, isProd) {
  if (isProd) return true;
  if (req && req.socket && req.socket.encrypted) return true;
  const xfProto = req && req.headers ? String(req.headers['x-forwarded-proto'] || '').toLowerCase() : '';
  return xfProto === 'https';
}

function getSafeHostForCsp(req) {
  const raw = req && req.headers ? String(req.headers.host || '').trim() : '';
  if (!raw || /[\s;"'<>\\]/.test(raw)) return null;
  if (!/^[a-zA-Z0-9.\-:[\]]+$/.test(raw)) return null;
  return raw;
}

function buildContentSecurityPolicy(req, isProd) {
  const safeHost = getSafeHostForCsp(req);
  const secure = isRequestSecure(req, isProd);
  const wsSources = safeHost
    ? secure
      ? `wss://${safeHost}`
      : `ws://${safeHost} wss://${safeHost}`
    : '';

  const connectSrc = ["'self'", wsSources, 'blob:', 'https://fonts.googleapis.com', 'https://fonts.gstatic.com']
    .filter(Boolean)
    .join(' ');

  return [
    "default-src 'self'",
    "script-src 'self'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' blob: data:",
    `connect-src ${connectSrc}`,
    "media-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; ');
}

/**
 * Returns hardened HTTP security headers including Content-Security-Policy and HSTS.
 * @param {import('http').IncomingMessage} req
 * @param {boolean} isProd
 * @returns {Record<string, string>}
 */
function getSecurityHeaders(req, isProd) {
  const headers = {
    'Content-Security-Policy': buildContentSecurityPolicy(req, isProd),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy':
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()'
  };
  if (isRequestSecure(req, isProd)) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

function extractRefererOrigin(refererHeader) {
  if (typeof refererHeader !== 'string' || !refererHeader.trim()) return null;
  try {
    const parsed = new URL(refererHeader.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Validates `Sec-Fetch-Site`, `Origin`, and `Referer` against same-origin / `ALLOWED_ORIGINS`.
 * @param {import('http').IncomingMessage} req
 * @param {Set<string>} allowedOriginsSet
 */
function validateCsrfAndOrigin(req, allowedOriginsSet) {
  const method = String(req.method || 'GET').toUpperCase();
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return { ok: false, status: 403, error: 'Cross-site request blocked by CSRF policy' };
  }

  const originHeader = req.headers.origin;
  if (originHeader !== undefined) {
    if (!isOriginAllowed(originHeader, req, allowedOriginsSet)) {
      return { ok: false, status: 403, error: 'Cross-origin request blocked by CORS/CSRF policy' };
    }
    return { ok: true };
  }

  if (STATE_CHANGING_METHODS.has(method)) {
    const refererHeader = req.headers.referer;
    if (refererHeader !== undefined) {
      const refOrigin = extractRefererOrigin(refererHeader);
      if (!refOrigin || !isOriginAllowed(refOrigin, req, allowedOriginsSet)) {
        return { ok: false, status: 403, error: 'Cross-origin Referer blocked by CSRF policy' };
      }
      return { ok: true };
    }

    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      return { ok: false, status: 403, error: 'Origin or Referer header required for state-changing requests' };
    }
  }

  return { ok: true };
}

function checkJsonSafetyAndDepth(value, maxDepth = 10, depth = 0) {
  if (depth > maxDepth) {
    return { ok: false, reason: 'JSON nesting depth exceeded' };
  }
  if (value === null || typeof value !== 'object') {
    return { ok: true };
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const sub = checkJsonSafetyAndDepth(value[i], maxDepth, depth + 1);
      if (!sub.ok) return sub;
    }
    return { ok: true };
  }
  for (const key of Object.keys(value)) {
    if (UNSAFE_JSON_KEYS.has(key)) {
      return { ok: false, reason: 'Disallowed object property key' };
    }
    const sub = checkJsonSafetyAndDepth(value[key], maxDepth, depth + 1);
    if (!sub.ok) return sub;
  }
  return { ok: true };
}

/**
 * Parses a JSON object request body with strict byte-size, depth, and prototype-key limits.
 * @param {import('http').IncomingMessage} req
 * @param {{ maxBytes?: number, maxDepth?: number, allowEmpty?: boolean }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
function readJsonBody(req, { maxBytes = 64 * 1024, maxDepth = 10, allowEmpty = true } = {}) {
  const declaredLen = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    req.resume();
    return Promise.reject(new HttpPayloadError('Payload too large', 413));
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      req.resume();
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        fail(new HttpPayloadError('Payload too large', 413));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        if (allowEmpty) return resolve({});
        return reject(new HttpPayloadError('Request body is required', 400));
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return reject(new HttpPayloadError('Malformed JSON payload', 400));
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return reject(new HttpPayloadError('JSON body must be an object', 400));
      }
      const safety = checkJsonSafetyAndDepth(parsed, maxDepth);
      if (!safety.ok) {
        return reject(new HttpPayloadError(safety.reason, 400));
      }
      resolve(parsed);
    });

    req.on('error', () => {
      fail(new HttpPayloadError('Failed to read request body', 400));
    });
  });
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Validates uploaded Yjs backup snapshots (`snapshotBase64`) before applying them to a room doc.
 * @param {unknown} body
 * @param {typeof import('yjs')} Y
 * @param {{ maxBinaryBytes?: number, maxElements?: number }} [options]
 */
function validateBackupPayload(body, Y, { maxBinaryBytes = 1536 * 1024, maxElements = 5000 } = {}) {
  if (!isPlainObject(body)) {
    return { ok: false, status: 400, error: 'Backup payload must be a JSON object' };
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'snapshotBase64') {
    return { ok: false, status: 400, error: 'Backup payload must contain only snapshotBase64' };
  }
  const b64 = body.snapshotBase64;
  if (typeof b64 !== 'string' || !b64.length) {
    return { ok: false, status: 400, error: 'Missing snapshotBase64 payload' };
  }
  const maxB64Len = Math.ceil((maxBinaryBytes * 4) / 3) + 4;
  if (b64.length > maxB64Len) {
    return { ok: false, status: 413, error: 'Backup snapshot exceeds size limit' };
  }
  if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    return { ok: false, status: 400, error: 'Invalid base64 encoding for snapshotBase64' };
  }

  const update = Buffer.from(b64, 'base64');
  if (update.length === 0) {
    return { ok: false, status: 400, error: 'Empty snapshot payload' };
  }
  if (update.length > maxBinaryBytes) {
    return { ok: false, status: 413, error: 'Backup snapshot exceeds decoded size limit' };
  }

  const checkDoc = new Y.Doc();
  try {
    Y.applyUpdate(checkDoc, update);
    if (checkDoc.share.size > 12) {
      return { ok: false, status: 400, error: 'Unexpected CRDT root maps in backup payload' };
    }
    const allowedRoots = new Set(['elements', 'activities', 'voting', 'frames']);
    for (const rootKey of checkDoc.share.keys()) {
      if (!allowedRoots.has(rootKey)) {
        return { ok: false, status: 400, error: 'Disallowed root collection in backup payload' };
      }
    }
    const elementsMap = checkDoc.getMap('elements');
    if (elementsMap.size > maxElements) {
      return { ok: false, status: 413, error: 'Backup exceeds maximum element count' };
    }
    for (const [elId, elVal] of elementsMap.entries()) {
      if (typeof elId !== 'string' || elId.length > 128) {
        return { ok: false, status: 400, error: 'Invalid element key in backup payload' };
      }
      if (!(elVal instanceof Y.Map)) {
        return { ok: false, status: 400, error: 'Invalid element structure in backup payload' };
      }
      if (elVal.size > 64) {
        return { ok: false, status: 400, error: 'Element exceeds allowed field count in backup payload' };
      }
    }
    return { ok: true, update };
  } catch {
    return { ok: false, status: 400, error: 'Invalid Yjs backup payload' };
  } finally {
    checkDoc.destroy();
  }
}

module.exports = {
  HttpPayloadError,
  isRequestSecure,
  getSecurityHeaders,
  validateCsrfAndOrigin,
  readJsonBody,
  isPlainObject,
  validateBackupPayload
};
