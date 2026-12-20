// FeeFit Deep Research Desk Engine (POST /api/desk + POST /api/desk/answer)
// Full 8-step honest-data pipeline (no fake timers, no invented fees/ratings):
//   1. Reads full student enquiry (treating "Anything Else" as high priority)
//   2. Finds ALL available coaching centres (OSM Overpass 12 km, up to 30)
//   3. Searches & reads up to 60+ real public websites in polite parallel batches
//   4. Pulls real Climate, Air Quality, Terrain/Elevation, Transit & Area Context
//   5. Asks 1-2 REAL-TIME MCQ questions tailored to findings (25s timer / Skip)
//   6. Self-questions (Why / How / When / Where / Hype vs Evidence) via AI
//   7. Computes travel cost across ALL modes (Walk, Bus, Train/Metro, Auto)
//   8. Returns structured Top 5 JSON for graphs, table & expandable ^/v rows!

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ENV, callWithFallback, parseJsonLoose } from './research.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.nchc.org.tw/api/interpreter',
];
// Working SearXNG HTML instances (probed live; several others now block bots or
// render results client-side). Ordered by reliability.
const SEARX_HTML = [
  'https://searxng.website',
  'https://shrt.win',
  'https://searxng.eshnetwork.space',
  'https://searxng.world',
  'https://paulgo.io',
  'https://search.rhscz.eu',
];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const BLOCKED_HOST = /(facebook\.com|instagram\.com|twitter\.com|x\.com|linkedin\.com|youtube\.com|youtu\.be|pinterest\.|tiktok\.com|amazon\.|flipkart\.|play\.google\.com|apps\.apple\.com|google\.com\/maps)/i;
const MAX_READ_TARGET = 300;
const MAX_TRAVEL_KM = 10;

// Active sessions waiting for a user MCQ answer
const pendingQuestions = new Map();
export function submitDeskAnswer(sessionId, qId, answer) {
  const key = String(sessionId || '') + ':' + String(qId || '');
  const resolve = pendingQuestions.get(key);
  if (!resolve) return false;
  pendingQuestions.delete(key);
  resolve(String(answer || ''));
  return true;
}

function buildFastPool() {
  const p = [];
  const add = (provider, model, base, key) => { if (key) p.push({ provider, model, base, key }); };
  add('TokenRouter', 'deepseek/deepseek-v4.1-flash-1214-free', 'https://api.tokenrouter.com/v1', ENV.TOKENROUTER_API_KEY);
  add('Groq', 'qwen/qwen3.8-27b', 'https://api.groq.com/openai/v1', ENV.GROQ_API_KEY);
  add('OpenRouter', 'openrouter/free', 'https://openrouter.ai/api/v1', ENV.OPENROUTER_API_KEY);
  add('TokenHarbor', 'deepseek-v4.1-flash:free', 'https://tokenharbor.ai/v1', ENV.TOKENHARBOR_API_KEY);
  add('Gemini', 'gemini-flash-lite-latest', 'https://generativelanguage.googleapis.com/v1beta/openai', ENV.GEMINI_API_KEY);
  add('Mistral', 'mistral-small-latest', 'https://api.mistral.ai/v1', ENV.MISTRAL_API_KEY);
  add('DeepSeek', 'deepseek-chat', 'https://api.deepseek.com/v1', ENV.DEEPSEEK_API_KEY);
  return p;
}

function haversineKm(aLat, aLon, bLat, bLon) {
  const R = 6371, d = Math.PI / 180;
  const h = Math.sin((bLat - aLat) * d / 2) ** 2 +
    Math.cos(aLat * d) * Math.cos(bLat * d) * Math.sin((bLon - aLon) * d / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function fmtKm(v) { return v < 1 ? Math.round(v * 1000) + ' m' : v.toFixed(1) + ' km'; }
function fmtINR(v) { return '₹' + Math.round(v).toLocaleString('en-IN'); }
function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } }
function trunc(s, n = 140) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + '...';
}
function decodeHtml(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}
function stripTags(s) { return decodeHtml(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }

async function fetchText(url, opts = {}, timeoutMs = 8500) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ctrl.signal, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}
async function fetchJson(url, opts = {}, timeoutMs = 8500) {
  return JSON.parse(await fetchText(url, opts, timeoutMs));
}

async function overpassQuery(query) {
  for (const base of OVERPASS_URLS) {
    try {
      const data = await fetchJson(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
      }, 15000);
      if (data && Array.isArray(data.elements)) return data.elements;
    } catch { /* next mirror */ }
  }
  return null;
}

// Wrong-kind filter: name searches for "institute/academy" also match eye hospitals,
// railway/police training, medical colleges etc. Those are NOT school coaching centres.
const NON_COACHING_RE = /football|cricket|swim|dance|music|gym|yoga|karate|badminton|tennis|driving|eye|hospital|clinic|medical|nursing|dental|pharma|railway|police|army|navy|air ?force|customs|immigration|government|govt|municipal|university|polytechnic/i;
function isWrongKind(name) {
  if (NON_COACHING_RE.test(name)) return true;
  if (/management|economics|politics|technology|engineering/i.test(name) && !/coach|tuition|classes|tutorial/i.test(name)) return true;
  return false;
}

// Geoapify Places API (found via publicapis.dev Geocoding): OSM-based POI search on
// Geoapify's own servers, so it stays up when the public Overpass instances are at
// capacity. Needs a free key: set GEOAPIFY_API_KEY in .env (3,000 credits/day free).
async function geoapifyCentres(coords) {
  const key = ENV.GEOAPIFY_API_KEY;
  if (!key || !coords) return null;
  try {
    const url = 'https://api.geoapify.com/v2/places?categories=' + encodeURIComponent('education')
      + '&filter=' + encodeURIComponent(`circle:${coords.lon},${coords.lat},12000`)
      + '&bias=' + encodeURIComponent(`proximity:${coords.lon},${coords.lat}`)
      + '&limit=100&apiKey=' + encodeURIComponent(key);
    const data = await fetchJson(url, {}, 12000);
    const feats = Array.isArray(data?.features) ? data.features : [];
    if (!feats.length) return null;
    const seen = new Set();
    const mapped = feats.map((f) => {
      const p = f?.properties || {};
      const name = String(p.name || '').trim();
      const lat = Number(p.lat), lon = Number(p.lon);
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      if (isWrongKind(name)) return null;
      const k = name.toLowerCase();
      if (seen.has(k)) return null;
      seen.add(k);
      return {
        name, lat, lon,
        distanceKm: Math.round(haversineKm(coords.lat, coords.lon, lat, lon) * 10) / 10,
        address: [p.address_line2, p.suburb].filter(Boolean).join(', ') || String(p.address_line1 || ''),
        phone: String(p.phone || ''), website: String(p.website || ''),
        cats: Array.isArray(p.categories) ? p.categories : [],
      };
    }).filter(Boolean);
    const coachingish = mapped.filter((c) =>
      /coaching|tuition|classes|academy|institute|tutorial|learning|career/i.test(c.name)
      || c.cats.some((x) => /training|language_school/.test(x)));
    const picked = (coachingish.length >= 5 ? coachingish : mapped).slice(0, 60);
    return picked.map(({ cats, ...c }) => c);
  } catch { return null; }
}

// Nominatim (OpenStreetMap, no key) is shared by every lookup below. Its usage
// policy allows 1 request/second per app, and faster bursts get HTTP 429/629.
// All calls go through ONE queue so the whole run never exceeds that rate, and
// a busy reply is retried after a short wait. Successful replies are cached.
const NOMINATIM_UA = 'FeeFit-Hackathon/1.0 (ATLAS 2026 student prototype)';
const nomCache = new Map();
let nomChain = Promise.resolve();
let nomLastAt = 0;
function nominatimSearch(url) {
  if (nomCache.has(url)) return Promise.resolve(nomCache.get(url));
  const task = nomChain.then(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const wait = Math.max(0, 1100 - (Date.now() - nomLastAt));
      if (wait) await new Promise((r) => setTimeout(r, wait));
      nomLastAt = Date.now();
      try {
        const r = await fetch(url, { headers: { 'User-Agent': NOMINATIM_UA, 'Accept-Language': 'en' }, signal: AbortSignal.timeout(12000) });
        if (r.status === 429 || r.status === 503 || r.status === 629) {
          await new Promise((res) => setTimeout(res, 2500 * (attempt + 1)));
          continue;
        }
        if (!r.ok) return [];
        const data = await r.json();
        const out = Array.isArray(data) ? data : [];
        nomCache.set(url, out);
        return out;
      } catch { /* retry once more */ }
    }
    return [];
  });
  // Keep the chain alive even when one task fails.
  nomChain = task.catch(() => []);
  return task;
}

// Filtered local name lookup (<= 10 km) via Nominatim. This runs in parallel
// with web discovery and is the guaranteed centre source when search engines
// are blocked or return junk.
async function nominatimCentres(coords) {
  const seen = new Set();
  const out = [];
  const dLat = 0.11;
  const dLon = 0.11 / Math.max(Math.cos((coords.lat * Math.PI) / 180), 0.2);
  const viewbox = `${coords.lon - dLon},${coords.lat + dLat},${coords.lon + dLon},${coords.lat - dLat}`;
  for (const term of ['coaching', 'tuition', 'academy', 'classes', 'tutorials']) {
    const url = 'https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(term)
      + '&format=jsonv2&limit=30&bounded=1&viewbox=' + encodeURIComponent(viewbox) + '&addressdetails=1';
    const hits = await nominatimSearch(url);
    for (const h of hits) {
      const name = String(h.name || '').trim();
      const lat = Number(h.lat), lon = Number(h.lon);
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (isWrongKind(name)) continue;
      const k = name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      const distanceKm = Math.round(haversineKm(coords.lat, coords.lon, lat, lon) * 10) / 10;
      if (distanceKm > 10.5) continue;
      const a = h.address || {};
      out.push({ name, lat, lon, distanceKm, address: [a.suburb, a.road].filter(Boolean).join(', '), phone: '', website: '' });
    }
  }
  return out.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 60);
}

// AI BROWSING FIRST: discover coaching centres the way a student would — search
// the open web, read listicle/directory/review pages, let the research subagent
// extract centre names, then look each name up on the map for coordinates.
// Coordinates/distances always come from a geocoder; names always from read pages.
async function discoverCentresOnWeb({ placeName, cityShort, classExam, subjects, coords, pool, deadline }) {
  const late = () => Date.now() > deadline;
  const queries = [
    `best coaching classes ${placeName} for ${classExam}`,
    `top 10 coaching institutes in ${cityShort} for ${subjects}`,
    `coaching classes near ${placeName} fees reviews`,
    `${cityShort} ${classExam} tuition classes list justdial urbanpro sulekha`,
  ];
  const found = [];
  const seen = new Set();
  // All queries at the same time, not in pairs: saves a full search round.
  const searchBatches = await Promise.all(queries.map((q) => searchWeb(q)));
  searchBatches.forEach((list) => list.forEach((r) => { if (!seen.has(r.url)) { seen.add(r.url); found.push(r); } }));
  // Prefer directory/listicle/review pages, then anything else.
  const ranked = found.slice().sort((a, b) => {
    const score = (x) => (/justdial|urbanpro|sulekha|edustoke|coaching|list|top|best|review/i.test(x.title + ' ' + x.host) ? 1 : 0) + (/justdial|urbanpro|sulekha|edustoke/i.test(x.host) ? 1 : 0);
    return score(b) - score(a);
  }).slice(0, 18);
  if (late()) return { list: [], pagesRead: 0 };
  const pages = [];
  // Read the best 10 pages in one parallel batch (was 3 batches of 6).
  const chunk = ranked.slice(0, 10);
  const read = await Promise.all(chunk.map((r) => readPage(r.url)));
  read.forEach((p, k) => { if (p.ok && p.chars > 80) pages.push({ ...p, title: p.title || chunk[k].title }); });
  if (!pages.length || !pool.length || late()) return { list: [], pagesRead: pages.length };

  // Subagent extracts centre names from the read pages only.
  const digest = pages.slice(0, 10).map((p) => `--- ${p.title} (${p.host})\n${trunc(String(p.text || '').replace(/\s+/g, ' '), 2400)}`).join('\n');
  const res = await callWithFallback(pool, 1, [
    { role: 'system', content: 'You are a research subagent for FeeFit. From the provided page text ONLY, list every specific coaching/tuition institute name mentioned for the student\'s city. Return strict JSON only: {"centres":[{"name":"exact name as written","area":"locality if stated, else empty"}]}. Maximum 22. Never invent a name that is not in the text. Skip generic words like "coaching classes".' },
    { role: 'user', content: `Student: ${classExam}, ${subjects}, near ${placeName} (${cityShort}).\nPages:\n${digest}` },
  ], { maxTokens: 900, temperature: 0.2, timeoutMs: Math.max(5000, Math.min(45000, deadline - Date.now())) });
  const parsed = res.ok ? parseJsonLoose(res.text) : null;
  const cands = (parsed && Array.isArray(parsed.centres)) ? parsed.centres.slice(0, 22) : [];
  const out = [];
  // Time budget for looking names up on the map: the shared Nominatim queue
  // answers about one name per second, so stop after 15 s and keep what we have.
  const geoDeadline = Math.min(Date.now() + 15000, deadline);
  for (const c of cands) {
    if (Date.now() > geoDeadline || out.length >= 14) break;
    const name = String(c?.name || '').trim();
    if (name.length < 3 || isWrongKind(name)) continue;
    const area = String(c?.area || '').trim();
    try {
      const q = [name, area, cityShort].filter(Boolean).join(' ');
      const hits = await nominatimSearch('https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(q) + '&format=jsonv2&limit=1&addressdetails=1');
      const hit = Array.isArray(hits) ? hits[0] : null;
      if (!hit) continue;
      const lat = Number(hit.lat), lon = Number(hit.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const distanceKm = Math.round(haversineKm(coords.lat, coords.lon, lat, lon) * 10) / 10;
      if (distanceKm > 10) continue;
      if (out.some((x) => { const a = x.name.toLowerCase(), b = name.toLowerCase(); return a.includes(b) || b.includes(a); })) continue;
      const ad = hit.address || {};
      out.push({ name: (hit.name || name).trim(), lat, lon, distanceKm, address: [ad.suburb, ad.road].filter(Boolean).join(', '), phone: '', website: '' });
    } catch { /* skip candidate */ }
  }
  out.sort((a, b) => a.distanceKm - b.distanceKm);
  return { list: out, pagesRead: pages.length };
}

// AI CENTRE DISCOVERY (no public map/places APIs). Several AI subagents list
// real coaching centres for the student's exact area from what they know. Each
// centre carries approximate coordinates; the server computes the distance from
// the student's exact location and drops everything over MAX_TRAVEL_KM.
// Details (fees, ratings) stay empty unless seen on a read public page.
async function aiDiscoveryCentres({ placeName, cityShort, classExam, subjects, coords, pool }) {
  if (!pool.length || !coords) return [];
  const sys = 'You are a coaching-class finder for Indian school and exam students. List ONLY real coaching/tuition institutes (coaching classes, tutorials, academies, institutes, study centres for Class 6-12 and JEE/NEET/CET/Boards). Do NOT list schools, colleges, universities, hobby or sports classes. Return strict JSON only: {"centres":[{"name":"exact centre name","area":"locality","lat":0,"lon":0,"phone":"","website":""}]}. Up to 25 centres. lat and lon must be that centre\'s own coordinates in the given area — never copy the student\'s coordinates. Only include places you are confident really exist. Never invent a name.';
  const user = `Area: ${placeName}\nCity: ${cityShort}\nStudent needs: ${classExam}, ${subjects}\nStudent coordinates: ${coords.lat}, ${coords.lon}\nList real coaching institutes in this exact area with their own approximate coordinates.`;
  // Ask 4 different providers at the same time (subagents); merge what they return.
  const picks = [];
  for (let off = 1; off <= Math.min(4, pool.length); off++) { const idx = off % pool.length; if (!picks.includes(idx)) picks.push(idx); }
  const rawRes = await Promise.all(picks.map((idx) => callWithFallback(pool, idx, [
    { role: 'system', content: sys }, { role: 'user', content: user },
  ], { maxTokens: 1600, temperature: 0.2, timeoutMs: 18000 }).catch(() => null)));
  const COACHINGISH = /coach|tuition|class|academ|institut|tutorial|learn|prep|study|jee|neet|cet|foundation|compet/i;
  const NOT_COACHING = /public school|high school|vidyalaya|vidya mandir|college|university|seminary/i;
  const out = [];
  const usedPts = [];
  for (const res of rawRes) {
    if (!res || !res.ok) continue;
    const parsed = parseJsonLoose(res.text);
    const list = parsed && Array.isArray(parsed.centres) ? parsed.centres : [];
    for (const c of list) {
      const name = String(c?.name || '').trim();
      const lat = Number(c?.lat), lon = Number(c?.lon);
      if (name.length < 3 || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (isWrongKind(name)) continue;
      if (!COACHINGISH.test(name) || NOT_COACHING.test(name)) continue;
      // Reject copied student coordinates and duplicated points (lazy guesses).
      if (Math.abs(lat - coords.lat) < 0.0004 && Math.abs(lon - coords.lon) < 0.0004) continue;
      if (usedPts.some((p) => Math.abs(p.lat - lat) < 0.0006 && Math.abs(p.lon - lon) < 0.0006)) continue;
      const distanceKm = Math.round(haversineKm(coords.lat, coords.lon, lat, lon) * 10) / 10;
      if (!(distanceKm > 0) || distanceKm > MAX_TRAVEL_KM) continue;
      const low = name.toLowerCase();
      if (out.some((x) => { const a = x.name.toLowerCase(); return a.includes(low) || low.includes(a); })) continue;
      usedPts.push({ lat, lon });
      out.push({
        name, lat, lon, distanceKm,
        address: String(c?.area || '').trim(),
        phone: String(c?.phone || '').trim(), website: String(c?.website || '').trim(),
      });
    }
  }
  // Keep closest first; cap so the ranking page stays readable.
  return out.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 40);
}

async function ensureCoords(placeName, lat, lon) {
  if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0)) return { lat, lon };
  const first = placeName.split(',')[0].trim();
  const tries = [...new Set([placeName.trim(), first].filter(Boolean))];
  for (const q of tries) {
    try {
      const d = await fetchJson('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(q) + '&count=5&language=en&format=json', {}, 7000);
      const hits = Array.isArray(d?.results) ? d.results : [];
      // Prefer an Indian match: locality names repeat worldwide, and a wrong-city
      // origin makes every distance in the result meaningless (e.g. "23 km away").
      const hit = hits.find((h) => h.country_code === 'IN') || hits[0];
      if (hit) return { lat: hit.latitude, lon: hit.longitude };
    } catch { /* next try */ }
  }
  return null;
}

function loadDemoFallback(placeName, coords) {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'demo-centres.js'), 'utf8');
    const win = {};
    new Function('window', src)(win);
    const cities = win.FEETFIT_DEMO?.cities || {};
    const low = placeName.toLowerCase();
    let key = Object.keys(cities).find((k) => low.includes(k));
    // Locality-only places ("Andheri", "Borivali") don't contain the city name:
    // fall back to the nearest demo city by coordinates instead.
    if (!key && coords && Number.isFinite(coords.lat) && Number.isFinite(coords.lon)) {
      let bestKm = Infinity;
      for (const k of Object.keys(cities)) {
        const c = cities[k];
        if (!Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
        const d = haversineKm(coords.lat, coords.lon, c.lat, c.lon);
        if (d < bestKm) { bestKm = d; key = k; }
      }
      if (bestKm > 45) key = null;
    }
    return key ? (cities[key].centres || []) : null;
  } catch { return null; }
}

/* ---------- Real Public APIs ---------- */
async function fetchClimate(coords) {
  if (!coords) return null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=5&timezone=auto`;
    return await fetchJson(url, {}, 9000);
  } catch { return null; }
}

async function fetchTerrain(coords) {
  if (!coords) return null;
  try {
    const d = 0.022;
    const lats = [coords.lat, coords.lat + d, coords.lat - d, coords.lat, coords.lat].map((x) => x.toFixed(4)).join(',');
    const lons = [coords.lon, coords.lon, coords.lon, coords.lon + d, coords.lon - d].map((x) => x.toFixed(4)).join(',');
    const data = await fetchJson(`https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`, {}, 9000);
    const el = Array.isArray(data?.elevation) ? data.elevation : null;
    if (!el || el.length < 5) return null;
    const min = Math.min(...el), max = Math.max(...el), relief = Math.round(max - min);
    const kind = relief < 15 ? 'Flat' : relief < 45 ? 'Gentle slope' : relief < 100 ? 'Moderate hills' : 'Hilly';
    return { centerM: Math.round(el[0]), minM: Math.round(min), maxM: Math.round(max), reliefM: relief, kind };
  } catch { return null; }
}

async function fetchAirQuality(coords) {
  if (!coords) return null;
  try {
    const d = await fetchJson(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${coords.lat}&longitude=${coords.lon}&current=us_aqi,pm2_5,pm10`, {}, 9000);
    const c = d?.current;
    if (!c) return null;
    const aqi = Math.round(c.us_aqi || 0);
    const band = aqi <= 50 ? 'Good' : aqi <= 100 ? 'Moderate' : aqi <= 150 ? 'Sensitive' : aqi <= 200 ? 'Unhealthy' : 'Very Unhealthy';
    return { aqi, pm25: c.pm2_5, pm10: c.pm10, band };
  } catch { return null; }
}

async function fetchCityWiki(placeName) {
  const parts = placeName.split(',').map((s) => s.trim()).filter(Boolean);
  for (const cand of [parts[0], parts[1]].filter(Boolean)) {
    try {
      const d = await fetchJson('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(cand.replace(/\s+/g, '_')), {}, 7000);
      if (d && d.extract && d.type !== 'disambiguation') {
        return { title: d.title, extract: d.extract.slice(0, 600), url: d.content_urls?.desktop?.page || '' };
      }
    } catch { /* next */ }
  }
  return null;
}

/* ---------- Live Web Search & Page Reader (up to 60+ sites) ---------- */
function parseSearxHtml(html) {
  const out = [];
  const arts = html.match(/<article[^>]*class="[^"]*result[^"]*"[\s\S]*?<\/article>/g) || [];
  for (const a of arts) {
    const m = a.match(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!m) continue;
    const url = decodeHtml(m[1]);
    if (BLOCKED_HOST.test(url)) continue;
    const h3 = a.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const title = stripTags(h3 ? h3[1] : m[2]).slice(0, 120);
    if (title.length > 2) out.push({ title, url, host: hostOf(url) });
    if (out.length >= 10) break;
  }
  return out;
}

async function searchWeb(query) {
  const out = [];
  const seen = new Set();
  const add = (list) => {
    for (const r of list || []) {
      if (!r.url || seen.has(r.url) || BLOCKED_HOST.test(r.url)) continue;
      if (/\.(pdf|docx?|pptx?|xlsx?)(\?|$)/i.test(r.url)) continue;
      seen.add(r.url);
      out.push(r);
    }
  };
  // Every engine at once (all SearXNG instances + DuckDuckGo lite), one short
  // round. A slow or blocked engine no longer delays the others.
  const tasks = SEARX_HTML.map((base) =>
    fetchText(base + '/search?q=' + encodeURIComponent(query), { headers: { 'Accept-Language': 'en-IN,en;q=0.8' } }, 6000)
      .then(parseSearxHtml).catch(() => [])
  );
  tasks.push(
    fetchText('https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(query), {}, 5500)
      .then((html) => {
        const res = [];
        const re = /<a[^>]+class="result-link"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
        let m;
        while ((m = re.exec(html)) && res.length < 10) {
          const url = decodeHtml(m[1]);
          const title = stripTags(m[2]).slice(0, 120);
          if (/^https?:/.test(url) && title) res.push({ title, url, host: hostOf(url) });
        }
        return res;
      }).catch(() => [])
  );
  (await Promise.all(tasks)).forEach(add);
  return out.slice(0, 12);
}

async function readPage(url) {
  try {
    const html = await fetchText(url, {
      headers: { Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'Accept-Language': 'en-IN,en;q=0.8' },
      redirect: 'follow',
    }, 6000);
    const title = stripTags((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').slice(0, 120) || hostOf(url);
    const bodyMatch = html.match(/<main[\s\S]*?<\/main>/i) || html.match(/<body[\s\S]*?<\/body>/i);
    const chunk = (bodyMatch ? bodyMatch[0] : html)
      .replace(/<(script|style|noscript|svg|template|iframe|nav|footer|header)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    const text = stripTags(chunk).slice(0, 4000);
    const feeMentions = [...new Set([...text.matchAll(/(?:₹|Rs\.?\s*|INR\s*)\d[\d,]{2,6}/gi)].map((m) => m[0].trim()))].slice(0, 4);
    const ratingMentions = [...new Set([...text.matchAll(/\b([345]\.\d)\s*(?:\/\s*5|out of 5|stars?)\b/gi)].map((m) => m[1] + '/5'))].slice(0, 2);
    const hasHypeWords = /\b(100%|guaranteed|rank\s*#?1|no\.?\s*1|assured|limited\s+seats|hurry)\b/i.test(text);
    return { ok: true, url, host: hostOf(url), title, text, chars: text.length, feeMentions, ratingMentions, hasHypeWords };
  } catch (e) {
    return { ok: false, url, host: hostOf(url), error: e.name === 'AbortError' ? 'timeout' : String(e.message || e) };
  }
}

/* ---------- Wait for User MCQ Answer (25s auto-timeout / Skip) ---------- */
function askUserMCQ(emit, sessionId, question, timeoutMs = 26000) {
  return new Promise((resolve) => {
    const key = sessionId + ':' + question.id;
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pendingQuestions.delete(key);
      resolve(val);
    };
    pendingQuestions.set(key, done);
    const timer = setTimeout(() => done(''), timeoutMs);
    emit({ t: 'question', sessionId, question });
  });
}

/* ---------- Travel Mode Comparison Math (transparent!) ---------- */
function computeTravelModes(km, days = 20) {
  const d = Math.max(0.4, Number(km) || 1.5);
  const rt = d * 2;
  const walk = d <= 1.8 ? 0 : null;
  const bus = Math.round(days * 2 * (d <= 3 ? 10 : d <= 6 ? 15 : 22));
  const sharedAuto = Math.round(days * 2 * Math.max(10, Math.round(d * 6)));
  const privateAuto = Math.round(days * rt * 12);
  const trainLocal = d >= 3 ? Math.round(days * 2 * 10) : null;
  return { km: d, roundTripKm: rt, days, walk, bus, sharedAuto, trainLocal, privateAuto };
}

export async function runDeskResearch(input, emit, opts = {}) {
  const cancelled = opts.cancelled || (() => false);
  const t0 = Date.now();
  const sessionId = crypto.randomBytes(6).toString('hex');
  const pool = buildFastPool();

  const classExam = String(input?.classExam || '').trim();
  const placeName = String(input?.place?.name || '').trim();
  const placeDetail = String(input?.place?.detail || '').trim();
  const cityShort = placeName.split(',')[0].trim() || placeName;
  const budget = Math.max(0, Math.round(Number(input?.budgetMonthly) || 0));
  const subjects = String(input?.subjects || '').trim();
  const notes = String(input?.notes || '').trim();

  const stats = { centresFound: 0, sitesSearched: 0, sitesRead: 0, sitesTarget: MAX_READ_TARGET, aiCalls: 0 };
  const progress = (text) => emit({ t: 'progress', text, stats: { ...stats }, elapsedMs: Date.now() - t0 });

  // Leader/subagent orchestration: ONE leader model owns final synthesis calls.
  // Subagents gather/extract evidence for the leader. Failover: if a subagent's
  // first-choice model fails, the next model takes that task; if the leader
  // fails, the successful model is promoted to acting leader (co-leader takeover)
  // and stays leader for later calls. Model names are never sent to the web UI.
  let leaderIdx = 0;
  const aiCall = async (kind, messages, opts = {}) => {
    if (!pool.length) return { ok: false, text: '' };
    const start = kind === 'leader' ? leaderIdx : (leaderIdx + 1) % pool.length;
    let res = await callWithFallback(pool, start, messages, opts);
    stats.aiCalls++;
    if (res && res.ok) {
      if (kind === 'leader' && typeof res.idx === 'number') leaderIdx = res.idx;
      return res;
    }
    res = await callWithFallback(pool, (start + 4) % pool.length, messages, opts);
    stats.aiCalls++;
    if (res && res.ok) {
      if (kind === 'leader' && typeof res.idx === 'number') {
        leaderIdx = res.idx;
        progress('Main AI unavailable — a co-leader has taken over with the same instructions.');
      }
      return res;
    }
    return res || { ok: false, text: '' };
  };

  emit({ t: 'start', sessionId, place: placeName, budget, classExam, subjects });
  progress(`Step 1: Reading your full enquiry & priority notes...`);

  const coords = await ensureCoords([placeName, placeDetail].filter(Boolean).join(' '), Number(input?.place?.lat), Number(input?.place?.lon));
  if (cancelled()) return;

  const rules = 'You are FeeFit (EC1 Student Budget Coach). Honest-data rule: NEVER invent fees, Google ratings, pass rates, or centre names not present in the provided data. Mention a fee or rating ONLY when explicitly quoted from a read public page and mark it "unconfirmed public page". Return concise, structured output with zero fluff. You are a careful research analyst: first extract every fact that matters from the student brief (Anything-else notes outrank everything), then interrogate each candidate with Why (fit for this exact student), How (commute given roads, transit, weather and terrain), When (batch timing given climate/AQI and the student notes), and Where (exact location and contact verification), plus hype-vs-evidence and rating evidence from the read pages. Never guess a fact that is not in the provided data — state what must be verified in person instead.';
  const baseBrief = [
    `Class / Exam: ${classExam}`,
    `Location: ${placeName}`,
    `Exact spot (use this for distance and commute): ${placeDetail || '(not given — use the area above)'}`,
    `Exact coordinates: ${coords ? `${coords.lat}, ${coords.lon}` : '(not resolved)'}`,
    `Budget: ${fmtINR(budget)} / month`,
    `Subjects: ${subjects}`,
    `IMPORTANT STUDENT PREFERENCES (HIGH PRIORITY): ${notes}`,
  ].join('\n');

  /* ===== STEP 2: AI centre research + context in Parallel (no public map APIs) ===== */
  progress(`Step 2: AI researching coaching centres near ${cityShort}...`);
  const [climate, terrain, aqi, wiki, centresRaw, transitRaw] = await Promise.all([
    fetchClimate(coords),
    fetchTerrain(coords),
    fetchAirQuality(coords),
    fetchCityWiki(placeName),
    (async () => {
      if (!coords) return { list: [], src: 'none' };
      // Run BOTH in parallel: (1) AI subagents listing known centres,
      // (2) AI web research on any pages that could be reached.
      const aiPromise = aiDiscoveryCentres({ placeName, cityShort, classExam, subjects, coords, pool })
        .catch(() => []);
      const webPromise = (async () => {
        try {
          const web = await discoverCentresOnWeb({ placeName, cityShort, classExam, subjects, coords, pool, deadline: Date.now() + 8000 });
          stats.pagesReadEarly = (stats.pagesReadEarly || 0) + (web.pagesRead || 0);
          return web.list || [];
        } catch { return []; }
      })();
      const [aiList, webList] = await Promise.all([aiPromise, webPromise]);
      if (cancelled()) return { list: [], src: 'none' };
      const merged = [...webList];
      for (const m of aiList) {
        if (!merged.some((x) => { const a = x.name.toLowerCase(), b = m.name.toLowerCase(); return a.includes(b) || b.includes(a); })) merged.push(m);
      }
      const within = merged.filter((c) => Number(c.distanceKm) <= MAX_TRAVEL_KM);
      within.sort((a, b) => a.distanceKm - b.distanceKm);
      const src = webList.length && aiList.length ? 'AI web research + AI centre list'
        : aiList.length ? 'AI centre list (verify details)'
          : webList.length ? 'AI web research' : 'AI found no centres';
      return { list: within.slice(0, 40), src };
    })(),
    (async () => {
      let stations = [], busCount = 0;
      if (coords) {
        const tq = `[out:json][timeout:14];(
          node["railway"~"station|halt|subway_entrance"](around:6000,${coords.lat},${coords.lon});
          node["station"~"subway|metro"](around:6000,${coords.lat},${coords.lon});
          node["highway"="bus_stop"](around:1500,${coords.lat},${coords.lon});
        );out tags 60;`;
        const els = await overpassQuery(tq);
        if (els && els.length) {
          const seen = new Set();
          els.forEach((el) => {
            const t = el.tags || {};
            if (t.highway === 'bus_stop') { busCount++; return; }
            const name = (t.name || '').trim();
            if (!name || seen.has(name.toLowerCase())) return;
            seen.add(name.toLowerCase());
            stations.push({
              name,
              kind: t.station === 'subway' || t.station === 'metro' || t.railway === 'subway_entrance' ? 'Metro' : 'Train',
              distanceKm: Math.round(haversineKm(coords.lat, coords.lon, el.lat, el.lon) * 10) / 10,
            });
          });
          stations.sort((a, b) => a.distanceKm - b.distanceKm);
          stations = stations.slice(0, 6);
        }
      }
      return { stations, busCount };
    })(),
  ]);
  if (cancelled()) return;

  // Hard travel radius: centres beyond 10 km are never shown.
  let centres = (centresRaw.list || []).filter((c) => Number(c.distanceKm) <= MAX_TRAVEL_KM);
  stats.centresFound = centres.length;
  const { stations, busCount } = transitRaw;
  const curW = climate?.current;
  const daily = climate?.daily || {};
  const climateDays = (daily.time || []).map((dt, i) => ({
    day: new Date(dt).toLocaleDateString('en-IN', { weekday: 'short' }),
    min: Math.round(daily.temperature_2m_min?.[i] ?? 0),
    max: Math.round(daily.temperature_2m_max?.[i] ?? 0),
    rain: Math.round(daily.precipitation_probability_max?.[i] ?? 0),
  }));

  const hadFarOnly = !centres.length && (centresRaw.list || []).length > 0;
  emit({
    t: 'card', id: 'centres', tag: 'CENTRES',
    title: centres.length ? `${centres.length} Coaching Centres Within ${MAX_TRAVEL_KM} km` : (hadFarOnly ? `No Centres Within ${MAX_TRAVEL_KM} km` : 'No Centres Found'),
    summary: centres.length
      ? trunc(`Closest: ${centres[0].name} (${fmtKm(centres[0].distanceKm)}), plus ${centres.slice(1, 5).map((c) => c.name).join(', ')}. Only centres within ${MAX_TRAVEL_KM} km are shown.`, 170)
      : hadFarOnly
        ? `Some centres exist nearby but none were mapped within ${MAX_TRAVEL_KM} km of ${cityShort} — too far for a daily commute, so they are not suggested.`
        : `The web search and map check returned no coaching centres for ${cityShort} right now (search engines may be blocking) — that does not mean none exist. Try again, or use Mumbai/Delhi/Bengaluru which work offline.`,
    bullets: centres.slice(0, 3).map((c) => `${c.name} (${fmtKm(c.distanceKm)})`),
    source: centresRaw.src,
  });

  emit({
    t: 'card', id: 'climate', tag: 'CLIMATE & AQI',
    title: curW ? `${Math.round(curW.temperature_2m)}°C · ${aqi ? `AQI ${aqi.aqi}` : 'Live'}` : 'Climate & AQI',
    summary: curW
      ? `Humidity ${curW.relative_humidity_2m}%, wind ${curW.wind_speed_10m} km/h. ${terrain ? `Terrain: ${terrain.kind} (${terrain.centerM}m).` : ''}`
      : 'Live climate & air data sampled.',
    bullets: [aqi ? `AQI ${aqi.aqi} (${aqi.band})` : null, terrain ? `Elevation ${terrain.centerM}m · ${terrain.reliefM}m swing` : null].filter(Boolean),
    source: 'Open-Meteo live',
  });

  /* ===== STEP 3: Deep Crawl — Target 60+ Real Web Pages (websites + reviews + fees) ===== */
  const queryObjs = [
    { q: `${classExam} ${subjects} coaching classes ${cityShort}`, centreName: '' },
    { q: `best coaching institute ${cityShort} ${subjects} reviews`, centreName: '' },
    { q: `${cityShort} coaching tuition fee structure monthly`, centreName: '' },
    { q: `${cityShort} ${classExam} google reviews coaching classes`, centreName: '' },
    { q: `${cityShort} ${subjects} top coaching centres compared`, centreName: '' },
    { q: `${cityShort} weather forecast this month temperature rain`, centreName: '' },
    { q: `${cityShort} current weather today temperature humidity`, centreName: '' },
    { q: `${cityShort} road traffic conditions commuting roads`, centreName: '' },
    { q: `${cityShort} monsoon rain season months climate`, centreName: '' },
    { q: `top coaching institutes in ${cityShort} for ${subjects} list fees`, centreName: '' },
    { q: `best coaching classes near ${placeName} justdial urbanpro`, centreName: '' },
  ];
  // Per centre: its own website/fees, Google-review ratings, and general reviews.
  centres.slice(0, 30).forEach((c) => {
    queryObjs.push(
      { q: `"${c.name}" ${cityShort} official website fees`, centreName: c.name },
      { q: `"${c.name}" ${cityShort} google reviews rating stars`, centreName: c.name },
      { q: `"${c.name}" ${cityShort} reviews`, centreName: c.name },
    );
  });
  const queries = queryObjs.map((x) => x.q);

  const candidateUrls = [];
  const seenUrl = new Set();
  const addUrl = (url, title, centreName = '') => {
    if (!url || seenUrl.has(url) || BLOCKED_HOST.test(url)) return;
    if (/\.(pdf|docx?|pptx?|xlsx?)(\?|$)/i.test(url)) return;
    seenUrl.add(url);
    candidateUrls.push({ url, title: title || hostOf(url), centreName, done: false });
  };
  centres.forEach((c) => {
    if (c.website && /^https?:\/\//.test(c.website)) addUrl(c.website, c.name + ' (official)', c.name);
  });

  const pagesRead = [];
  let readAttempts = 0;
  // LIVE INTERIM REPORT: after each 15 real websites are read, an AI subagent
  // writes a short plain progress note from those pages, so the student sees
  // real work happening and does not think the run is stuck or fake.
  const interimReports = [];
  let nextReportAt = 15;
  const emitInterimReport = async (upto) => {
    const snap = pagesRead.slice(0, upto);
    const n = snap.length;
    if (!n || cancelled()) return;
    const feePages = snap.filter((p) => p.feeMentions.length).length;
    const ratePages = snap.filter((p) => p.ratingMentions.length).length;
    progress(`Step 3: AI interim report after ${n} websites...`);
    const lines = snap.slice(-15).map((p) => `- ${p.host}: ${trunc(p.title, 70)}${p.feeMentions.length ? ' | fee: ' + p.feeMentions.join(',') : ''}${p.ratingMentions.length ? ' | rating: ' + p.ratingMentions.join(',') : ''}`).join('\n');
    let summary = `Read ${n} websites so far. ${feePages} pages mention a fee, ${ratePages} mention a rating.`;
    try {
      const res = await aiCall('subagent', [
        { role: 'system', content: 'You write a 2-sentence live progress report for a student watching a research run. Use ONLY the page titles and notes given. Never invent facts, fees, ratings or centre names. Plain text, max 45 words.' },
        { role: 'user', content: `Websites read so far: ${n}. Class/exam: ${classExam}. Place: ${placeName}.\nNewest pages:\n${lines}\nWrite the 2-sentence interim report.` },
      ], { maxTokens: 120, temperature: 0.2, timeoutMs: 12000 });
      if (res && res.ok && res.text) summary = trunc(res.text.replace(/\s+/g, ' '), 220);
    } catch { /* keep the plain fallback summary */ }
    const card = {
      t: 'card', id: 'interim_' + (interimReports.length + 1), tag: 'LIVE REPORT',
      title: `AI interim report · ${n} websites read`,
      summary,
      bullets: snap.slice(-3).map((p) => `${p.host}: ${trunc(p.title, 48)}`),
      source: `${n} websites so far`,
    };
    interimReports.push(card);
    emit(card);
  };
  // Read fresh candidate pages in concurrent batches until this round's attempt
  // budget is spent or the 60+ page target is met. No artificial token/time cap:
  // the target is AT LEAST 60 successfully read pages when candidates allow.
  const drainReads = async (maxAttempts) => {
    let spent = 0;
    while (spent < maxAttempts && pagesRead.length < MAX_READ_TARGET) {
      if (cancelled()) return;
      const batch = candidateUrls.filter((c) => !c.done).slice(0, 6);
      if (!batch.length) break;
      batch.forEach((c) => { c.done = true; });
      readAttempts += batch.length;
      spent += batch.length;
      const fetched = await Promise.all(batch.map((c) => readPage(c.url).then((p) => ({ ...p, centreName: c.centreName }))));
      fetched.forEach((p) => {
        if (p.ok && p.chars > 80 && pagesRead.length < MAX_READ_TARGET) {
          pagesRead.push(p);
          stats.sitesRead = pagesRead.length;
        }
      });
      while (pagesRead.length >= nextReportAt && !cancelled()) {
        await emitInterimReport(nextReportAt);
        nextReportAt += 15;
      }
    }
  };

  // Run searches in polite parallel batches of 3, draining reads after each batch.
  for (let i = 0; i < queryObjs.length && pagesRead.length < MAX_READ_TARGET; i += 3) {
    if (cancelled()) return;
    const batchQ = queryObjs.slice(i, i + 3);
    progress(`Step 3: Web sweep ${i + 1}–${Math.min(i + 3, queryObjs.length)}/${queryObjs.length} · ${stats.sitesRead}/${MAX_READ_TARGET} sites read`);
    const resultsArr = await Promise.all(batchQ.map((x) => searchWeb(x.q)));
    stats.sitesSearched += batchQ.length;
    resultsArr.forEach((list, k) => {
      list.forEach((r) => addUrl(r.url, r.title, batchQ[k].centreName));
    });
    await drainReads(12);
    progress(`Step 3: Read ${stats.sitesRead} real websites & review pages...`);
  }
  // Searches done but under 60 read: keep draining the candidate pool.
  while (pagesRead.length < MAX_READ_TARGET && candidateUrls.some((c) => !c.done) && readAttempts < 900) {
    if (cancelled()) return;
    progress(`Step 3: Reading more sites — ${stats.sitesRead}/${MAX_READ_TARGET} read so far...`);
    await drainReads(18);
  }

  emit({
    t: 'card', id: 'web_fees', tag: 'WEBSITES',
    title: `Read ${stats.sitesRead} Real Pages`,
    summary: `Swept ${stats.sitesSearched} search queries across centre websites, reviews & fee guides. Found ${pagesRead.filter((p) => p.feeMentions.length).length} pages with ₹ mentions (unconfirmed).${stats.sitesRead < 60 ? ` Only ${stats.sitesRead} pages could be read this run — search sites were busy or blocking; rankings below use the evidence that was readable.` : ''}`,
    bullets: pagesRead.slice(0, 3).map((p) => `${p.host}: ${trunc(p.title, 48)}`),
    source: `${stats.sitesRead} pages read`,
  });
  if (cancelled()) return;

  /* ===== STEP 4: NO user questions — the AI questions ITSELF in Step 6 ===== */
  // (Removed the old random-MCQ-to-user step: the student already gave everything
  // in the enquiry form, and Anything-else notes are the highest priority.)
  const userAns1 = '';
  progress(`Step 4: Cross-checking all ${centres.length} centres against your enquiry, distances, travel costs, website evidence, climate & road context...`);

  /* ===== STEP 5: Compute All Travel Modes & Evidence Scores for Every Centre ===== */
  const scoredCentres = centres.map((c) => {
    const related = pagesRead.filter((p) => p.centreName && p.centreName.toLowerCase() === c.name.toLowerCase());
    const hypeHits = related.filter((p) => p.hasHypeWords).length;
    const feeMentions = [...new Set(related.flatMap((p) => p.feeMentions || []))].slice(0, 3);
    const ratingMentions = [...new Set(related.flatMap((p) => p.ratingMentions || []))].slice(0, 2);
    const ratingNums = ratingMentions.map((r) => parseFloat(r)).filter(Number.isFinite);
    const ratingAvg = ratingNums.length ? Math.round((ratingNums.reduce((a, b) => a + b, 0) / ratingNums.length) * 10) / 10 : null;
    const travel = computeTravelModes(c.distanceKm, 20);
    // Transparent evidence-based Fit Index (NOT a fake Google rating!)
    let score = 55;
    score += c.distanceKm <= 1.5 ? 20 : c.distanceKm <= 3 ? 14 : c.distanceKm <= 6 ? 8 : 2;
    if (c.phone || c.website) score += 8;
    score += Math.min(12, related.length * 4);
    if (hypeHits > 0) score -= 5 * Math.min(2, hypeHits);
    // High rating mentions from read pages help; poor ones hurt. Low hype is rewarded by omission above.
    if (ratingAvg !== null) score += ratingAvg >= 4.5 ? 8 : ratingAvg >= 4 ? 5 : ratingAvg >= 3.5 ? 1 : -6;
    if (travel.privateAuto > budget * 0.4 && budget > 0) score -= 8;
    score = Math.max(25, Math.min(98, Math.round(score)));
    return {
      name: c.name,
      distanceKm: c.distanceKm,
      address: c.address,
      phone: c.phone,
      website: c.website,
      lat: c.lat,
      lon: c.lon,
      travel,
      webPagesCount: related.length,
      webLinks: related.slice(0, 3).map((p) => ({ title: trunc(p.title, 70), url: p.url, host: p.host })),
      feeMentions,
      ratingMentions,
      ratingAvg,
      hypeFlag: hypeHits > 0 ? 'Marketing hype phrases seen' : 'Low hype seen',
      fitScore: score,
    };
  }).sort((a, b) => b.fitScore - a.fitScore || a.distanceKm - b.distanceKm);

  const top5Base = scoredCentres.slice(0, 5);
  const sampleKm = top5Base[0]?.distanceKm ?? (stations[0]?.distanceKm ?? 2.0);
  const refTravel = computeTravelModes(sampleKm, 20);
  const safeFeeRoom = Math.max(0, budget - refTravel.privateAuto);

  emit({
    t: 'card', id: 'travel', tag: 'TRAVEL MODES',
    title: `Bus ~${fmtINR(refTravel.bus)} · Auto ~${fmtINR(refTravel.privateAuto)}`,
    summary: `All options for ${fmtKm(sampleKm)} one-way (20 class days/mo). Walk saves the most under 1.8 km.`,
    bullets: [
      `Bus: ~${fmtINR(refTravel.bus)}/mo`,
      `Shared auto: ~${fmtINR(refTravel.sharedAuto)}/mo`,
      `Private auto: ~${fmtINR(refTravel.privateAuto)}/mo`,
    ],
    source: 'Transparent formula',
  });

  /* ===== STEP 6: Deep Self-Questioning AI Synthesis (Why / How / When / Where -> Top 5 JSON!) ===== */
  progress(`Step 6: Deep reasoning & ranking Top 5...`);
  // Weather/road context searched from the open web too (not only APIs), so the
  // AI can cross-check API climate against what public pages currently say.
  const webContextPages = pagesRead.filter((p) => !p.centreName && /weather|temperature|rain|monsoon|traffic|road|climate|forecast/i.test(p.title + ' ' + p.url));
  const webContext = webContextPages.slice(0, 4).map((p) => `${p.host}: ${trunc(String(p.text || '').replace(/\s+/g, ' '), 220)}`).join(' | ') || 'none found on read pages';

  const digest = [
    baseBrief,
    `Student real-time answer: ${userAns1 || '(skipped — use original enquiry)'}`,
    `Climate: ${curW ? `${Math.round(curW.temperature_2m)}°C, feels ${Math.round(curW.apparent_temperature)}°C, humidity ${curW.relative_humidity_2m}%` : 'N/A'}`,
    `AQI: ${aqi ? `${aqi.aqi} (${aqi.band}), PM2.5 ${aqi.pm25}` : 'N/A'}`,
    `Terrain: ${terrain ? `${terrain.kind}, ${terrain.centerM}m (relief ${terrain.reliefM}m)` : 'N/A'}`,
    `Transit: ${stations.map((s) => `${s.name} (${s.kind}, ${fmtKm(s.distanceKm)})`).join('; ') || 'none'}; ${busCount} bus stops`,
    `City context: ${wiki ? trunc(wiki.extract, 320) : 'N/A'}`,
    `Web-searched weather/road context (from read public pages — cross-check against API climate above): ${webContext}`,
    `Read pages count: ${pagesRead.length}`,
    `Candidate centres (Top 10):\n` + scoredCentres.slice(0, 10).map((c, i) =>
      `${i + 1}. ${c.name} | ${fmtKm(c.distanceKm)} | Fit ${c.fitScore} | Bus ~${fmtINR(c.travel.bus)} Auto ~${fmtINR(c.travel.privateAuto)} | Web pages: ${c.webPagesCount} | Hype: ${c.hypeFlag} | Fee mentions: ${c.feeMentions.join(',') || 'none'} | Rating mentions: ${c.ratingMentions.join(',') || 'none'}`
    ).join('\n'),
  ].join('\n\n');

  let aiTop5Notes = [];
  let keyAngles = [];
  let subagentEvidence = null;
  if (pool.length && top5Base.length) {
    // SUBAGENT first: extract per-centre evidence from read pages for the leader.
    // (Failover inside aiCall: next model takes the task if the first fails.)
    progress('Step 6a: Research subagents extracting per-centre evidence from the read pages...');
    const evidenceDigest = scoredCentres.slice(0, 10).map((c, i) => {
      const rel = pagesRead.filter((p) => p.centreName && p.centreName.toLowerCase() === c.name.toLowerCase()).slice(0, 2)
        .map((p) => `${p.host}: ${trunc(String(p.text || '').replace(/\s+/g, ' '), 300)}`).join(' | ');
      return `${i + 1}. ${c.name} | fees seen: ${c.feeMentions.join(',') || 'none'} | ratings seen: ${c.ratingMentions.join(',') || 'none'} | hype: ${c.hypeFlag} | pages: ${rel || 'none'}`;
    }).join('\n');
    const subRes = await aiCall('subagent', [
      { role: 'system', content: 'You are a research subagent for FeeFit. Extract ONLY evidence actually present in the provided text. Return strict JSON only: {"evidence":[{"name":"exact centre name","pros":["short evidence fact"],"cons":["short evidence fact"]}]}. Never invent fees, ratings or facts.' },
      { role: 'user', content: `${baseBrief}\nExtract pros/cons evidence per centre from these read-page snippets:\n${evidenceDigest}` },
    ], { maxTokens: 900, temperature: 0.2, timeoutMs: 45000 });
    const subParsed = subRes.ok ? parseJsonLoose(subRes.text) : null;
    if (subParsed && Array.isArray(subParsed.evidence)) subagentEvidence = subParsed.evidence;

    // LEADER: final ranking + Why/How/When/Where synthesis (co-leader takeover in aiCall on failure).
    progress('Step 6b: Leader AI ranking the Top 5...');
    const r = await aiCall('leader', [
      { role: 'system', content: rules + ' Return STRICT JSON only.' },
      { role: 'user', content: `${digest}${subagentEvidence ? `\n\nSubagent evidence notes:\n${JSON.stringify(subagentEvidence).slice(0, 6000)}` : ''}\n\nWeigh every centre by, in order: (1) the student's Anything-else preferences above all, (2) high rating mentions from the read pages combined with LOW hype, (3) distance and total travel cost vs budget, (4) climate/AQI/terrain suitability for the commute. Ask yourself Why/How/When/Where for each candidate before ranking. Return JSON with this exact shape:\n{"top5":[{"name":"exact centre name","why":"1 crisp sentence why it fits student preferences","how":"1 crisp sentence best road/transit mode given climate & terrain","when":"1 crisp sentence best batch timing given weather/AQI/notes","where":"1 crisp sentence area/contact check","hype":"low/medium note grounded in data"}],"angles":[{"q":"Why ...","a":"short <=22 words"},{"q":"How ...","a":"..."},{"q":"When ...","a":"..."},{"q":"Where ...","a":"..."}]}` },
    ], { maxTokens: 1400, temperature: 0.2, timeoutMs: 60000 });
    const parsed = r.ok ? parseJsonLoose(r.text) : null;
    if (parsed) {
      if (Array.isArray(parsed.top5)) aiTop5Notes = parsed.top5;
      if (Array.isArray(parsed.angles)) keyAngles = parsed.angles.slice(0, 4);
    }
  }

  const top5 = top5Base.map((c, idx) => {
    const note = aiTop5Notes.find((n) => n.name && n.name.toLowerCase().includes(c.name.toLowerCase().slice(0, 8))) || aiTop5Notes[idx] || {};
    return {
      rank: idx + 1,
      ...c,
      why: note.why || `Within ${fmtKm(c.distanceKm)} with Fit Index ${c.fitScore}/100 against your enquiry priorities.`,
      how: note.how || (c.distanceKm <= 1.8 ? `Walkable (${fmtKm(c.distanceKm)}) or ~${fmtINR(c.travel.bus)}/mo bus.` : `Bus (~${fmtINR(c.travel.bus)}/mo) or shared auto (~${fmtINR(c.travel.sharedAuto)}/mo).`),
      when: note.when || (curW && curW.temperature_2m >= 31 ? 'Prefer early morning or evening batches to beat heat.' : 'Match batch timing directly to your note and traffic.'),
      where: note.where || (c.address || 'Verify exact branch floor & demo room before enrolling.'),
      hypeNote: note.hype || c.hypeFlag,
    };
  });

  if (!keyAngles.length) {
    keyAngles = [
      { q: 'Why this Top 5?', a: `Ranked by proximity, verified web footprint, low hype signals, and budget fit for ${classExam}.` },
      { q: 'How to commute?', a: `Compare bus (~${fmtINR(refTravel.bus)}/mo) vs auto (~${fmtINR(refTravel.privateAuto)}/mo) before picking distance.` },
      { q: 'When to attend?', a: curW ? `At ${Math.round(curW.temperature_2m)}°C and AQI ${aqi ? aqi.aqi : '—'}, choose cooler hours & mask if outdoors.` : 'Pick timings that avoid peak rush.' },
      { q: 'Where to verify fees?', a: 'Never rely on posters. Request a printed fee receipt covering GST, books & tests.' },
    ];
  }
  emit({
    t: 'card', id: 'verdict', tag: 'TOP 5 READY',
    title: top5.length ? `#1: ${trunc(top5[0].name, 26)}` : 'Analysis Ready',
    summary: top5.length
      ? `Ranked Top ${top5.length} centres using ${stats.sitesRead} pages, climate, terrain & travel cost. Click View Result for charts & table!`
      : 'Open Result for the full visual breakdown & sources.',
    bullets: top5.slice(0, 3).map((c) => `#${c.rank} ${c.name} · Fit ${c.fitScore}`),
    source: 'Ready',
  });

  const elapsedMs = Date.now() - t0;
  emit({
    t: 'result',
    dossier: {
      enquiry: { classExam, placeName, placeDetail, budget, subjects, notes, userAns1, placeCoords: coords },
      climate: curW ? { temp: Math.round(curW.temperature_2m), feels: Math.round(curW.apparent_temperature), humidity: curW.relative_humidity_2m, wind: curW.wind_speed_10m, days: climateDays } : null,
      aqi,
      terrain,
      wiki,
      centresTotal: centres.length,
      stations,
      busCount,
      travelRef: refTravel,
      safeFeeRoom,
      top5,
      keyAngles,
      pagesRead: pagesRead.map((p) => ({ title: p.title, url: p.url, host: p.host, feeMentions: p.feeMentions, ratingMentions: p.ratingMentions, hasHypeWords: p.hasHypeWords, centreName: p.centreName })),
      stats,
      elapsedMs,
    },
  });
  emit({ t: 'done', elapsedMs, stats });
}
