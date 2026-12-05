const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_MS,
  constantTimeEqualStrings,
  signPayload,
  verifySignedToken,
  parseCookies,
  migrateLegacyRoomsStore
} = require('./roomAuth');

/**
 * Safely closes a WebSocket connection without throwing on already-closing sockets.
 * @param {import('ws')} ws
 * @param {number} code
 * @param {string} reason
 */
function safeCloseSocket(ws, code, reason) {
  if (!ws || typeof ws.close !== 'function') return;
  try {
    ws.close(code, reason);
  } catch (err) {
    if (err && err.code !== 'ERR_INVALID_STATE') {
      console.warn('[server] ws.close warning:', err && err.message ? err.message : err);
    }
  }
}

/**
 * Safely sends a WebSocket frame while logging unexpected transport failures.
 * @param {import('ws')} ws
 * @param {string | Buffer} payload
 */
function safeSendSocket(ws, payload) {
  if (!ws || typeof ws.send !== 'function') return;
  try {
    ws.send(payload);
  } catch (err) {
    console.warn('[server] ws.send warning:', err && err.message ? err.message : err);
  }
}

/**
 * Removes a file synchronously if it exists, logging non-ENOENT failures.
 * @param {string} filePath
 */
function safeUnlinkIfExists(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (err) {
    console.warn('[server] Failed to remove file:', filePath, err && err.message ? err.message : err);
  }
}

/**
 * Validates that a room identifier matches safe `[a-zA-Z0-9_-]{1,80}` constraints.
 * @param {unknown} roomId
 * @returns {boolean}
 */
function isValidRoomId(roomId) {
  return typeof roomId === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(roomId);
}

/**
 * Creates the server's runtime state store for rooms, sessions, uploads, and live sockets.
 * @param {object} config
 * @param {string} config.DATA_DIR
 * @param {string} config.BACKUPS_DIR
 * @param {string} config.UPLOADS_DIR
 * @param {string} config.ROOMS_FILE
 * @param {string} config.SESSIONS_FILE
 * @param {string} config.UPLOADS_INDEX_FILE
 * @param {Map<string, unknown>} config.docs
 * @param {object} config.security
 */
function createServerState({
  DATA_DIR,
  BACKUPS_DIR,
  UPLOADS_DIR,
  ROOMS_FILE,
  SESSIONS_FILE,
  UPLOADS_INDEX_FILE,
  docs,
  security
}) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(BACKUPS_DIR)) fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

  const deletedRooms = new Set();
  const deletedRoomAuthorizedSubs = new Map();
  const activeRoomSockets = new Map();
  const activeWebrtcRoomSockets = new Map();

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

  let sessionsStore = {};
  function pruneExpiredSessions(now = Date.now()) {
    let pruned = 0;
    for (const [sid, s] of Object.entries(sessionsStore)) {
      if (!s || typeof s.expiresAt !== 'number' || s.expiresAt <= now) {
        delete sessionsStore[sid];
        pruned++;
        continue;
      }
      if (s.grants && typeof s.grants === 'object') {
        for (const [rk, grant] of Object.entries(s.grants)) {
          if (!grant || typeof grant.expiresAt !== 'number' || grant.expiresAt <= now) {
            delete s.grants[rk];
            pruned++;
          }
        }
      }
    }
    return pruned;
  }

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
      pruneExpiredSessions();
      const tmpPath = `${SESSIONS_FILE}.tmp.${process.pid}`;
      fs.writeFileSync(tmpPath, JSON.stringify(sessionsStore, null, 2), 'utf8');
      fs.renameSync(tmpPath, SESSIONS_FILE);
    } catch (e) {
      console.error('Failed to save sessions store:', e);
    }
  }

  pruneExpiredSessions();
  const sessionPruneTimer = setInterval(() => {
    if (pruneExpiredSessions() > 0) {
      saveSessionsStore();
    }
  }, 10 * 60 * 1000);
  if (typeof sessionPruneTimer.unref === 'function') {
    sessionPruneTimer.unref();
  }

  let uploadsMetadata = {};
  if (fs.existsSync(UPLOADS_INDEX_FILE)) {
    try {
      const rawUploads = JSON.parse(fs.readFileSync(UPLOADS_INDEX_FILE, 'utf8'));
      if (rawUploads && typeof rawUploads === 'object' && !Array.isArray(rawUploads)) {
        uploadsMetadata = rawUploads;
      }
    } catch {
      uploadsMetadata = {};
    }
  }

  function saveUploadsMetadata() {
    try {
      const tmpPath = `${UPLOADS_INDEX_FILE}.tmp.${process.pid}`;
      fs.writeFileSync(tmpPath, JSON.stringify(uploadsMetadata, null, 2), 'utf8');
      fs.renameSync(tmpPath, UPLOADS_INDEX_FILE);
    } catch (e) {
      console.error('Failed to save uploads metadata:', e);
    }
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

  function registerWebrtcSocket(canonicalRoomId, ws) {
    if (!activeWebrtcRoomSockets.has(canonicalRoomId)) {
      activeWebrtcRoomSockets.set(canonicalRoomId, new Set());
    }
    activeWebrtcRoomSockets.get(canonicalRoomId).add(ws);
  }

  function unregisterWebrtcSocket(canonicalRoomId, ws) {
    const set = activeWebrtcRoomSockets.get(canonicalRoomId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) activeWebrtcRoomSockets.delete(canonicalRoomId);
    }
  }

  function ensureRoomWebrtcSecret(roomKey) {
    const room = roomsMetadata[roomKey];
    if (!room) return null;
    if (typeof room.webrtcSecret !== 'string' || room.webrtcSecret.length < 32) {
      room.webrtcSecret = crypto.randomBytes(32).toString('hex');
      saveRoomsMetadata();
    }
    return room.webrtcSecret;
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

  return {
    roomsMetadata,
    sessionsStore,
    uploadsMetadata,
    deletedRooms,
    deletedRoomAuthorizedSubs,
    activeRoomSockets,
    activeWebrtcRoomSockets,
    saveRoomsMetadata,
    saveSessionsStore,
    saveUploadsMetadata,
    pruneExpiredSessions,
    resolveBackupPaths,
    registerRoomSocket,
    unregisterRoomSocket,
    registerWebrtcSocket,
    unregisterWebrtcSocket,
    ensureRoomWebrtcSecret,
    resolveExistingRoomKey,
    getRoomCandidateIds,
    createServerSessionRecord,
    getAuthenticatedSession,
    resolveRoomAccess,
    sanitizeRoomForClient
  };
}

module.exports = {
  safeCloseSocket,
  safeSendSocket,
  safeUnlinkIfExists,
  isValidRoomId,
  createServerState
};
