const fs = require('fs');
const path = require('path');
const { getSecurityHeaders } = require('./requestSecurity');
const { MIME_TYPES, escapeHtml } = require('./httpHelpers');

const ROOT_PUBLIC_ALLOWLIST = new Set(['icon.svg', 'manifest.json']);

/**
 * Serves built frontend assets from `dist/` and explicit public root files (`icon.svg`, `manifest.json`).
 * Rejects path traversal and dotfiles with hardened HTTP headers.
 * @param {object} ctx
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 * @param {string} pathname
 */
function serveStaticAsset(ctx, req, res, pathname) {
  const { PUBLIC_DIR, ROOT_DIR, security } = ctx;

  let reqPath = pathname;
  if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(reqPath);
  } catch {
    res.writeHead(400, {
      'Content-Type': 'text/plain; charset=utf-8',
      ...getSecurityHeaders(req, security.isProd)
    });
    res.end('400 Bad Request');
    return;
  }

  if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
    res.writeHead(400, {
      'Content-Type': 'text/plain; charset=utf-8',
      ...getSecurityHeaders(req, security.isProd)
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
      const resolvedRoot = path.resolve(ROOT_DIR);
      const candidateRoot = path.resolve(resolvedRoot, segments[0]);
      if (candidateRoot.startsWith(resolvedRoot + path.sep) && fs.existsSync(candidateRoot)) {
        filePath = candidateRoot;
      }
    }
  }

  if (!filePath) {
    res.writeHead(404, {
      'Content-Type': 'text/html; charset=utf-8',
      ...getSecurityHeaders(req, security.isProd)
    });
    res.end(`<h3>404 Not Found</h3><p>${escapeHtml(decodedPath)}</p>`);
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, {
        'Content-Type': 'text/html; charset=utf-8',
        ...getSecurityHeaders(req, security.isProd)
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
      ...getSecurityHeaders(req, security.isProd)
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

module.exports = {
  ROOT_PUBLIC_ALLOWLIST,
  serveStaticAsset
};
