const { isOriginAllowed } = require('./roomAuth');
const { getClientIp } = require('./rateLimiter');
const { HttpPayloadError, getSecurityHeaders } = require('./requestSecurity');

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

/**
 * Inspects binary magic bytes to determine image MIME type and canonical file extension.
 * @param {Buffer} buffer
 * @returns {{ mime: string, ext: string } | null}
 */
function detectImageSignature(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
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
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  if (buffer.length >= 6) {
    const hdr = buffer.subarray(0, 6).toString('ascii');
    if (hdr === 'GIF87a' || hdr === 'GIF89a') {
      return { mime: 'image/gif', ext: '.gif' };
    }
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

/**
 * Escapes HTML special characters for safe error responses.
 * @param {unknown} str
 * @returns {string}
 */
function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[ch]);
}

/**
 * Reads a bounded binary request stream, rejecting with 413 if `maxBytes` is exceeded.
 * @param {import('http').IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<Buffer>}
 */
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

/**
 * Builds shared HTTP response helpers bound to the active security, rate-limit, and auth config.
 * @param {object} deps
 * @param {object} deps.security
 * @param {object} deps.rateLimitConfig
 * @param {object} deps.rateLimiter
 * @param {(req: import('http').IncomingMessage) => { invalidAdminKey: boolean, session: object | null }} deps.getAuthenticatedSession
 */
function createHttpHelpers({ security, rateLimitConfig, rateLimiter, getAuthenticatedSession }) {
  function getCorsHeaders(req) {
    const originHeader = req && req.headers ? req.headers.origin : undefined;
    if (originHeader && isOriginAllowed(originHeader, req, security.allowedOrigins)) {
      return {
        'Access-Control-Allow-Origin': originHeader.trim(),
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key, X-Requested-With',
        Vary: 'Origin'
      };
    }
    return { Vary: 'Origin' };
  }

  function sendJson(res, statusCode, data, req = null, extraHeaders = {}) {
    const corsHeaders = req ? getCorsHeaders(req) : { Vary: 'Origin' };
    const secHeaders = getSecurityHeaders(req, security.isProd);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      ...secHeaders,
      ...corsHeaders,
      ...extraHeaders
    });
    res.end(JSON.stringify(data));
  }

  function enforceRateLimit(req, res, bucket, maxRequests) {
    const clientIp = getClientIp(req, rateLimitConfig);
    const result = rateLimiter.consume(bucket, clientIp, maxRequests);
    if (!result.allowed) {
      req.resume();
      sendJson(
        res,
        429,
        {
          error: 'Too many requests. Please slow down and try again shortly.',
          retryAfter: result.retryAfterSeconds
        },
        req,
        {
          'Retry-After': String(result.retryAfterSeconds),
          'X-RateLimit-Limit': String(result.limit),
          'X-RateLimit-Remaining': '0'
        }
      );
      return false;
    }
    return true;
  }

  function handleJsonBodyError(res, req, err) {
    if (err && err.statusCode === 413) {
      return sendJson(res, 413, { error: 'Payload too large' }, req);
    }
    if (err instanceof HttpPayloadError) {
      return sendJson(res, err.statusCode || 400, { error: err.message }, req);
    }
    return sendJson(res, 400, { error: 'Invalid request payload' }, req);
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

  return {
    getCorsHeaders,
    sendJson,
    enforceRateLimit,
    handleJsonBodyError,
    requireAuthSession
  };
}

module.exports = {
  MIME_TYPES,
  ALLOWED_IMAGE_MIME_TYPES,
  detectImageSignature,
  escapeHtml,
  readBinaryBody,
  createHttpHelpers
};
