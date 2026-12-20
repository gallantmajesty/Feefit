// Zero-dependency server for FeeFit (npm start): static files + the deep
// research API (POST /api/research, streamed as newline-delimited JSON).
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runResearch, providerSummary } from './research.mjs';
import { runScamScan, scamStatus } from './scam.mjs';
import { runDeskResearch, submitDeskAnswer } from './desk.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 5174;

// --- Location lookup proxy (OpenStreetMap Nominatim) ---
// The browser cannot call Nominatim safely: the site blocks generic browser
// User-Agents and allows only 1 request/second. The server adds the app name,
// queues requests, caches answers, and returns short precise labels.
const NOM_UA = 'FeeFit-Hackathon/1.0 (ATLAS 2026 student prototype)';
const geoCache = new Map();
let geoChain = Promise.resolve();
let geoLastAt = 0;
function nominatim(url) {
  if (geoCache.has(url)) return Promise.resolve(geoCache.get(url));
  const task = geoChain.then(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const wait = Math.max(0, 1100 - (Date.now() - geoLastAt));
      if (wait) await new Promise((r) => setTimeout(r, wait));
      geoLastAt = Date.now();
      try {
        const r = await fetch(url, { headers: { 'User-Agent': NOM_UA, 'Accept-Language': 'en' }, signal: AbortSignal.timeout(10000) });
        if (r.status === 429 || r.status === 503 || r.status === 629) { await new Promise((res) => setTimeout(res, 2500 * (attempt + 1))); continue; }
        if (!r.ok) return null;
        const data = await r.json();
        geoCache.set(url, data);
        if (geoCache.size > 200) geoCache.delete(geoCache.keys().next().value);
        return data;
      } catch { /* retry */ }
    }
    return null;
  });
  geoChain = task.catch(() => null);
  return task;
}
function shortAddress(a) {
  return [
    a.road || a.pedestrian || a.neighbourhood || a.suburb,
    a.neighbourhood && a.suburb && a.neighbourhood !== a.suburb ? a.suburb : '',
    a.city || a.town || a.village || a.city_district || a.county,
    a.state,
  ].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i);
}
function geoSearchResult(h) {
  const a = h.address || {};
  const name = String(h.name || '').trim();
  const area = [a.neighbourhood, a.suburb, a.city_district, a.city || a.town || a.village, a.state].filter(Boolean);
  const parts = [name, ...area].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i);
  const label = (parts.length ? parts : String(h.display_name || '').split(',').slice(0, 3).map((s) => s.trim())).join(', ');
  return { name: label, lat: Number(h.lat), lon: Number(h.lon) };
}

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

    // --- API: precise place search (areas, streets, landmarks, pin codes) ---
    if (req.method === 'GET' && urlPath === '/api/geo/search') {
      const q = String(new URL(req.url, 'http://localhost').searchParams.get('q') || '').trim().slice(0, 120);
      if (q.length < 2) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ results: [] }));
        return;
      }
      const u = 'https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(q)
        + '&format=jsonv2&addressdetails=1&limit=8&countrycodes=in&accept-language=en';
      const data = await nominatim(u);
      const results = (Array.isArray(data) ? data : [])
        .map(geoSearchResult)
        .filter((x) => x.name && Number.isFinite(x.lat) && Number.isFinite(x.lon));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ results }));
      return;
    }

    // --- API: exact address for GPS coordinates (road, area, city, pin code) ---
    if (req.method === 'GET' && urlPath === '/api/geo/reverse') {
      const sp = new URL(req.url, 'http://localhost').searchParams;
      const lat = Number(sp.get('lat')), lon = Number(sp.get('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'lat/lon required' }));
        return;
      }
      const u = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=en&lat=${lat}&lon=${lon}`;
      const d = await nominatim(u);
      const a = (d && d.address) || {};
      // Details the student typed: house / landmark / street / pin code.
      const spot = [a.house_number, a.road, a.neighbourhood || a.suburb, a.postcode].filter(Boolean);
      const label = shortAddress(a).join(', ') || String(d?.display_name || '').split(',').slice(0, 4).map((s) => s.trim()).join(', ');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ label, spot, postcode: a.postcode || '' }));
      return;
    }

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
        input = JSON.parse(await readBody(req, 6 * 1024 * 1024));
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

    // --- API: submit real-time MCQ answer for an active Research Desk session ---
    if (req.method === 'POST' && urlPath === '/api/desk/answer') {
      let body;
      try {
        body = JSON.parse(await readBody(req, 8 * 1024));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: false }));
        return;
      }
      const ok = submitDeskAnswer(body.sessionId, body.qId, body.answer);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok }));
      return;
    }

    // --- API: live Research Desk (OSM centres + transit + travel math + web search + AI cards) ---
    if (req.method === 'POST' && urlPath === '/api/desk') {
      let input;
      try {
        input = JSON.parse(await readBody(req, 64 * 1024));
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
        await runDeskResearch(input, emit, { cancelled: () => cancelled });
        await chain;
      } catch (err) {
        emit({ t: 'error', message: 'Desk search failed: ' + String(err && err.message || err) });
        await chain;
        console.error('desk error:', err && err.message);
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
