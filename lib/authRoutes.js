const {
  constantTimeEqualStrings,
  signPayload,
  verifyShareToken,
  formatSessionCookie,
  formatClearSessionCookie,
  normalizeCanonicalRoomId
} = require('./roomAuth');
const { readJsonBody } = require('./requestSecurity');
const { isValidRoomId, safeCloseSocket } = require('./serverState');

const MAX_AUTH_JSON_BYTES = 64 * 1024; // 64 KB

/**
 * Handles `/api/auth/*` endpoints (session bootstrap, admin unlock, logout, share token exchange).
 * @param {object} ctx
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {string} pathname
 * @returns {Promise<boolean>} True if the request matched an auth route and was handled.
 */
async function handleAuthRoutes(ctx, req, res, pathname) {
  const {
    security,
    rateLimitConfig,
    state,
    httpHelpers: { sendJson, enforceRateLimit, handleJsonBodyError }
  } = ctx;

  if (pathname === '/api/auth/session' && req.method === 'GET') {
    const { invalidAdminKey, session } = state.getAuthenticatedSession(req);
    if (invalidAdminKey) {
      sendJson(res, 403, { authenticated: false, error: 'Invalid admin key' }, req);
      return true;
    }
    if (!session) {
      sendJson(res, 200, { authenticated: false, userId: null, isAdmin: false }, req);
      return true;
    }
    sendJson(
      res,
      200,
      { authenticated: true, userId: session.sub, isAdmin: Boolean(session.isAdmin) },
      req
    );
    return true;
  }

  if (pathname === '/api/auth/session' && req.method === 'POST') {
    if (!enforceRateLimit(req, res, 'authSession', rateLimitConfig.limits.authSession)) return true;
    try {
      await readJsonBody(req, { maxBytes: MAX_AUTH_JSON_BYTES, maxDepth: 4, allowEmpty: true });
    } catch (err) {
      handleJsonBodyError(res, req, err);
      return true;
    }
    const existing = state.getAuthenticatedSession(req);
    if (existing.invalidAdminKey) {
      sendJson(res, 403, { error: 'Invalid admin key' }, req);
      return true;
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
      sendJson(
        res,
        200,
        { authenticated: true, userId: existing.session.sub, isAdmin: Boolean(existing.session.isAdmin) },
        req,
        { 'Set-Cookie': formatSessionCookie(signed, req, security.isProd) }
      );
      return true;
    }
    const { record, signedCookie } = state.createServerSessionRecord({ isAdmin: false });
    sendJson(
      res,
      201,
      { authenticated: true, userId: record.sub, isAdmin: false },
      req,
      { 'Set-Cookie': formatSessionCookie(signedCookie, req, security.isProd) }
    );
    return true;
  }

  if (pathname === '/api/auth/admin' && req.method === 'POST') {
    if (!enforceRateLimit(req, res, 'authAdmin', rateLimitConfig.limits.authAdmin)) return true;
    if (!security.adminKey) {
      req.resume();
      sendJson(res, 503, { error: 'ADMIN_KEY is not configured on the server' }, req);
      return true;
    }
    try {
      const body = await readJsonBody(req, { maxBytes: MAX_AUTH_JSON_BYTES, maxDepth: 4, allowEmpty: true });
      const headerKey = req.headers['x-admin-key'];
      const bodyKey = body.adminKey;
      if (bodyKey !== undefined && typeof bodyKey !== 'string') {
        sendJson(res, 400, { error: 'Invalid adminKey type' }, req);
        return true;
      }
      const suppliedKey = String(headerKey !== undefined ? headerKey : bodyKey || '');
      if (!suppliedKey || suppliedKey.length > 512 || !constantTimeEqualStrings(suppliedKey, security.adminKey)) {
        sendJson(res, 403, { error: 'Invalid admin key' }, req);
        return true;
      }
      const existing = state.getAuthenticatedSession(req);
      if (existing.session && existing.session.sid && state.sessionsStore[existing.session.sid]) {
        const rec = state.sessionsStore[existing.session.sid];
        rec.isAdmin = true;
        state.saveSessionsStore();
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
        sendJson(
          res,
          200,
          { authenticated: true, userId: rec.sub, isAdmin: true },
          req,
          { 'Set-Cookie': formatSessionCookie(signed, req, security.isProd) }
        );
        return true;
      }
      const { record, signedCookie } = state.createServerSessionRecord({ isAdmin: true });
      sendJson(
        res,
        200,
        { authenticated: true, userId: record.sub, isAdmin: true },
        req,
        { 'Set-Cookie': formatSessionCookie(signedCookie, req, security.isProd) }
      );
      return true;
    } catch (err) {
      handleJsonBodyError(res, req, err);
      return true;
    }
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const existing = state.getAuthenticatedSession(req);
    if (existing.session && existing.session.sid && state.sessionsStore[existing.session.sid]) {
      const targetSid = existing.session.sid;
      delete state.sessionsStore[targetSid];
      state.saveSessionsStore();
      for (const [, sockSet] of state.activeRoomSockets.entries()) {
        for (const ws of Array.from(sockSet)) {
          if (ws._authSid === targetSid) {
            safeCloseSocket(ws, 4401, 'Session ended');
          }
        }
      }
      for (const [, sockSet] of state.activeWebrtcRoomSockets.entries()) {
        for (const ws of Array.from(sockSet)) {
          if (ws._authSid === targetSid) {
            safeCloseSocket(ws, 4401, 'Session ended');
          }
        }
      }
    }
    sendJson(res, 200, { success: true }, req, {
      'Set-Cookie': formatClearSessionCookie(req, security.isProd)
    });
    return true;
  }

  if (pathname === '/api/auth/exchange' && req.method === 'POST') {
    if (!enforceRateLimit(req, res, 'authExchange', rateLimitConfig.limits.authExchange)) return true;
    try {
      const body = await readJsonBody(req, { maxBytes: MAX_AUTH_JSON_BYTES, maxDepth: 4, allowEmpty: false });
      const token = typeof body.token === 'string' ? body.token.trim() : '';
      if (!token || token.length > 4096) {
        sendJson(res, 400, { error: 'Missing or invalid share token' }, req);
        return true;
      }
      if (body.roomId !== undefined && (typeof body.roomId !== 'string' || !isValidRoomId(body.roomId.trim()))) {
        sendJson(res, 400, { error: 'Invalid roomId format' }, req);
        return true;
      }
      const tokenPayload = verifyShareToken(token, security.sessionSecret);
      if (!tokenPayload) {
        sendJson(res, 401, { error: 'Invalid or expired share token' }, req);
        return true;
      }

      const tokenRoomKey = state.resolveExistingRoomKey(tokenPayload.roomId);
      if (!tokenRoomKey || !state.roomsMetadata[tokenRoomKey]) {
        sendJson(res, 404, { error: 'Shared room no longer exists' }, req);
        return true;
      }

      if (body.roomId) {
        const requestedKey = state.resolveExistingRoomKey(String(body.roomId).trim());
        const normalizedReq = normalizeCanonicalRoomId(String(body.roomId).trim(), isValidRoomId);
        const matchesTokenRoom =
          requestedKey === tokenRoomKey ||
          (normalizedReq &&
            normalizeCanonicalRoomId(tokenRoomKey, isValidRoomId) === normalizedReq);
        if (!matchesTokenRoom) {
          sendJson(res, 403, { error: 'Share token does not match the requested room' }, req);
          return true;
        }
      }

      const room = state.roomsMetadata[tokenRoomKey];
      if (
        (room.revokedTokens && room.revokedTokens[tokenPayload.jti]) ||
        (room.shares && room.shares[tokenPayload.jti] && room.shares[tokenPayload.jti].revoked)
      ) {
        sendJson(res, 403, { error: 'This share link has been revoked by the room owner' }, req);
        return true;
      }

      const existing = state.getAuthenticatedSession(req);
      if (existing.invalidAdminKey) {
        sendJson(res, 403, { error: 'Invalid admin key' }, req);
        return true;
      }

      let sessRecord;
      let signedCookie;
      if (existing.session && existing.session.sid && state.sessionsStore[existing.session.sid]) {
        sessRecord = state.sessionsStore[existing.session.sid];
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
        const created = state.createServerSessionRecord({ isAdmin: false });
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
      state.saveSessionsStore();

      sendJson(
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
      return true;
    } catch (err) {
      handleJsonBodyError(res, req, err);
      return true;
    }
  }

  return false;
}

module.exports = {
  MAX_AUTH_JSON_BYTES,
  handleAuthRoutes
};
