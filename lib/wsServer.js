const WebSocket = require('ws');
const decoding = require('lib0/dist/decoding.cjs');
const { setupWSConnection } = require('y-websocket/bin/utils');
const { constantTimeEqualStrings, isOriginAllowed } = require('./roomAuth');
const { getClientIp } = require('./rateLimiter');
const { isValidRoomId, safeCloseSocket, safeSendSocket } = require('./serverState');

/**
 * Writes an explicit HTTP error status response and closes the socket cleanly on rejected WebSocket upgrades.
 * @param {import('net').Socket} socket
 * @param {string} statusLine
 * @param {string} message
 * @param {Record<string, string>} [extraHeaders={}]
 */
function rejectUpgrade(socket, statusLine, message, extraHeaders = {}) {
  if (!socket || socket.destroyed) return;
  const body = String(message || statusLine);
  const headerLines = [
    `HTTP/1.1 ${statusLine}`,
    'Connection: close',
    'Content-Type: text/plain; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body, 'utf8')}`
  ];
  for (const [k, v] of Object.entries(extraHeaders)) {
    headerLines.push(`${k}: ${v}`);
  }
  const response = `${headerLines.join('\r\n')}\r\n\r\n${body}`;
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
    } catch (_destroyErr) {
      // Socket already destroyed during upgrade rejection.
    }
  }
}

/**
 * Attaches the authenticated Yjs CRDT WebSocket relay and room-scoped WebRTC signaling server
 * to an HTTP server instance.
 * @param {import('http').Server} server
 * @param {object} ctx
 * @returns {{ wss: import('ws').Server, webrtcWss: import('ws').Server }}
 */
function setupWebSocketServers(server, ctx) {
  const { security, rateLimitConfig, rateLimiter, state } = ctx;

  const wss = new WebSocket.Server({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 10 * 1024 * 1024
  });

  wss.on('connection', (ws, req, authCtx) => {
    if (!authCtx || authCtx.deletedRoom) {
      safeCloseSocket(ws, 4410, 'Room deleted');
      return;
    }

    const { roomKey, role, sid, viaJti, expiresAt } = authCtx;
    ws._authRoomId = roomKey;
    ws._authRole = role;
    ws._authSid = sid;
    ws._viaJti = viaJti;

    state.registerRoomSocket(roomKey, ws);
    ws.on('close', () => {
      state.unregisterRoomSocket(roomKey, ws);
    });

    const origOn = ws.on.bind(ws);
    ws.on = (event, listener) => {
      if (event === 'message') {
        return origOn('message', (message, isBinary) => {
          if (expiresAt && Date.now() >= expiresAt) {
            safeCloseSocket(ws, 4403, 'Share access expired');
            return;
          }
          const liveAccess = state.resolveRoomAccess(
            sid ? state.sessionsStore[sid] : { sub: 'admin', isAdmin: true, grants: {} },
            roomKey
          );
          if (!liveAccess) {
            safeCloseSocket(ws, 4403, 'Share access revoked');
            return;
          }
          if (role === 'viewer' || liveAccess.role === 'viewer') {
            try {
              const bytes = message instanceof Uint8Array ? message : new Uint8Array(message);
              const decoder = decoding.createDecoder(bytes);
              const msgType = decoding.readVarUint(decoder);
              if (msgType === 0) {
                const syncType = decoding.readVarUint(decoder);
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

    setupWSConnection(ws, req);
  });

  const webrtcWss = new WebSocket.Server({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 64 * 1024
  });

  webrtcWss.on('connection', (ws, _req, authCtx) => {
    const { roomKey, sid, viaJti, expiresAt } = authCtx;
    ws._authRoomId = roomKey;
    ws._authSid = sid;
    ws._viaJti = viaJti;
    const allowedTopics = new Set(state.getRoomCandidateIds(roomKey));

    state.registerWebrtcSocket(roomKey, ws);
    ws.on('close', () => {
      state.unregisterWebrtcSocket(roomKey, ws);
    });

    ws.on('message', (raw) => {
      if (expiresAt && Date.now() >= expiresAt) {
        safeCloseSocket(ws, 4403, 'Share access expired');
        return;
      }
      const liveAccess = state.resolveRoomAccess(
        sid ? state.sessionsStore[sid] : { sub: 'admin', isAdmin: true, grants: {} },
        roomKey
      );
      if (!liveAccess) {
        safeCloseSocket(ws, 4403, 'Share access revoked');
        return;
      }

      let msg;
      try {
        const text = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ping') {
        safeSendSocket(ws, JSON.stringify({ type: 'pong' }));
        return;
      }

      if (msg.type === 'subscribe') {
        if (!Array.isArray(msg.topics) || msg.topics.length === 0 || msg.topics.length > 4) {
          safeCloseSocket(ws, 4403, 'Invalid signaling subscription');
          return;
        }
        for (const topic of msg.topics) {
          if (typeof topic !== 'string' || !allowedTopics.has(topic)) {
            safeCloseSocket(ws, 4403, 'Cross-room signaling blocked');
            return;
          }
        }
        return;
      }

      if (msg.type === 'publish') {
        if (typeof msg.topic !== 'string' || !allowedTopics.has(msg.topic)) {
          safeCloseSocket(ws, 4403, 'Cross-room signaling blocked');
          return;
        }
        if (typeof msg.data !== 'string' || msg.data.length === 0) {
          safeCloseSocket(ws, 4403, 'Encrypted room-secret signaling payload required');
          return;
        }
        const peers = state.activeWebrtcRoomSockets.get(roomKey);
        if (!peers) return;
        const out = JSON.stringify({ type: 'publish', topic: msg.topic, data: msg.data });
        for (const peer of peers) {
          if (peer !== ws && peer.readyState === WebSocket.OPEN) {
            safeSendSocket(peer, out);
          }
        }
      }
    });
  });

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {});
    const wsOrigin = request.headers.origin;
    if (!wsOrigin || !isOriginAllowed(wsOrigin, request, security.allowedOrigins)) {
      return rejectUpgrade(socket, '403 Forbidden', 'Origin not allowed');
    }

    const clientIp = getClientIp(request, rateLimitConfig);
    const wsRl = rateLimiter.consume('wsUpgrade', clientIp, rateLimitConfig.limits.wsUpgrade);
    if (!wsRl.allowed) {
      return rejectUpgrade(socket, '429 Too Many Requests', 'Too many WebSocket connections', {
        'Retry-After': String(wsRl.retryAfterSeconds)
      });
    }

    const { invalidAdminKey, session } = state.getAuthenticatedSession(request);
    if (invalidAdminKey) {
      return rejectUpgrade(socket, '403 Forbidden', 'Invalid admin key');
    }
    if (!session) {
      return rejectUpgrade(socket, '401 Unauthorized', 'Authentication required');
    }

    const rawWsPathPart = String(request.url || '/').split('?')[0];
    if (
      /(?:^|[\\/])\.\.(?:$|[\\/])/.test(rawWsPathPart) ||
      /%2e%2e/i.test(rawWsPathPart) ||
      rawWsPathPart.includes('\\') ||
      rawWsPathPart.includes('\0')
    ) {
      return rejectUpgrade(socket, '400 Bad Request', 'Invalid room identifier');
    }
    const parsedUrl = new URL(request.url || '/', 'http://localhost');

    if (parsedUrl.pathname.startsWith('/webrtc-signal/')) {
      let rawRtcRoom;
      try {
        rawRtcRoom = decodeURIComponent(parsedUrl.pathname.slice('/webrtc-signal/'.length));
      } catch {
        return rejectUpgrade(socket, '400 Bad Request', 'Malformed room name');
      }
      if (!isValidRoomId(rawRtcRoom)) {
        return rejectUpgrade(socket, '400 Bad Request', 'Invalid room identifier');
      }
      const rtcRoomKey = state.resolveExistingRoomKey(rawRtcRoom);
      if (!rtcRoomKey || !state.roomsMetadata[rtcRoomKey]) {
        return rejectUpgrade(socket, '404 Not Found', 'Board not found');
      }
      const rtcAccess = state.resolveRoomAccess(session, rtcRoomKey);
      if (!rtcAccess) {
        return rejectUpgrade(socket, '403 Forbidden', 'Forbidden: no access to this room');
      }
      const expectedSecret = state.roomsMetadata[rtcRoomKey].webrtcSecret;
      const suppliedSecret = parsedUrl.searchParams.get('secret') || '';
      if (
        typeof expectedSecret !== 'string' ||
        expectedSecret.length < 32 ||
        !suppliedSecret ||
        !constantTimeEqualStrings(suppliedSecret, expectedSecret)
      ) {
        return rejectUpgrade(socket, '403 Forbidden', 'Valid room WebRTC secret required');
      }

      webrtcWss.handleUpgrade(request, socket, head, (ws) => {
        webrtcWss.emit('connection', ws, request, {
          roomKey: rtcRoomKey,
          sid: session.sid || null,
          viaJti: rtcAccess.viaJti || null,
          expiresAt: rtcAccess.expiresAt || null
        });
      });
      return;
    }

    let docName;
    try {
      docName = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, ''));
    } catch {
      return rejectUpgrade(socket, '400 Bad Request', 'Malformed room name');
    }

    if (!isValidRoomId(docName)) {
      return rejectUpgrade(socket, '400 Bad Request', 'Invalid room identifier');
    }

    const roomKey = state.resolveExistingRoomKey(docName);
    if (!roomKey) {
      const candidateIds = state.getRoomCandidateIds(docName);
      const deletedMatch = candidateIds.some((cid) => state.deletedRooms.has(cid));
      if (deletedMatch) {
        const wasAuthorized =
          session.isAdmin ||
          candidateIds.some((cid) => state.deletedRoomAuthorizedSubs.get(cid)?.has(session.sub));
        if (wasAuthorized) {
          wss.handleUpgrade(request, socket, head, (ws) => {
            wss.emit('connection', ws, request, { deletedRoom: true });
          });
          return;
        }
      }
      return rejectUpgrade(socket, '404 Not Found', 'Board not found');
    }

    const access = state.resolveRoomAccess(session, roomKey);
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

  return { wss, webrtcWss };
}

module.exports = {
  rejectUpgrade,
  setupWebSocketServers
};
