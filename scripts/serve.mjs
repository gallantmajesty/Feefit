// Zero-dependency server for FeeFit (npm start): static files + the deep
// research API (POST /api/research, streamed as newline-delimited JSON).
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runResearch, providerSummary } from './research.mjs';
import { runScamScan, scamStatus } from './scam.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 5174;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);

    // --- API: providers that are configured (names only, never keys) ---
    if (req.method === 'GET' && urlPath === '/api/research/providers') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(providerSummary()));
      return;
    }

    // --- API: Scam Finder live AI desk (status: names only, never keys) ---
    if (req.method === 'GET' && urlPath === '/api/scam/status') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(scamStatus()));
      return;
    }

    // --- API: Scam Finder scan (streams AI pipeline events as NDJSON) ---
    if (req.method === 'POST' && urlPath === '/api/scam/scan') {
      let input;
      try {
        input = JSON.parse(await readBody(req, 128 * 1024));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'Invalid JSON body' }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      let ended = false;
      let cancelled = false;
      res.on('close', () => { if (!ended) cancelled = true; });
      let chain = Promise.resolve();
      const emit = (event) => {
        if (ended) return;
        chain = chain.then(() => new Promise((resolve) => {
          if (ended) { resolve(); return; }
          res.write(JSON.stringify(event) + '\n', () => resolve());
        }));
      };
      try {
        await runScamScan(input, emit, { cancelled: () => cancelled });
        await chain;
      } catch (err) {
        emit({ t: 'error', code: 'server', message: 'Scan failed: ' + String(err && err.message || err) });
        await chain;
        console.error('scam scan error:', err && err.message);
      }
      ended = true;
      try { res.end(); } catch { /* closed */ }
      return;
    }

    // --- API: deep research (streams progress as NDJSON) ---
    if (req.method === 'POST' && urlPath === '/api/research') {
      let input;
      try {
        input = JSON.parse(await readBody(req, 256 * 1024));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'Invalid JSON body' }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      let ended = false;
      let cancelled = false;
      res.on('close', () => { if (!ended) cancelled = true; });
      let chain = Promise.resolve();
      const emit = (event) => {
        if (ended) return;
        chain = chain.then(() => new Promise((resolve) => {
          if (ended) { resolve(); return; }
          res.write(JSON.stringify(event) + '\n', () => resolve());
        }));
      };
      try {
        await runResearch(input, emit, { cancelled: () => cancelled });
        await chain;
      } catch (err) {
        emit({ t: 'error', message: 'Research failed: ' + String(err && err.message || err) });
        await chain;
        console.error('research error:', err && err.message);
      }
      ended = true;
      try { res.end(); } catch { /* closed */ }
      return;
    }

    // --- static files ---
    let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    if (rel === 'studio') rel = 'studio.html'; // clean app route: /studio
    // never serve dotfiles (.env, .git, ...)
    if (rel.split('/').some((seg) => seg.startsWith('.'))) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const filePath = path.join(root, rel);
    if (!filePath.startsWith(root + path.sep) && filePath !== root) {
      res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Forbidden');
      return;
    }
    const info = await stat(filePath).catch(() => null);
    if (!info || !info.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const body = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch (err) {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' }).end('Server error');
    else try { res.end(); } catch { /* closed */ }
    console.error(err);
  }
});

server.requestTimeout = 0;   // deep research runs can take several minutes
server.headersTimeout = 65000;

server.listen(port, () => {
  console.log(`FeeFit running at http://localhost:${port}`);
  console.log('Press Ctrl+C to stop.');
});
