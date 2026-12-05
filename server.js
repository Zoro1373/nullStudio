const http = require('http');
const path = require('path');
const { setPersistence, docs } = require('y-websocket/bin/utils');
const { loadDotEnvIfPresent, initSecurityConfig } = require('./lib/roomAuth');
const { loadRateLimitConfig, createRateLimiter } = require('./lib/rateLimiter');
const { getSecurityHeaders, validateCsrfAndOrigin } = require('./lib/requestSecurity');
const { createServerState, isValidRoomId } = require('./lib/serverState');
const { createCrdtPersistence } = require('./lib/crdtPersistence');
const { createHttpHelpers } = require('./lib/httpHelpers');
const { handleAuthRoutes } = require('./lib/authRoutes');
const { handleUploadRoutes } = require('./lib/uploadRoutes');
const { handleRoomRoutes } = require('./lib/roomRoutes');
const { handleIntegrationAiRoutes } = require('./lib/integrationAiRoutes');
const { serveStaticAsset } = require('./lib/staticRoutes');
const { setupWebSocketServers } = require('./lib/wsServer');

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
const DATA_DIR = process.env.DATA_ROOT ? path.resolve(process.env.DATA_ROOT) : path.join(__dirname, 'data');
const BACKUPS_DIR = process.env.BACKUPS_DIR ? path.resolve(process.env.BACKUPS_DIR) : path.join(DATA_DIR, 'backups');
const UPLOADS_DIR = process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.join(__dirname, 'uploads');
const ROOMS_FILE = path.join(DATA_DIR, 'rooms.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const UPLOADS_INDEX_FILE = path.join(DATA_DIR, 'uploads.json');

const rateLimitConfig = loadRateLimitConfig(process.env);
const rateLimiter = createRateLimiter({ windowMs: rateLimitConfig.windowMs, maxEntries: 10000 });

const state = createServerState({
  DATA_DIR,
  BACKUPS_DIR,
  UPLOADS_DIR,
  ROOMS_FILE,
  SESSIONS_FILE,
  UPLOADS_INDEX_FILE,
  docs,
  security
});

setPersistence(
  createCrdtPersistence({
    resolveBackupPaths: state.resolveBackupPaths,
    isValidRoomId,
    deletedRooms: state.deletedRooms
  })
);

const httpHelpers = createHttpHelpers({
  security,
  rateLimitConfig,
  rateLimiter,
  getAuthenticatedSession: state.getAuthenticatedSession
});

const ctx = {
  ROOT_DIR: __dirname,
  PUBLIC_DIR,
  UPLOADS_DIR,
  security,
  rateLimitConfig,
  rateLimiter,
  state,
  httpHelpers
};

const { sendJson, getCorsHeaders } = httpHelpers;

const server = http.createServer(async (req, res) => {
  try {
    const rawPathPart = String(req.url || '/').split('?')[0];
    if (
      /(?:^|[\\/])\.\.(?:$|[\\/])/.test(rawPathPart) ||
      /%2e%2e/i.test(rawPathPart) ||
      rawPathPart.includes('\\') ||
      rawPathPart.includes('\0')
    ) {
      req.resume();
      return sendJson(res, 400, { error: 'Invalid request path' }, req);
    }

    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    const csrfCheck = validateCsrfAndOrigin(req, security.allowedOrigins);
    if (!csrfCheck.ok) {
      if (
        req.method === 'OPTIONS' ||
        pathname.startsWith('/api/') ||
        pathname.startsWith('/uploads/') ||
        (req.method !== 'GET' && req.method !== 'HEAD')
      ) {
        req.resume();
        return sendJson(res, csrfCheck.status || 403, { error: csrfCheck.error }, req);
      }
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...getSecurityHeaders(req, security.isProd),
        ...getCorsHeaders(req)
      });
      res.end();
      return;
    }

    if (await handleAuthRoutes(ctx, req, res, pathname)) return;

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

    if (await handleUploadRoutes(ctx, req, res, pathname, parsedUrl)) return;
    if (await handleRoomRoutes(ctx, req, res, pathname)) return;
    if (await handleIntegrationAiRoutes(ctx, req, res, pathname)) return;

    if (pathname.startsWith('/api/')) {
      req.resume();
      return sendJson(res, 404, { error: 'API endpoint not found' }, req);
    }

    serveStaticAsset(ctx, req, res, pathname);
  } catch (err) {
    console.error('[server] Unhandled HTTP error:', err && err.message ? err.message : err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal server error' }, req);
    } else {
      try {
        res.end();
      } catch (_endErr) {
        // Response stream is already destroyed or closed.
      }
    }
  }
});

server.maxConnections = 4096;
server.keepAliveTimeout = 60000;

setupWebSocketServers(server, ctx);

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
