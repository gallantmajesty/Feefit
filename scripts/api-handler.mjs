// Shared API route handler for both local dev server (scripts/serve.mjs)
// and Vercel serverless function (api/index.mjs).
import { runResearch, providerSummary } from './research.mjs';
import { runScamScan, scamStatus } from './scam.mjs';
import { runDeskResearch, submitDeskAnswer } from './desk.mjs';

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

async function readJsonBody(req, limit) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > limit) throw new Error('too large');
      return JSON.parse(req.body.toString('utf8'));
    }
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > limit) throw new Error('too large');
      return JSON.parse(req.body);
    }
    return req.body;
  }
  return JSON.parse(await readBody(req, limit));
}

async function streamNdjson(req, res, runner, errorEventFn, logLabel) {
  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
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
    await runner(emit, { cancelled: () => cancelled });
    await chain;
  } catch (err) {
    emit(errorEventFn(err));
    await chain;
    console.error(logLabel + ':', err && err.message);
  }
  ended = true;
  try { res.end(); } catch { /* closed */ }
}

export async function handleApi(req, res, urlPath) {
  // --- API: precise place search (areas, streets, landmarks, pin codes) ---
  if (req.method === 'GET' && urlPath === '/api/geo/search') {
    const rawQ = String(new URL(req.url, 'http://localhost').searchParams.get('q') || '').trim().slice(0, 120);
    const q = rawQ
      .replace(/\bchock\b/gi, 'chowk')
      .replace(/\bchowck\b/gi, 'chowk')
      .replace(/\bstn\b/gi, 'station')
      .replace(/\brd\b/gi, 'road')
      .replace(/\s+/g, ' ')
      .trim();
    if (q.length < 2) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ results: [] }));
      return true;
    }
    const u = 'https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(q)
      + '&format=jsonv2&addressdetails=1&limit=8&countrycodes=in&accept-language=en';
    const data = await nominatim(u);
    let results = (Array.isArray(data) ? data : [])
      .map(geoSearchResult)
      .filter((x) => x.name && Number.isFinite(x.lat) && Number.isFinite(x.lon));
    if (!results.length) {
      const words = q.replace(/,/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
      for (const cand of [...new Set([q, ...words.slice().reverse()])].slice(0, 3)) {
        try {
          const r = await fetch('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(cand) + '&count=5&language=en&format=json', { signal: AbortSignal.timeout(5000) });
          const om = r.ok ? await r.json() : null;
          const hits = (Array.isArray(om?.results) ? om.results : []).filter((h) => !h.country_code || h.country_code === 'IN');
          if (hits.length) {
            results = hits.map((h) => ({
              name: [h.name, h.admin2, h.admin1].filter(Boolean).join(', '),
              lat: Number(h.latitude),
              lon: Number(h.longitude),
            })).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon));
            break;
          }
        } catch { /* next */ }
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ results }));
    return true;
  }

  // --- API: exact address for GPS coordinates (road, area, city, pin code) ---
  if (req.method === 'GET' && urlPath === '/api/geo/reverse') {
    const sp = new URL(req.url, 'http://localhost').searchParams;
    const lat = Number(sp.get('lat')), lon = Number(sp.get('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'lat/lon required' }));
      return true;
    }
    const u = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=en&lat=${lat}&lon=${lon}`;
    const d = await nominatim(u);
    const a = (d && d.address) || {};
    const spot = [a.house_number, a.road, a.neighbourhood || a.suburb, a.postcode].filter(Boolean);
    const label = shortAddress(a).join(', ') || String(d?.display_name || '').split(',').slice(0, 4).map((s) => s.trim()).join(', ');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ label, spot, postcode: a.postcode || '' }));
    return true;
  }

  // --- API: providers that are configured (names only, never keys) ---
  if (req.method === 'GET' && urlPath === '/api/research/providers') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(providerSummary()));
    return true;
  }

  // --- API: Scam Finder live AI desk (status: names only, never keys) ---
  if (req.method === 'GET' && urlPath === '/api/scam/status') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(scamStatus()));
    return true;
  }

  // --- API: Scam Finder scan (streams AI pipeline events as NDJSON) ---
  if (req.method === 'POST' && urlPath === '/api/scam/scan') {
    let input;
    try {
      input = await readJsonBody(req, 6 * 1024 * 1024);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'Invalid JSON body' }));
      return true;
    }
    await streamNdjson(
      req,
      res,
      (emit, ctx) => runScamScan(input, emit, ctx),
      (err) => ({ t: 'error', code: 'server', message: 'Scan failed: ' + String(err && err.message || err) }),
      'scam scan error'
    );
    return true;
  }

  // --- API: submit real-time MCQ answer for an active Research Desk session ---
  if (req.method === 'POST' && urlPath === '/api/desk/answer') {
    let body;
    try {
      body = await readJsonBody(req, 8 * 1024);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ ok: false }));
      return true;
    }
    const ok = submitDeskAnswer(body.sessionId, body.qId, body.answer);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok }));
    return true;
  }

  // --- API: live Research Desk (OSM centres + transit + travel math + web search + AI cards) ---
  if (req.method === 'POST' && urlPath === '/api/desk') {
    let input;
    try {
      input = await readJsonBody(req, 4 * 1024 * 1024);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'Invalid JSON body' }));
      return true;
    }
    await streamNdjson(
      req,
      res,
      (emit, ctx) => runDeskResearch(input, emit, ctx),
      (err) => ({ t: 'error', message: 'Desk search failed: ' + String(err && err.message || err) }),
      'desk error'
    );
    return true;
  }

  // --- API: deep research (streams progress as NDJSON) ---
  if (req.method === 'POST' && urlPath === '/api/research') {
    let input;
    try {
      input = await readJsonBody(req, 256 * 1024);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'Invalid JSON body' }));
      return true;
    }
    await streamNdjson(
      req,
      res,
      (emit, ctx) => runResearch(input, emit, ctx),
      (err) => ({ t: 'error', message: 'Research failed: ' + String(err && err.message || err) }),
      'research error'
    );
    return true;
  }

  return false;
}
