const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Y = require('yjs');
const { getYDoc, docs } = require('y-websocket/bin/utils');
const { createShareToken } = require('./roomAuth');
const { getSecurityHeaders, readJsonBody, validateBackupPayload } = require('./requestSecurity');
const { isValidRoomId, safeCloseSocket, safeUnlinkIfExists } = require('./serverState');
const { MAX_AUTH_JSON_BYTES } = require('./authRoutes');

const MAX_BACKUP_JSON_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_BACKUP_BINARY_BYTES = 1536 * 1024; // 1.5 MB

/**
 * Handles `/api/rooms` and `/api/rooms/:id/*` endpoints (CRUD, share tokens, WebRTC config, backups).
 * @param {object} ctx
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {string} pathname
 * @returns {Promise<boolean>} True if a room route matched and was handled.
 */
async function handleRoomRoutes(ctx, req, res, pathname) {
  const {
    UPLOADS_DIR,
    security,
    rateLimitConfig,
    state,
    httpHelpers: { getCorsHeaders, sendJson, enforceRateLimit, handleJsonBodyError, requireAuthSession }
  } = ctx;

  if (pathname === '/api/rooms' && req.method === 'GET') {
    const session = requireAuthSession(req, res);
    if (!session) return true;

    const visibleRooms = {};
    for (const [id, meta] of Object.entries(state.roomsMetadata)) {
      if (!meta || typeof meta !== 'object') continue;
      const access = state.resolveRoomAccess(session, id);
      if (!access) continue;
      visibleRooms[id] = state.sanitizeRoomForClient(id, meta, access.role);
    }
    sendJson(res, 200, { rooms: visibleRooms }, req);
    return true;
  }

  if (pathname === '/api/rooms' && req.method === 'POST') {
    if (!enforceRateLimit(req, res, 'roomsMutate', rateLimitConfig.limits.roomsMutate)) return true;
    const session = requireAuthSession(req, res);
    if (!session) {
      req.resume();
      return true;
    }

    try {
      const body = await readJsonBody(req, { maxBytes: MAX_AUTH_JSON_BYTES, maxDepth: 4, allowEmpty: true });
      if (body.roomId !== undefined && typeof body.roomId !== 'string') {
        sendJson(res, 400, { error: 'Invalid roomId type' }, req);
        return true;
      }
      if (body.name !== undefined && typeof body.name !== 'string') {
        sendJson(res, 400, { error: 'Invalid room name type' }, req);
        return true;
      }
      if (body.owner !== undefined && typeof body.owner !== 'string') {
        sendJson(res, 400, { error: 'Invalid room owner type' }, req);
        return true;
      }
      if (body.workspace !== undefined && typeof body.workspace !== 'string') {
        sendJson(res, 400, { error: 'Invalid workspace type' }, req);
        return true;
      }
      const requestedId = body.roomId
        ? body.roomId.trim()
        : 'board-v1-' + crypto.randomUUID().slice(0, 8);
      if (!isValidRoomId(requestedId)) {
        sendJson(
          res,
          400,
          {
            error: 'Invalid roomId. Only 1-80 alphanumeric characters, hyphens, and underscores are allowed.'
          },
          req
        );
        return true;
      }

      const existingKey = state.resolveExistingRoomKey(requestedId);
      if (existingKey && state.roomsMetadata[existingKey]) {
        const access = state.resolveRoomAccess(session, existingKey);
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          sendJson(res, 403, { error: 'Forbidden: room already exists' }, req);
          return true;
        }
      }

      const targetKey = existingKey || requestedId;
      const existing = state.roomsMetadata[targetKey];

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

      for (const cid of state.getRoomCandidateIds(targetKey)) {
        state.deletedRooms.delete(cid);
        state.deletedRoomAuthorizedSubs.delete(cid);
      }

      state.roomsMetadata[targetKey] = {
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
        revokedTokens: existing?.revokedTokens || {},
        webrtcSecret:
          existing && typeof existing.webrtcSecret === 'string' && existing.webrtcSecret.length >= 32
            ? existing.webrtcSecret
            : crypto.randomBytes(32).toString('hex')
      };
      state.saveRoomsMetadata();

      const assignedRole = session.isAdmin ? 'admin' : 'owner';
      sendJson(
        res,
        existing ? 200 : 201,
        { success: true, room: state.sanitizeRoomForClient(targetKey, state.roomsMetadata[targetKey], assignedRole) },
        req
      );
      return true;
    } catch (err) {
      handleJsonBodyError(res, req, err);
      return true;
    }
  }

  if (pathname.startsWith('/api/rooms/')) {
    const parts = pathname.split('/').filter(Boolean); // ['api', 'rooms', roomId, ...]
    if (parts.length >= 3 && parts[0] === 'api' && parts[1] === 'rooms') {
      let rawRoomId;
      try {
        rawRoomId = decodeURIComponent(parts[2]);
      } catch {
        sendJson(res, 400, { error: 'Invalid room id' }, req);
        return true;
      }

      if (!isValidRoomId(rawRoomId)) {
        sendJson(res, 400, { error: 'Invalid room id' }, req);
        return true;
      }

      const session = requireAuthSession(req, res);
      if (!session) {
        req.resume();
        return true;
      }

      const roomKey = state.resolveExistingRoomKey(rawRoomId);
      const access = roomKey ? state.resolveRoomAccess(session, roomKey) : null;

      if (parts.length === 3 && req.method === 'GET') {
        if (!roomKey) {
          const candidateIds = state.getRoomCandidateIds(rawRoomId);
          if (state.deletedRooms.has(rawRoomId) || candidateIds.some((cid) => state.deletedRooms.has(cid))) {
            sendJson(res, 410, { error: 'Room has been deleted' }, req);
            return true;
          }
          sendJson(res, 404, { error: 'Board not found' }, req);
          return true;
        }
        if (!access) {
          sendJson(res, 403, { error: 'Forbidden: you do not have access to this room' }, req);
          return true;
        }
        sendJson(
          res,
          200,
          { room: state.sanitizeRoomForClient(roomKey, state.roomsMetadata[roomKey], access.role) },
          req
        );
        return true;
      }

      if (parts.length === 3 && req.method === 'DELETE') {
        if (!enforceRateLimit(req, res, 'roomsMutate', rateLimitConfig.limits.roomsMutate)) return true;
        if (!roomKey || !state.roomsMetadata[roomKey]) {
          sendJson(res, 404, { error: 'Room not found' }, req);
          return true;
        }
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          sendJson(res, 403, { error: 'Only the room owner or an admin can delete this room' }, req);
          return true;
        }

        const candidateDocIds = state.getRoomCandidateIds(roomKey);
        const formerSubs = new Set();
        if (state.roomsMetadata[roomKey].ownerId) formerSubs.add(state.roomsMetadata[roomKey].ownerId);
        for (const sess of Object.values(state.sessionsStore)) {
          if (sess && sess.grants && sess.grants[roomKey]) {
            formerSubs.add(sess.sub);
            delete sess.grants[roomKey];
          }
        }
        state.saveSessionsStore();

        for (const cid of candidateDocIds) {
          state.deletedRooms.add(cid);
          state.deletedRoomAuthorizedSubs.set(cid, formerSubs);
        }

        delete state.roomsMetadata[roomKey];
        state.saveRoomsMetadata();

        let removedUploads = false;
        for (const [fname, meta] of Object.entries(state.uploadsMetadata)) {
          if (meta && meta.roomId === roomKey) {
            delete state.uploadsMetadata[fname];
            removedUploads = true;
            const p = path.resolve(UPLOADS_DIR, path.basename(fname));
            if (p.startsWith(path.resolve(UPLOADS_DIR) + path.sep)) {
              safeUnlinkIfExists(p);
            }
          }
        }
        if (removedUploads) state.saveUploadsMetadata();

        let closedClients = 0;
        const activeSockets = state.activeRoomSockets.get(roomKey);
        if (activeSockets) {
          for (const conn of Array.from(activeSockets)) {
            closedClients++;
            safeCloseSocket(conn, 4410, 'Room deleted');
          }
          state.activeRoomSockets.delete(roomKey);
        }

        const activeRtcSockets = state.activeWebrtcRoomSockets.get(roomKey);
        if (activeRtcSockets) {
          for (const conn of Array.from(activeRtcSockets)) {
            safeCloseSocket(conn, 4410, 'Room deleted');
          }
          state.activeWebrtcRoomSockets.delete(roomKey);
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
                  safeCloseSocket(conn, 4410, 'Room deleted');
                }
              }
              try {
                activeDoc.destroy();
              } catch (err) {
                console.warn('[server] activeDoc.destroy warning:', err && err.message ? err.message : err);
              }
            }
          }

          const cPaths = state.resolveBackupPaths(cid);
          if (cPaths) {
            safeUnlinkIfExists(cPaths.snapshotPath);
            safeUnlinkIfExists(cPaths.journalPath);
            safeUnlinkIfExists(cPaths.tmpSnapPath);
          }
        }

        sendJson(res, 200, { success: true, deleted: roomKey, closedClients }, req);
        return true;
      }

      if (parts[3] === 'share' && parts.length === 4 && req.method === 'POST') {
        if (!roomKey || !state.roomsMetadata[roomKey]) {
          sendJson(res, 404, { error: 'Room not found' }, req);
          return true;
        }
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          sendJson(res, 403, { error: 'Only the room owner or an admin can create share links' }, req);
          return true;
        }
        try {
          const body = await readJsonBody(req, { maxBytes: MAX_AUTH_JSON_BYTES, maxDepth: 4, allowEmpty: false });
          const role = body.role === 'viewer' ? 'viewer' : body.role === 'editor' ? 'editor' : null;
          if (!role) {
            sendJson(res, 400, { error: 'Share role must be "editor" or "viewer"' }, req);
            return true;
          }
          if (
            body.ttlSeconds !== undefined &&
            (typeof body.ttlSeconds !== 'number' || !Number.isFinite(body.ttlSeconds) || body.ttlSeconds <= 0)
          ) {
            sendJson(res, 400, { error: 'Invalid ttlSeconds value' }, req);
            return true;
          }
          const created = createShareToken({
            roomId: roomKey,
            role,
            secret: security.sessionSecret,
            ttlSeconds: body.ttlSeconds
          });
          const room = state.roomsMetadata[roomKey];
          if (!room.shares || typeof room.shares !== 'object') room.shares = {};
          room.shares[created.jti] = {
            jti: created.jti,
            role: created.role,
            createdAt: created.createdAt,
            expiresAt: created.expiresAt,
            revoked: false
          };
          state.saveRoomsMetadata();
          sendJson(res, 201, {
            success: true,
            roomId: roomKey,
            jti: created.jti,
            role: created.role,
            expiresAt: created.expiresAt,
            token: created.token
          }, req);
          return true;
        } catch (err) {
          handleJsonBodyError(res, req, err);
          return true;
        }
      }

      if (parts[3] === 'shares' && parts.length === 4 && req.method === 'GET') {
        if (!roomKey || !state.roomsMetadata[roomKey]) {
          sendJson(res, 404, { error: 'Room not found' }, req);
          return true;
        }
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          sendJson(res, 403, { error: 'Only the room owner or an admin can inspect share links' }, req);
          return true;
        }
        const room = state.roomsMetadata[roomKey];
        const shares = Object.values(room.shares || {}).map((s) => ({
          jti: s.jti,
          role: s.role,
          createdAt: s.createdAt,
          expiresAt: s.expiresAt,
          revoked: Boolean(s.revoked || (room.revokedTokens && room.revokedTokens[s.jti]))
        }));
        sendJson(res, 200, { shares }, req);
        return true;
      }

      if (parts[3] === 'share' && parts.length === 5 && req.method === 'DELETE') {
        if (!roomKey || !state.roomsMetadata[roomKey]) {
          sendJson(res, 404, { error: 'Room not found' }, req);
          return true;
        }
        if (!access || (access.role !== 'owner' && access.role !== 'admin')) {
          sendJson(res, 403, { error: 'Only the room owner or an admin can revoke share links' }, req);
          return true;
        }
        const jti = decodeURIComponent(parts[4]);
        if (!/^[a-zA-Z0-9_-]{4,64}$/.test(jti)) {
          sendJson(res, 400, { error: 'Invalid share token id' }, req);
          return true;
        }
        const room = state.roomsMetadata[roomKey];
        if (!room.revokedTokens || typeof room.revokedTokens !== 'object') room.revokedTokens = {};
        room.revokedTokens[jti] = true;
        if (room.shares && room.shares[jti]) {
          room.shares[jti].revoked = true;
        }
        state.saveRoomsMetadata();

        let revokedSessions = 0;
        for (const sess of Object.values(state.sessionsStore)) {
          if (sess && sess.grants && sess.grants[roomKey] && sess.grants[roomKey].viaJti === jti) {
            delete sess.grants[roomKey];
            revokedSessions++;
          }
        }
        if (revokedSessions > 0) state.saveSessionsStore();

        let disconnectedSockets = 0;
        const sockSet = state.activeRoomSockets.get(roomKey);
        if (sockSet) {
          for (const ws of Array.from(sockSet)) {
            if (ws._viaJti === jti) {
              disconnectedSockets++;
              state.unregisterRoomSocket(roomKey, ws);
              safeCloseSocket(ws, 4403, 'Share access revoked');
            }
          }
        }
        const rtcSockSet = state.activeWebrtcRoomSockets.get(roomKey);
        if (rtcSockSet) {
          for (const ws of Array.from(rtcSockSet)) {
            if (ws._viaJti === jti) {
              state.unregisterWebrtcSocket(roomKey, ws);
              safeCloseSocket(ws, 4403, 'Share access revoked');
            }
          }
        }
        sendJson(res, 200, { success: true, revoked: jti, disconnectedSockets }, req);
        return true;
      }

      if (parts[3] === 'webrtc-config' && parts.length === 4 && req.method === 'GET') {
        if (!roomKey || !state.roomsMetadata[roomKey]) {
          sendJson(res, 404, { error: 'Room not found' }, req);
          return true;
        }
        if (!access) {
          sendJson(res, 403, { error: 'Forbidden: no access to this room WebRTC config' }, req);
          return true;
        }
        const webrtcSecret = state.ensureRoomWebrtcSecret(roomKey);
        sendJson(
          res,
          200,
          {
            roomId: roomKey,
            webrtcSecret,
            signalingPath: `/webrtc-signal/${encodeURIComponent(roomKey)}`
          },
          req
        );
        return true;
      }

      if (parts[3] === 'backup' && parts.length === 4) {
        if (!roomKey || !state.roomsMetadata[roomKey]) {
          sendJson(res, 404, { error: 'Room not found or has been deleted' }, req);
          return true;
        }
        if (!access) {
          sendJson(res, 403, { error: 'Forbidden: no access to this room backup' }, req);
          return true;
        }
        const paths = state.resolveBackupPaths(roomKey);
        if (!paths) {
          sendJson(res, 400, { error: 'Invalid room id for backup' }, req);
          return true;
        }
        const { snapshotPath } = paths;

        if (req.method === 'GET') {
          if (!fs.existsSync(snapshotPath)) {
            const ydoc = getYDoc(roomKey);
            const bytes = Y.encodeStateAsUpdate(ydoc);
            const tmpSnap = `${snapshotPath}.tmp.${process.pid}`;
            fs.writeFileSync(tmpSnap, Buffer.from(bytes));
            fs.renameSync(tmpSnap, snapshotPath);
          }
          const data = fs.readFileSync(snapshotPath);
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${roomKey}_backup.bin"`,
            'Content-Length': data.length,
            ...getSecurityHeaders(req, security.isProd),
            ...getCorsHeaders(req)
          });
          res.end(data);
          return true;
        }

        if (req.method === 'POST') {
          if (access.role !== 'owner' && access.role !== 'admin') {
            req.resume();
            sendJson(res, 403, { error: 'Only the room owner or an admin can restore backups' }, req);
            return true;
          }
          try {
            const body = await readJsonBody(req, {
              maxBytes: MAX_BACKUP_JSON_BYTES,
              maxDepth: 4,
              allowEmpty: false
            });
            const validated = validateBackupPayload(body, Y, {
              maxBinaryBytes: MAX_BACKUP_BINARY_BYTES,
              maxElements: 5000
            });
            if (!validated.ok) {
              sendJson(res, validated.status || 400, { error: validated.error }, req);
              return true;
            }
            const ydoc = getYDoc(roomKey);
            Y.applyUpdate(ydoc, validated.update);
            const tmpSnap = `${snapshotPath}.tmp.${process.pid}`;
            fs.writeFileSync(tmpSnap, validated.update);
            fs.renameSync(tmpSnap, snapshotPath);
            sendJson(res, 200, { success: true, message: 'Room snapshot restored cleanly' }, req);
            return true;
          } catch (err) {
            handleJsonBodyError(res, req, err);
            return true;
          }
        }
      }
    }
  }

  return false;
}

module.exports = {
  MAX_BACKUP_JSON_BYTES,
  MAX_BACKUP_BINARY_BYTES,
  handleRoomRoutes
};
