'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/**
 * Shared read-only static handler for the desktop pet's ephemeral loopback server.
 * Missing extensionless routes fall back to index.html; missing asset files return 404.
 */
function createPetStaticHandler(distDir) {
  const root = path.resolve(distDir);
  const indexFile = path.join(root, 'index.html');

  return function handlePetStaticRequest(req, res) {
    let relPath;
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      relPath = decodeURIComponent(reqUrl.pathname);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    if (relPath.startsWith('/api/')) {
      res.writeHead(204);
      res.end();
      return;
    }
    if (relPath === '/' || relPath === '') relPath = '/index.html';

    const relativePath = relPath.replace(/^[/\\]+/, '');
    let filePath = path.resolve(root, relativePath);
    const insideRoot = path.relative(root, filePath);
    if (
      insideRoot === '..' ||
      insideRoot.startsWith(`..${path.sep}`) ||
      path.isAbsolute(insideRoot)
    ) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    let exists = false;
    let isDirectory = false;
    try {
      const stat = fs.statSync(filePath);
      exists = true;
      isDirectory = stat.isDirectory();
    } catch {
      exists = false;
    }
    if (!exists || isDirectory) {
      // Only extensionless SPA routes may fall back to HTML; never mask a missing asset as 200 HTML.
      if (path.extname(filePath)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      filePath = indexFile;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    });
    stream.pipe(res);
  };
}

module.exports = { createPetStaticHandler, MIME_TYPES };
