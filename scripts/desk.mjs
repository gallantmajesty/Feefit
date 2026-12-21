// FeeFit Deep Research Desk Engine (POST /api/desk + POST /api/desk/answer)
// Gut-driven honest-data research pipeline (no invented fees/ratings):
//   1. Intuitively understands the full student enquiry & priority notes
//   2. Discovers coaching centres across live maps, web directories, and AI subagents
//   3. Reads real public websites, reviews & fee sheets without missing local classes
//   4. Weighs weather, air quality, terrain, transit & travel cost across all modes
//   5. Lets the Lead AI choose & rank Top 5 from all candidates by its own gut + evidence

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
const MAX_READ_TARGET = 90;
const MAX_TRAVEL_KM = 10;
const CLEAN_USER_TEXT = (s) => String(s || '')
  .replace(/\bAPIs?\b/gi, 'live data')
  .replace(/\b\d+\s*\/\s*300\b/g, '')
  .replace(/\s+/g, ' ')
  .trim();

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

// Live neighbourhood map sweep via OpenStreetMap Overpass (up to 10 km).
async function overpassCentres(coords) {
  if (!coords) return [];
  const q = `[out:json][timeout:14];(
    nwr["amenity"~"coaching|tutoring|training|prep_school|language_school"](around:10000,${coords.lat},${coords.lon});
    nwr["name"~"coach|tuition|class|academ|institut|tutorial|vidyapeeth|allen|aakash|fiitjee|resonance|narayana|chaitanya|pace|mahesh|bakliwal|lakshya|pathshala|gurukul|study|kalrashukla|sinhal|nayak|chate|vidyamandir|motion|bansal|matrix|sankalp|edunova|made easy|drishti|vajiram|time|ims|career launcher"](around:10000,${coords.lat},${coords.lon});
  );out center tags 120;`;
  const els = await overpassQuery(q);
  if (!els || !els.length) return [];
  const seen = new Set();
  const out = [];
  for (const el of els) {
    const t = el.tags || {};
    const name = String(t.name || '').trim();
    const lat = Number(el.lat ?? el.center?.lat);
    const lon = Number(el.lon ?? el.center?.lon);
    if (name.length < 3 || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (isWrongKind(name)) continue;
    if (/school|college|university|hostel|temple|church|mosque|bank|atm|hotel|restaurant|pharmacy|clinic|park|garden|mall|shop|store|salon|bakery/i.test(name) &&
        !/coach|tuition|class|tutorial|academy|institute|prep|study|vidyapeeth|allen|aakash|fiitjee|resonance/i.test(name)) continue;
    const k = name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    const distanceKm = Math.round(haversineKm(coords.lat, coords.lon, lat, lon) * 10) / 10;
    if (distanceKm > MAX_TRAVEL_KM) continue;
    const address = [t['addr:street'], t['addr:suburb'] || t['addr:neighbourhood'], t['addr:city']].filter(Boolean).join(', ');
    out.push({
      name,
      lat,
      lon,
      distanceKm,
      address,
      phone: String(t.phone || t['contact:phone'] || '').trim(),
      website: String(t.website || t['contact:website'] || '').trim(),
    });
  }
  return out.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 60);
}

// Normalise a coaching centre name for deduplication across sources.
function normCentreKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(coaching|classes|class|tuition|tuitions|tutorials|tutorial|academy|institute|institutes|centre|center|study|pvt|ltd|llp)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sameCentreName(a, b) {
  const al = String(a || '').toLowerCase().trim();
  const bl = String(b || '').toLowerCase().trim();
  if (!al || !bl) return false;
  if (al === bl || al.includes(bl) || bl.includes(al)) return true;
  const ak = normCentreKey(al), bk = normCentreKey(bl);
  return !!(ak && bk && ak.length >= 4 && bk.length >= 4 && (ak === bk || ak.includes(bk) || bk.includes(ak)));
}

function mergeCentres(lists) {
  const merged = [];
  for (const list of lists) {
    for (const c of list || []) {
      const name = String(c?.name || '').trim();
      const lat = Number(c?.lat), lon = Number(c?.lon), distanceKm = Number(c?.distanceKm);
      if (name.length < 3 || !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(distanceKm)) continue;
      if (distanceKm > MAX_TRAVEL_KM || isWrongKind(name)) continue;
      const existing = merged.find((x) => sameCentreName(x.name, name) && Math.abs(x.distanceKm - distanceKm) <= 2.5);
      if (existing) {
        if (!existing.phone && c.phone) existing.phone = c.phone;
        if (!existing.website && c.website) existing.website = c.website;
        if (!existing.address && c.address) existing.address = c.address;
        if (name.length > existing.name.length && name.length <= 52) existing.name = name;
        continue;
      }
      merged.push({
        name,
        lat,
        lon,
        distanceKm,
        address: String(c.address || '').trim(),
        phone: String(c.phone || '').trim(),
        website: String(c.website || '').trim(),
      });
    }
  }
  return merged.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 60);
}

// Extract and geocode coaching centres from any batch of read web pages.
async function geocodeNamedCentres(cands, { cityShort, coords, existingNames = [], deadline, limit = 16 }) {
  const out = [];
  for (const c of cands) {
    if (Date.now() > deadline || out.length >= limit) break;
    const name = String(c?.name || '').trim();
    if (name.length < 3 || isWrongKind(name)) continue;
    if (existingNames.some((n) => sameCentreName(n, name)) || out.some((x) => sameCentreName(x.name, name))) continue;
    const area = String(c?.area || '').trim();
    try {
      const q = [name, area, cityShort].filter(Boolean).join(' ');
      const hits = await nominatimSearch('https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(q) + '&format=jsonv2&limit=1&addressdetails=1');
      const hit = Array.isArray(hits) ? hits[0] : null;
      if (!hit) continue;
      const lat = Number(hit.lat), lon = Number(hit.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const distanceKm = Math.round(haversineKm(coords.lat, coords.lon, lat, lon) * 10) / 10;
      if (distanceKm > MAX_TRAVEL_KM) continue;
      const ad = hit.address || {};
      out.push({ name: (hit.name || name).trim(), lat, lon, distanceKm, address: [ad.suburb, ad.road].filter(Boolean).join(', '), phone: '', website: '' });
    } catch { /* skip candidate */ }
  }
  return out;
}

// AI BROWSING FIRST: discover coaching centres the way a student would — search
// the open web, read listicle/directory/review pages, let the research subagent
// extract centre names, then look each name up on the map for coordinates.
async function discoverCentresOnWeb({ placeName, cityShort, classExam, subjects, extraQueries = [], coords, pool, deadline }) {
  const late = () => Date.now() > deadline;
  const queries = [
    ...extraQueries.slice(0, 3),
    `best coaching classes ${placeName} for ${classExam}`,
    `top coaching institutes in ${cityShort} for ${subjects}`,
    `coaching classes near ${placeName} fees reviews`,
    `${cityShort} ${classExam} tuition classes justdial urbanpro sulekha`,
    `local tuition study circle ${placeName} ${subjects}`,
  ].filter((v, i, arr) => v && arr.indexOf(v) === i).slice(0, 6);
  const found = [];
  const seen = new Set();
  const searchBatches = await Promise.all(queries.map((q) => searchWeb(q)));
  searchBatches.forEach((list) => list.forEach((r) => { if (!seen.has(r.url)) { seen.add(r.url); found.push(r); } }));
  const ranked = found.slice().sort((a, b) => {
    const score = (x) => (/justdial|urbanpro|sulekha|edustoke|shiksha|careers360|collegedunia|coaching|tuition|list|top|best|review/i.test(x.title + ' ' + x.host) ? 1 : 0) + (/justdial|urbanpro|sulekha|edustoke|shiksha/i.test(x.host) ? 1 : 0);
    return score(b) - score(a);
  }).slice(0, 20);
  if (late()) return { list: [], pagesRead: 0, pages: [] };
  const pages = [];
  const chunk = ranked.slice(0, 12);
  const read = await Promise.all(chunk.map((r) => readPage(r.url)));
  read.forEach((p, k) => { if (p.ok && p.chars > 80) pages.push({ ...p, title: p.title || chunk[k].title, centreName: '' }); });
  if (!pages.length || !pool.length || late()) return { list: [], pagesRead: pages.length, pages };

  const digest = pages.slice(0, 12).map((p) => `--- ${p.title} (${p.host})\n${trunc(String(p.text || '').replace(/\s+/g, ' '), 2400)}`).join('\n');
  const res = await callWithFallback(pool, 1, [
    { role: 'system', content: 'You are a research subagent for FeeFit. From the provided page text ONLY, list EVERY specific coaching/tuition institute or teacher batch mentioned for the student\'s city (both big brands and small local classes). Return strict JSON only: {"centres":[{"name":"exact name as written","area":"locality if stated, else empty"}]}. Maximum 30. Never invent a name that is not in the text. Skip generic words like "coaching classes".' },
    { role: 'user', content: `Student: ${classExam}, ${subjects}, near ${placeName} (${cityShort}).\nPages:\n${digest}` },
  ], { maxTokens: 1100, temperature: 0.2, timeoutMs: Math.max(5000, Math.min(35000, deadline - Date.now())) });
  const parsed = res.ok ? parseJsonLoose(res.text) : null;
  const cands = (parsed && Array.isArray(parsed.centres)) ? parsed.centres.slice(0, 30) : [];
  const geoDeadline = Math.min(Date.now() + 18000, deadline);
  const out = await geocodeNamedCentres(cands, { cityShort, coords, deadline: geoDeadline, limit: 18 });
  out.sort((a, b) => a.distanceKm - b.distanceKm);
  return { list: out, pagesRead: pages.length, pages };
}

// AI CENTRE DISCOVERY: runs dual-angle AI subagents in parallel so both known
// coaching brands AND smaller local neighbourhood tuition batches are covered.
async function aiDiscoveryCentres({ placeName, cityShort, classExam, subjects, notes, coords, pool, timeoutMs = 20000 }) {
  if (!pool.length || !coords) return [];
  const baseRules = 'Return strict JSON only: {"centres":[{"name":"exact centre name","area":"locality","lat":0,"lon":0,"phone":"","website":""}]}. Up to 25 centres. lat and lon must be that centre\'s own approximate coordinates in the given area — never copy the student\'s coordinates. Only include real coaching/tuition centres you are confident exist. Do NOT list regular schools, colleges, universities, hobby or sports classes.';
  const tasks = [
    {
      sys: `You find established coaching institutes and test-prep branches in Indian cities that ACTUALLY teach ${classExam || 'the requested exam'} (${subjects || 'the requested subjects'}). Do NOT list CAT/MBA/CLAT/UPSC/Banking/GATE-only centres (like T.I.M.E., Career Launcher, IMS, Vajiram, Drishti, Made Easy) unless the student specifically asked for those exams. ` + baseRules,
      user: `Area: ${placeName}\nCity: ${cityShort}\nStudent needs: ${classExam}, ${subjects}\nNotes: ${notes || 'none'}\nStudent coordinates: ${coords.lat}, ${coords.lon}\nList established coaching institutes in and around ${placeName} (within 10 km) that teach ${classExam || 'these subjects'}.`,
    },
    {
      sys: `You find smaller, local neighbourhood tuition classes, study circles, subject-specific teachers, and home-area coaching centres in Indian localities that teach ${classExam || 'school/exam subjects'} (${subjects || 'core subjects'}) and that big directories often miss. ` + baseRules,
      user: `Area: ${placeName}\nCity: ${cityShort}\nStudent needs: ${classExam}, ${subjects}\nNotes: ${notes || 'none'}\nStudent coordinates: ${coords.lat}, ${coords.lon}\nList smaller local tuition classes and subject coaching centres near ${placeName} (within 10 km) for ${classExam}.`,
    },
  ];
  const calls = [];
  for (let i = 0; i < Math.min(4, Math.max(2, pool.length)); i++) {
    const t = tasks[i % tasks.length];
    const startIdx = (i + 1) % pool.length;
    calls.push(callWithFallback(pool, startIdx, [
      { role: 'system', content: t.sys }, { role: 'user', content: t.user },
    ], { maxTokens: 1600, temperature: 0.25, timeoutMs }).catch(() => null));
  }
  const rawRes = await Promise.all(calls);
  const KNOWN_BRAND_OR_COACH = /coach|tuition|class|academ|institut|tutorial|learn|prep|study|jee|neet|cet|foundation|compet|allen|aakash|fiitjee|resonance|narayana|chaitanya|pace|vidyamandir|vmc|vidyapeeth|physics ?wallah|bakliwal|motion|bansal|rao|lakshya|matrix|mahesh|kalrashukla|sinhal|nayak|chate|target|prime|edunova|unacademy|vedantu|made easy|drishti|vajiram|vision|t\.i\.m\.e|career launcher|pathshala|gurukul|sankalp|catalyst|apex|genius|takshila|chanakya|saraswati|vidya|scholar|mentor/i;
  const NOT_COACHING = /\b(public school|high school|convent school|international school|junior college|degree college|university|seminary)\b/i;
  const out = [];
  for (const res of rawRes) {
    if (!res || !res.ok) continue;
    const parsed = parseJsonLoose(res.text);
    const list = parsed && Array.isArray(parsed.centres) ? parsed.centres : [];
    for (const c of list) {
      const name = String(c?.name || '').trim();
      const lat = Number(c?.lat), lon = Number(c?.lon);
      if (name.length < 3 || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (isWrongKind(name)) continue;
      if (!KNOWN_BRAND_OR_COACH.test(name) || NOT_COACHING.test(name)) continue;
      if (Math.abs(lat - coords.lat) < 0.0002 && Math.abs(lon - coords.lon) < 0.0002) continue;
      const distanceKm = Math.round(haversineKm(coords.lat, coords.lon, lat, lon) * 10) / 10;
      if (!(distanceKm > 0) || distanceKm > MAX_TRAVEL_KM) continue;
      if (out.some((x) => sameCentreName(x.name, name))) continue;
      out.push({
        name, lat, lon, distanceKm,
        address: String(c?.area || '').trim(),
        phone: String(c?.phone || '').trim(), website: String(c?.website || '').trim(),
      });
    }
  }
  return out.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 45);
}

// AI BRIEF INTUITION: understand the student's real situation and generate
// natural gut-feel thoughts + custom search queries for this exact brief.
async function analyzeBriefIntuition({ baseBrief, classExam, subjects, placeName, cityShort, budget, notes, aiCall }) {
  const fallback = {
    gutThought: `Looking closely around ${cityShort} for ${classExam || 'coaching'} (${subjects || 'your subjects'}) within ${fmtINR(budget)}/mo — keeping an eye out for smaller local batches too.`,
    customQueries: [
      `${classExam} ${subjects} coaching near ${placeName}`,
      `small batch tuition ${placeName} ${subjects} reviews`,
      `${cityShort} ${classExam} coaching fees monthly structure`,
    ],
    focusNote: notes || `${classExam} ${subjects}`,
  };
  try {
    const res = await aiCall('subagent', [
      { role: 'system', content: 'You are an intuitive Indian student budget coach. Read the student brief carefully and respond with strict JSON only: {"gutThought":"1 natural first-person sentence (max 28 words, casual human tone, NO word API, NO step numbers)","customQueries":["3 to 4 tailored web search queries for this exact student, location and notes"],"focusNote":"short 10-word summary of what matters most"}. Never mention technical words like API, Overpass, or endpoints.' },
      { role: 'user', content: baseBrief },
    ], { maxTokens: 320, temperature: 0.35, timeoutMs: 12000 });
    const parsed = res && res.ok ? parseJsonLoose(res.text) : null;
    if (!parsed) return fallback;
    return {
      gutThought: CLEAN_USER_TEXT(parsed.gutThought) || fallback.gutThought,
      customQueries: Array.isArray(parsed.customQueries) && parsed.customQueries.length
        ? parsed.customQueries.map((q) => String(q || '').trim()).filter(Boolean).slice(0, 4)
        : fallback.customQueries,
      focusNote: CLEAN_USER_TEXT(parsed.focusNote) || fallback.focusNote,
    };
  } catch {
    return fallback;
  }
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

  const isServerless = !!process.env.VERCEL;
  const stats = { centresFound: 0, sitesSearched: 0, sitesRead: 0, aiCalls: 0 };
  const progress = (text) => emit({ t: 'progress', text: CLEAN_USER_TEXT(text), stats: { ...stats }, elapsedMs: Date.now() - t0 });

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
        progress('Switching to another analyst so our thinking keeps moving smoothly...');
      }
      return res;
    }
    return res || { ok: false, text: '' };
  };

  emit({ t: 'start', sessionId, place: placeName, budget, classExam, subjects });
  progress(`Reading what you wrote — sizing up ${classExam || 'your goals'} near ${cityShort} within ${fmtINR(budget)}/mo...`);

  const coords = await ensureCoords([placeName, placeDetail].filter(Boolean).join(' '), Number(input?.place?.lat), Number(input?.place?.lon));
  if (cancelled()) return;

  const rules = 'You are FeeFit (Student Budget Coach). Honest-data rule: NEVER invent fees, Google ratings, pass rates, or centre names not present in the provided data. Mention a fee or rating ONLY when explicitly quoted from a read public page and mark it "unconfirmed public page". Return concise, structured output with zero fluff. Think like a sharp, practical senior mentor using your own gut and real evidence: first understand what truly matters to this exact student (their Anything-else notes outrank everything), then pick and rank the best options considering subject/exam fit, commute comfort (weather, air quality, terrain, transit), honest reviews vs marketing hype, and budget room. Never use the word "API" in any output text.';
  const baseBrief = [
    `Class / Exam: ${classExam}`,
    `Location: ${placeName}`,
    `Exact spot (use this for distance and commute): ${placeDetail || '(not given — use the area above)'}`,
    `Exact coordinates: ${coords ? `${coords.lat}, ${coords.lon}` : '(not resolved)'}`,
    `Budget: ${fmtINR(budget)} / month`,
    `Subjects: ${subjects}`,
    `IMPORTANT STUDENT PREFERENCES (HIGH PRIORITY): ${notes}`,
  ].join('\n');

  // First: let the AI read the brief intuitively and pick its own search angles.
  const intuition = await analyzeBriefIntuition({ baseBrief, classExam, subjects, placeName, cityShort, budget, notes, aiCall });
  if (cancelled()) return;
  progress(intuition.gutThought);

  /* ===== Multi-source discovery: maps + web directories + dual AI subagents + demo snapshot ===== */
  const earlyPages = [];
  const [climate, terrain, aqi, wiki, centresRaw, transitRaw] = await Promise.all([
    fetchClimate(coords),
    fetchTerrain(coords),
    fetchAirQuality(coords),
    fetchCityWiki(placeName),
    (async () => {
      if (!coords) return { list: [], src: 'none' };
      const aiPromise = aiDiscoveryCentres({ placeName, cityShort, classExam, subjects, notes, coords, pool, timeoutMs: isServerless ? 14000 : 20000 })
        .catch(() => []);
      const webPromise = (async () => {
        try {
          const web = await discoverCentresOnWeb({
            placeName, cityShort, classExam, subjects,
            extraQueries: intuition.customQueries,
            coords, pool, deadline: Date.now() + (isServerless ? 11000 : 14000),
          });
          if (Array.isArray(web.pages)) earlyPages.push(...web.pages);
          return web.list || [];
        } catch { return []; }
      })();
      const osmPromise = overpassCentres(coords).catch(() => []);
      const geoPromise = geoapifyCentres(coords).catch(() => []);
      const demoList = loadDemoFallback(placeName, coords) || [];

      const [aiList, webList, osmList, geoList] = await Promise.all([aiPromise, webPromise, osmPromise, geoPromise]);
      if (cancelled()) return { list: [], src: 'none' };

      let combined = mergeCentres([osmList, webList, geoList, aiList, demoList]);
      // If map + web + AI returned fewer than 10 options, also run a quick Nominatim sweep so local classes aren't missed.
      if (combined.length < 10) {
        const nomList = await nominatimCentres(coords).catch(() => []);
        combined = mergeCentres([combined, nomList]);
      }

      const sourcesUsed = [];
      if (osmList.length) sourcesUsed.push('neighbourhood map');
      if (webList.length) sourcesUsed.push('web directories');
      if (aiList.length) sourcesUsed.push('AI discovery');
      if (demoList.length) sourcesUsed.push('city map snapshot');
      return {
        list: combined,
        src: sourcesUsed.length ? sourcesUsed.join(' + ') : 'local discovery',
      };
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

  const wantsCompetitiveAdult = /\b(cat|mba|clat|law|upsc|ias|ips|gate|ese|gre|gmat|sat|ielts|toefl|ssc|bank|ibps|rbi|ca|cs|cma|nda|cds)\b/i.test(`${classExam} ${subjects} ${notes}`);
  const offExamBrand = /\b(t\.?\s*i\.?\s*m\.?\s*e\.?|career launcher|ims\b|jamboree|endeavor|made easy|vajiram|drishti|vision ias|mahendra|oliveboard|adda247|testbook)\b/i;
  let centres = (centresRaw.list || []).filter((c) => {
    if (!(Number(c.distanceKm) <= MAX_TRAVEL_KM)) return false;
    if (!wantsCompetitiveAdult && offExamBrand.test(c.name)) return false;
    return true;
  });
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

  if (centres.length) {
    progress(`Spotted ${centres.length} coaching options around ${cityShort} — now checking real websites, reviews & fee hints so good local batches don't slip past...`);
  } else {
    progress(`Searching harder across public directories & local listings around ${cityShort}...`);
  }

  const hadFarOnly = !centres.length && (centresRaw.list || []).length > 0;
  emit({
    t: 'card', id: 'centres', tag: 'CENTRES',
    title: centres.length ? `${centres.length} Coaching Options Within ${MAX_TRAVEL_KM} km` : (hadFarOnly ? `No Centres Within ${MAX_TRAVEL_KM} km` : 'Still Searching Nearby'),
    summary: centres.length
      ? trunc(`Closest: ${centres[0].name} (${fmtKm(centres[0].distanceKm)}), plus ${centres.slice(1, 5).map((c) => c.name).join(', ')}. Checking which ones genuinely match your subjects.`, 170)
      : hadFarOnly
        ? `Some centres exist farther out, though none mapped within ${MAX_TRAVEL_KM} km of ${cityShort} for a sensible daily commute.`
        : `Initial map sweep was quiet around ${cityShort} — continuing deeper web checks for local classes.`,
    bullets: centres.slice(0, 3).map((c) => `${c.name} (${fmtKm(c.distanceKm)})`),
    source: centresRaw.src,
  });

  emit({
    t: 'card', id: 'climate', tag: 'WEATHER & AIR',
    title: curW ? `${Math.round(curW.temperature_2m)}°C · ${aqi ? `AQI ${aqi.aqi}` : 'Live'}` : 'Weather & Air',
    summary: curW
      ? `Humidity ${curW.relative_humidity_2m}%, wind ${curW.wind_speed_10m} km/h. ${terrain ? `Terrain: ${terrain.kind} (${terrain.centerM}m).` : ''}`
      : 'Local weather & air quality checked for daily commute.',
    bullets: [aqi ? `AQI ${aqi.aqi} (${aqi.band})` : null, terrain ? `Elevation ${terrain.centerM}m · ${terrain.reliefM}m swing` : null].filter(Boolean),
    source: 'Live weather & terrain',
  });

  /* ===== Deep Web Reading: custom queries + top candidate websites, fees & student reviews ===== */
  const queryObjs = [
    ...intuition.customQueries.map((q) => ({ q, centreName: '' })),
    { q: `${classExam} ${subjects} coaching classes ${cityShort}`, centreName: '' },
    { q: `best coaching classes near ${placeName} ${subjects} fees reviews`, centreName: '' },
    { q: `${cityShort} weather rain traffic commute`, centreName: '' },
  ];
  centres.slice(0, 12).forEach((c) => {
    queryObjs.push({ q: `"${c.name}" ${cityShort} ${classExam} fees reviews`, centreName: c.name });
  });

  const candidateUrls = [];
  const seenUrl = new Set();
  const pagesRead = [];
  earlyPages.forEach((p) => {
    if (p.url && !seenUrl.has(p.url)) {
      seenUrl.add(p.url);
      pagesRead.push(p);
    }
  });
  stats.sitesRead = pagesRead.length;

  const addUrl = (url, title, centreName = '') => {
    if (!url || seenUrl.has(url) || BLOCKED_HOST.test(url)) return;
    if (/\.(pdf|docx?|pptx?|xlsx?)(\?|$)/i.test(url)) return;
    seenUrl.add(url);
    candidateUrls.push({ url, title: title || hostOf(url), centreName, done: false });
  };
  centres.forEach((c) => {
    if (c.website && /^https?:\/\//.test(c.website)) addUrl(c.website, c.name + ' (official)', c.name);
  });

  let readAttempts = 0;
  const interimReports = [];
  let nextReportAt = pagesRead.length + 6;
  const emitInterimReport = async (upto) => {
    const snap = pagesRead.slice(0, upto);
    const n = snap.length;
    if (!n || cancelled()) return;
    const feePages = snap.filter((p) => p.feeMentions.length).length;
    const ratePages = snap.filter((p) => p.ratingMentions.length).length;
    const lines = snap.slice(-10).map((p) => `- ${p.host}: ${trunc(p.title, 70)}${p.feeMentions.length ? ' | fee: ' + p.feeMentions.join(',') : ''}${p.ratingMentions.length ? ' | rating: ' + p.ratingMentions.join(',') : ''}`).join('\n');
    let summary = `Checked ${n} public pages so far — ${feePages} mention fees and ${ratePages} mention student ratings.`;
    let thought = `Reading through ${snap.slice(-2).map((p) => p.host).join(' & ')} for fee honesty and batch fit...`;
    try {
      const res = await aiCall('subagent', [
        { role: 'system', content: 'You are an intuitive student mentor sharing your live gut thoughts while reading coaching pages. Return strict JSON only: {"thought":"1 casual first-person sentence of what caught your eye (max 22 words)","summary":"2 short plain-text sentences summarizing real clues from these pages (max 42 words)"}. Use ONLY given titles/notes. Never invent fees or ratings. Never use the word "API" or counters like "X/300".' },
        { role: 'user', content: `Student: ${classExam}, ${subjects}, near ${placeName}, budget ${fmtINR(budget)}/mo.\nFocus: ${intuition.focusNote}\nNewest pages read:\n${lines}` },
      ], { maxTokens: 160, temperature: 0.35, timeoutMs: 10000 });
      const parsed = res && res.ok ? parseJsonLoose(res.text) : null;
      if (parsed?.thought) thought = CLEAN_USER_TEXT(parsed.thought);
      if (parsed?.summary) summary = trunc(CLEAN_USER_TEXT(parsed.summary), 220);
    } catch { /* keep natural fallback */ }
    progress(thought);
    const card = {
      t: 'card', id: 'interim_' + (interimReports.length + 1), tag: 'AI GUT NOTE',
      title: `Noticing patterns across ${n} pages`,
      summary,
      bullets: snap.slice(-3).map((p) => `${p.host}: ${trunc(p.title, 48)}`),
      source: 'Live reading',
    };
    interimReports.push(card);
    emit(card);
  };

  const drainReads = async (maxAttempts) => {
    let spent = 0;
    while (spent < maxAttempts && pagesRead.length < MAX_READ_TARGET && Date.now() < crawlDeadline) {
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
      if (pagesRead.length >= nextReportAt && !cancelled() && Date.now() < crawlDeadline) {
        await emitInterimReport(pagesRead.length);
        nextReportAt = pagesRead.length + 8;
      }
    }
  };

  const crawlStart = Date.now();
  const crawlDeadline = isServerless ? Math.min(crawlStart + 10000, t0 + 28000) : crawlStart + 26000;

  const gutLines = [
    `Checking student reviews and fee pages around ${cityShort}...`,
    `Looking past ad headlines to see which institutes actually teach ${subjects || classExam}...`,
    `Scanning local listings and coaching sites to make sure smaller neighbourhood classes aren't missed...`,
    `Comparing batch reviews, transparency, and commute reality...`,
  ];
  let gutCursor = 0;
  for (let i = 0; i < queryObjs.length && pagesRead.length < MAX_READ_TARGET && Date.now() < crawlDeadline; i += 4) {
    if (cancelled()) return;
    const batchQ = queryObjs.slice(i, i + 4);
    if (gutCursor < gutLines.length && (i === 0 || i % 8 === 0)) progress(gutLines[gutCursor++]);
    const resultsArr = await Promise.all(batchQ.map((x) => searchWeb(x.q)));
    stats.sitesSearched += batchQ.length;
    resultsArr.forEach((list, k) => {
      list.forEach((r) => addUrl(r.url, r.title, batchQ[k].centreName));
    });
    await drainReads(12);
  }
  if (pagesRead.length < MAX_READ_TARGET && candidateUrls.some((c) => !c.done) && readAttempts < 120 && Date.now() < crawlDeadline) {
    progress(`Digging through a few more review & fee pages before weighing the options...`);
    await drainReads(14);
  }

  // Secondary discovery sweep: catch any coaching centres mentioned inside general directory/review pages we just read!
  if (pool.length && pagesRead.length && !cancelled() && (!isServerless || Date.now() < t0 + 30000)) {
    const generalDigest = pagesRead
      .filter((p) => !p.centreName)
      .slice(0, 10)
      .map((p) => `--- ${p.title} (${p.host})\n${trunc(String(p.text || '').replace(/\s+/g, ' '), 1600)}`)
      .join('\n');
    if (generalDigest) {
      progress(`Double-checking read directory pages so no hidden local tuition class gets overlooked...`);
      const extraRes = await aiCall('subagent', [
        { role: 'system', content: 'Extract any specific coaching/tuition centre names in the provided text that fit the student. Return strict JSON only: {"centres":[{"name":"exact name","area":"locality if mentioned"}]}. Max 20. Never invent names.' },
        { role: 'user', content: `Student: ${classExam}, ${subjects}, near ${placeName} (${cityShort}).\nPages:\n${generalDigest}` },
      ], { maxTokens: 700, temperature: 0.2, timeoutMs: isServerless ? 7000 : 15000 }).catch(() => null);
      const extraParsed = extraRes && extraRes.ok ? parseJsonLoose(extraRes.text) : null;
      const extraCands = Array.isArray(extraParsed?.centres) ? extraParsed.centres : [];
      if (extraCands.length) {
        const extraGeo = await geocodeNamedCentres(extraCands, {
          cityShort,
          coords,
          existingNames: centres.map((c) => c.name),
          deadline: Date.now() + (isServerless ? 5000 : 10000),
          limit: isServerless ? 6 : 10,
        }).catch(() => []);
        if (extraGeo.length) {
          centres = mergeCentres([centres, extraGeo]);
          stats.centresFound = centres.length;
        }
      }
    }
  }

  // Also link general pages that mention a centre's name directly to that centre!
  pagesRead.forEach((p) => {
    if (p.centreName) return;
    const hay = (p.title + ' ' + p.text).toLowerCase();
    const hit = centres.find((c) => {
      const key = normCentreKey(c.name);
      return key.length >= 5 && hay.includes(key);
    });
    if (hit) p.centreName = hit.name;
  });

  emit({
    t: 'card', id: 'web_fees', tag: 'PUBLIC PAGES',
    title: `Read ${stats.sitesRead} Public Pages`,
    summary: `Checked coaching pages, student reviews & fee mentions across ${cityShort}. Found ${pagesRead.filter((p) => p.feeMentions.length).length} pages mentioning ₹ fees (unconfirmed — verify directly).`,
    bullets: pagesRead.slice(0, 3).map((p) => `${p.host}: ${trunc(p.title, 48)}`),
    source: `${stats.sitesRead} pages read`,
  });
  if (cancelled()) return;

  const userAns1 = '';
  progress(`Weighing all ${centres.length} discovered centres against your subjects, notes, daily commute & weather...`);

  /* ===== Compute Travel Modes & Evidence Metrics Across ALL Discovered Centres ===== */
  const subjectWords = [...new Set((classExam + ' ' + subjects + ' ' + notes).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3))];
  const scoredCentres = centres.map((c) => {
    const related = pagesRead.filter((p) => p.centreName && sameCentreName(p.centreName, c.name));
    const relatedText = related.map((p) => (p.title + ' ' + p.text).toLowerCase()).join(' ');
    const subjectHits = subjectWords.filter((w) => c.name.toLowerCase().includes(w) || relatedText.includes(w)).length;
    const hypeHits = related.filter((p) => p.hasHypeWords).length;
    const feeMentions = [...new Set(related.flatMap((p) => p.feeMentions || []))].slice(0, 3);
    const ratingMentions = [...new Set(related.flatMap((p) => p.ratingMentions || []))].slice(0, 2);
    const ratingNums = ratingMentions.map((r) => parseFloat(r)).filter(Number.isFinite);
    const ratingAvg = ratingNums.length ? Math.round((ratingNums.reduce((a, b) => a + b, 0) / ratingNums.length) * 10) / 10 : null;
    const travel = computeTravelModes(c.distanceKm, 20);
    let score = 52;
    score += c.distanceKm <= 1.5 ? 18 : c.distanceKm <= 3 ? 13 : c.distanceKm <= 6 ? 7 : 2;
    score += Math.min(14, subjectHits * 4);
    if (c.phone || c.website) score += 6;
    score += Math.min(10, related.length * 3);
    if (hypeHits > 0) score -= 5 * Math.min(2, hypeHits);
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

  const sampleKm = scoredCentres[0]?.distanceKm ?? (stations[0]?.distanceKm ?? 2.0);
  const refTravel = computeTravelModes(sampleKm, 20);
  const safeFeeRoom = Math.max(0, budget - refTravel.privateAuto);

  emit({
    t: 'card', id: 'travel', tag: 'TRAVEL MODES',
    title: `Bus ~${fmtINR(refTravel.bus)} · Auto ~${fmtINR(refTravel.privateAuto)}`,
    summary: `All commute options for ${fmtKm(sampleKm)} one-way (20 class days/mo). Walking under 1.8 km keeps maximum room for fees.`,
    bullets: [
      `Bus: ~${fmtINR(refTravel.bus)}/mo`,
      `Shared auto: ~${fmtINR(refTravel.sharedAuto)}/mo`,
      `Private auto: ~${fmtINR(refTravel.privateAuto)}/mo`,
    ],
    source: 'Transparent formula',
  });

  /* ===== AI Gut Ranking Over ALL Top Candidates (AI picks & orders Top 5!) ===== */
  progress(`Trusting the evidence and trusting my gut to narrow down the Top 5 for you...`);
  const webContextPages = pagesRead.filter((p) => !p.centreName && /weather|temperature|rain|monsoon|traffic|road|climate|forecast/i.test(p.title + ' ' + p.url));
  const webContext = webContextPages.slice(0, 4).map((p) => `${p.host}: ${trunc(String(p.text || '').replace(/\s+/g, ' '), 220)}`).join(' | ') || 'none found on read pages';

  const candidatesForAi = scoredCentres.slice(0, 25);
  const digest = [
    baseBrief,
    `AI intuition summary: ${intuition.focusNote}`,
    `Weather now: ${curW ? `${Math.round(curW.temperature_2m)}°C, feels ${Math.round(curW.apparent_temperature)}°C, humidity ${curW.relative_humidity_2m}%` : 'N/A'}`,
    `Air quality: ${aqi ? `${aqi.aqi} (${aqi.band}), PM2.5 ${aqi.pm25}` : 'N/A'}`,
    `Terrain: ${terrain ? `${terrain.kind}, ${terrain.centerM}m (relief ${terrain.reliefM}m)` : 'N/A'}`,
    `Transit nearby: ${stations.map((s) => `${s.name} (${s.kind}, ${fmtKm(s.distanceKm)})`).join('; ') || 'none'}; ${busCount} bus stops`,
    `City context: ${wiki ? trunc(wiki.extract, 320) : 'N/A'}`,
    `Local weather/road notes from public pages: ${webContext}`,
    `All ${candidatesForAi.length} strong candidates (YOU pick and rank the best 5 from this full list — do NOT just copy top 5 order blindly):\n` + candidatesForAi.map((c, i) =>
      `${i + 1}. ${c.name} | ${fmtKm(c.distanceKm)} | ${c.address || 'area N/A'} | Bus ~${fmtINR(c.travel.bus)} Shared ~${fmtINR(c.travel.sharedAuto)} Auto ~${fmtINR(c.travel.privateAuto)} | Pages: ${c.webPagesCount} | Hype: ${c.hypeFlag} | Fee mentions: ${c.feeMentions.join(',') || 'none'} | Rating mentions: ${c.ratingMentions.join(',') || 'none'}`
    ).join('\n'),
  ].join('\n\n');

  let aiTop5Notes = [];
  let keyAngles = [];
  let subagentEvidence = null;
  if (pool.length && candidatesForAi.length) {
    if (pagesRead.length > 0 && (!isServerless || Date.now() < t0 + 36000)) {
      progress('Extracting pros, red flags, and real clues from the pages we read...');
      const evidenceDigest = candidatesForAi.slice(0, 15).map((c, i) => {
        const rel = pagesRead.filter((p) => p.centreName && sameCentreName(p.centreName, c.name)).slice(0, 2)
          .map((p) => `${p.host}: ${trunc(String(p.text || '').replace(/\s+/g, ' '), 300)}`).join(' | ');
        return `${i + 1}. ${c.name} | fees seen: ${c.feeMentions.join(',') || 'none'} | ratings seen: ${c.ratingMentions.join(',') || 'none'} | hype: ${c.hypeFlag} | pages: ${rel || 'none'}`;
      }).join('\n');
      const subRes = await aiCall('subagent', [
        { role: 'system', content: 'You are a research subagent for FeeFit. Extract ONLY evidence actually present in the provided text. Return strict JSON only: {"evidence":[{"name":"exact centre name","pros":["short evidence fact"],"cons":["short evidence fact"]}]}. Never invent fees, ratings or facts.' },
        { role: 'user', content: `${baseBrief}\nExtract pros/cons evidence per centre from these read-page snippets:\n${evidenceDigest}` },
      ], { maxTokens: 1000, temperature: 0.2, timeoutMs: isServerless ? Math.max(4000, Math.min(8000, t0 + 42000 - Date.now())) : 25000 });
      const subParsed = subRes.ok ? parseJsonLoose(subRes.text) : null;
      if (subParsed && Array.isArray(subParsed.evidence)) subagentEvidence = subParsed.evidence;
    }

    progress('Putting my final Top 5 shortlist together from everything I checked...');
    const r = await aiCall('leader', [
      { role: 'system', content: rules + ' Return STRICT JSON only.' },
      { role: 'user', content: `${digest}${subagentEvidence ? `\n\nSubagent evidence notes:\n${JSON.stringify(subagentEvidence).slice(0, 6000)}` : ''}\n\nCRITICAL EXAM CHECK: Only pick institutes that ACTUALLY teach ${classExam} (${subjects}). Reject any centre meant for a completely different exam (e.g., never pick MBA/CAT/CLAT/UPSC/GATE-only institutes for Class 10-12/JEE/NEET). Using your own judgment and gut grounded in the evidence above, CHOOSE and RANK the best 5 centres from the candidate list. Weigh: (1) exact match for ${classExam} (${subjects}) and the student's Anything-else notes, (2) genuine review signals + LOW marketing hype, (3) distance and monthly travel cost vs ${fmtINR(budget)} budget, (4) weather/air/terrain/transit ease. Never mention "API". Return JSON with this exact shape:\n{"gutSummary":"1 short warm mentor sentence explaining your ranking instinct","top5":[{"name":"exact centre name from candidate list","why":"1 crisp sentence why your gut & evidence pick it for this student","how":"1 crisp sentence best road/transit mode given weather & terrain","when":"1 crisp sentence best batch timing given weather/air/notes","where":"1 crisp sentence area/contact check","hype":"low/medium note grounded in data"}],"angles":[{"q":"Why ...","a":"short <=22 words"},{"q":"How ...","a":"..."},{"q":"When ...","a":"..."},{"q":"Where ...","a":"..."}]}` },
    ], { maxTokens: 1500, temperature: 0.25, timeoutMs: isServerless ? Math.max(5000, Math.min(14000, t0 + 55000 - Date.now())) : 45000 });
    const parsed = r.ok ? parseJsonLoose(r.text) : null;
    if (parsed) {
      if (Array.isArray(parsed.top5)) aiTop5Notes = parsed.top5;
      if (Array.isArray(parsed.angles)) keyAngles = parsed.angles.slice(0, 4);
      if (parsed.gutSummary) progress(CLEAN_USER_TEXT(parsed.gutSummary));
    }
  }

  // Build final Top 5 using the AI's chosen ranking first (matched back to real verified centres),
  // then backfill from scoredCentres only if fewer than 5 valid candidates were returned.
  const chosenTop5 = [];
  const usedNames = new Set();
  for (const note of aiTop5Notes) {
    if (chosenTop5.length >= 5) break;
    const targetName = String(note?.name || '').trim();
    if (!targetName) continue;
    const match = scoredCentres.find((c) => !usedNames.has(c.name) && sameCentreName(c.name, targetName));
    if (!match) continue;
    usedNames.add(match.name);
    chosenTop5.push({ centre: match, note });
  }
  for (const c of scoredCentres) {
    if (chosenTop5.length >= 5) break;
    if (usedNames.has(c.name)) continue;
    usedNames.add(c.name);
    chosenTop5.push({ centre: c, note: {} });
  }

  const top5 = chosenTop5.map(({ centre: c, note }, idx) => ({
    rank: idx + 1,
    ...c,
    why: CLEAN_USER_TEXT(note.why) || `Fits ${classExam || 'your goal'} within ${fmtKm(c.distanceKm)} against your enquiry notes.`,
    how: CLEAN_USER_TEXT(note.how) || (c.distanceKm <= 1.8 ? `Walkable (${fmtKm(c.distanceKm)}) or ~${fmtINR(c.travel.bus)}/mo bus.` : `Bus (~${fmtINR(c.travel.bus)}/mo) or shared auto (~${fmtINR(c.travel.sharedAuto)}/mo).`),
    when: CLEAN_USER_TEXT(note.when) || (curW && curW.temperature_2m >= 31 ? 'Prefer early morning or evening batches to beat heat.' : 'Match batch timing directly to your note and traffic.'),
    where: CLEAN_USER_TEXT(note.where) || (c.address || 'Verify exact branch floor & demo room before enrolling.'),
    hypeNote: CLEAN_USER_TEXT(note.hype) || c.hypeFlag,
  }));

  if (!keyAngles.length) {
    keyAngles = [
      { q: 'Why this Top 5?', a: `Picked for subject fit, nearby commute, low hype signals, and budget fit for ${classExam}.` },
      { q: 'How to commute?', a: `Compare bus (~${fmtINR(refTravel.bus)}/mo) vs auto (~${fmtINR(refTravel.privateAuto)}/mo) before picking distance.` },
      { q: 'When to attend?', a: curW ? `At ${Math.round(curW.temperature_2m)}°C and AQI ${aqi ? aqi.aqi : '—'}, choose cooler hours & mask if outdoors.` : 'Pick timings that avoid peak rush.' },
      { q: 'Where to verify fees?', a: 'Never rely on posters. Request a printed fee receipt covering GST, books & tests.' },
    ];
  }
  emit({
    t: 'card', id: 'verdict', tag: 'TOP 5 READY',
    title: top5.length ? `#1: ${trunc(top5[0].name, 26)}` : 'Analysis Ready',
    summary: top5.length
      ? `Picked Top ${top5.length} centres from ${centres.length} local options after checking ${stats.sitesRead} pages, weather, terrain & travel cost. Open View Result!`
      : 'Open Result for the full visual breakdown & sources.',
    bullets: top5.slice(0, 3).map((c) => `#${c.rank} ${c.name} · ${fmtKm(c.distanceKm)}`),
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
