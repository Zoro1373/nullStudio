const crypto = require('crypto');
const fs = require('fs');
const fsPromises = require('fs/promises');
const path = require('path');
const { getSecurityHeaders } = require('./requestSecurity');
const { isValidRoomId } = require('./serverState');
const {
  MIME_TYPES,
  ALLOWED_IMAGE_MIME_TYPES,
  detectImageSignature,
  readBinaryBody
} = require('./httpHelpers');

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

/**
 * Handles binary image uploads (`POST /api/upload`) and room-authorized media fetches (`GET /uploads/*`).
 * @param {object} ctx
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {string} pathname
 * @param {URL} parsedUrl
 * @returns {Promise<boolean>} True if an upload/media route matched.
 */
async function handleUploadRoutes(ctx, req, res, pathname, parsedUrl) {
  const {
    UPLOADS_DIR,
    security,
    rateLimitConfig,
    state,
    httpHelpers: { getCorsHeaders, sendJson, enforceRateLimit, requireAuthSession }
  } = ctx;

  if (pathname === '/api/upload' && req.method === 'POST') {
    if (!enforceRateLimit(req, res, 'upload', rateLimitConfig.limits.upload)) return true;
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return true;
    }

    const reqRoomParam = parsedUrl.searchParams.get('roomId');
    if (!reqRoomParam || !isValidRoomId(reqRoomParam.trim())) {
      req.resume();
      sendJson(res, 400, { error: 'Valid roomId query parameter is required for media uploads' }, req);
      return true;
    }
    const roomKey = state.resolveExistingRoomKey(reqRoomParam.trim());
    const access = roomKey ? state.resolveRoomAccess(session, roomKey) : null;
    if (!access || access.role === 'viewer') {
      req.resume();
      sendJson(res, 403, { error: 'Write permission required to upload media to this room' }, req);
      return true;
    }

    const contentType = String(req.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const ext = ALLOWED_IMAGE_MIME_TYPES[contentType];
    if (!ext) {
      req.resume();
      sendJson(
        res,
        415,
        {
          error: 'Unsupported media type. Allowed: image/webp, image/png, image/jpeg, image/gif'
        },
        req
      );
      return true;
    }

    const declaredLen = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_UPLOAD_BYTES) {
      req.resume();
      sendJson(res, 413, { error: 'Payload exceeds 10 MB limit' }, req);
      return true;
    }

    try {
      const buffer = await readBinaryBody(req, MAX_UPLOAD_BYTES);
      if (!buffer || buffer.length === 0) {
        sendJson(res, 400, { error: 'Empty upload body' }, req);
        return true;
      }

      const detected = detectImageSignature(buffer);
      if (!detected || detected.mime !== contentType) {
        sendJson(
          res,
          400,
          {
            error: 'Upload binary signature does not match declared image MIME type'
          },
          req
        );
        return true;
      }

      const filename = `${crypto.randomUUID()}${detected.ext}`;
      const destPath = path.join(UPLOADS_DIR, filename);
      await fsPromises.writeFile(destPath, buffer);
      state.uploadsMetadata[filename] = {
        roomId: roomKey,
        uploadedBy: session.sub,
        createdAt: Date.now()
      };
      state.saveUploadsMetadata();

      sendJson(res, 201, { url: `/uploads/${filename}` }, req);
      return true;
    } catch (e) {
      if (e && e.statusCode === 413) {
        sendJson(res, 413, { error: 'Payload exceeds 10 MB limit' }, req);
        return true;
      }
      console.error('[upload] Upload failed:', e && e.message ? e.message : e);
      sendJson(res, 500, { error: 'Upload failed' }, req);
      return true;
    }
  }

  if (pathname.startsWith('/uploads/') && req.method === 'GET') {
    const session = requireAuthSession(req, res);
    if (!session) return true;

    const rawRel = pathname.slice('/uploads/'.length);
    let decodedRel;
    try {
      decodedRel = decodeURIComponent(rawRel);
    } catch {
      sendJson(res, 400, { error: 'Invalid upload filename' }, req);
      return true;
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
      sendJson(res, 400, { error: 'Invalid upload filename' }, req);
      return true;
    }

    const resolvedUploads = path.resolve(UPLOADS_DIR);
    const resolvedFile = path.resolve(UPLOADS_DIR, decodedRel);
    if (!resolvedFile.startsWith(resolvedUploads + path.sep)) {
      sendJson(res, 400, { error: 'Invalid upload path' }, req);
      return true;
    }

    const uploadMeta = state.uploadsMetadata[decodedRel];
    if (uploadMeta && uploadMeta.roomId) {
      const uploadRoomKey = state.resolveExistingRoomKey(uploadMeta.roomId);
      const access = uploadRoomKey ? state.resolveRoomAccess(session, uploadRoomKey) : null;
      if (!access) {
        sendJson(res, 403, { error: 'Forbidden: you do not have access to this room media' }, req);
        return true;
      }
    } else if (!session.isAdmin) {
      sendJson(res, 403, { error: 'Forbidden: upload is not associated with an accessible room' }, req);
      return true;
    }

    try {
      const stats = await fsPromises.stat(resolvedFile);
      if (!stats.isFile()) {
        sendJson(res, 404, { error: 'Uploaded file not found' }, req);
        return true;
      }

      const ext = path.extname(decodedRel).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stats.size,
        'Cache-Control': 'private, max-age=3600',
        ...getSecurityHeaders(req, security.isProd),
        ...getCorsHeaders(req)
      });
      fs.createReadStream(resolvedFile).pipe(res);
      return true;
    } catch {
      sendJson(res, 404, { error: 'Uploaded file not found' }, req);
      return true;
    }
  }

  return false;
}

module.exports = {
  MAX_UPLOAD_BYTES,
  handleUploadRoutes
};
