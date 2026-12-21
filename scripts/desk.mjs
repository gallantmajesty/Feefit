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
const MAX_READ_TARGET = 320;
const MAX_TRAVEL_KM = 10;
const asciiPlace = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim();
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
  // Fastest verified HTTP 200 providers first (keeps Vercel discover/synthesize well under 60s)
  add('Groq', 'qwen/qwen3.8-27b', 'https://api.groq.com/openai/v1', ENV.GROQ_API_KEY);
  add('Gemini', 'gemini-flash-lite-latest', 'https://generativelanguage.googleapis.com/v1beta/openai', ENV.GEMINI_API_KEY);
  add('TokenHarbor', 'deepseek-v4.1-flash:free', 'https://tokenharbor.ai/v1', ENV.TOKENHARBOR_API_KEY);
  add('Groq', 'allam-2-7b', 'https://api.groq.com/openai/v1', ENV.GROQ_API_KEY);
  add('TokenHarbor', 'mimo-v2.6-flash:free', 'https://tokenharbor.ai/v1', ENV.TOKENHARBOR_API_KEY);
  add('Nvidia', 'qwen/qwen4-35b-a3b', 'https://integrate.api.nvidia.com/v1', ENV.NVIDIA_API_KEY);
  add('OpenRouter', 'openrouter/free', 'https://openrouter.ai/api/v1', ENV.OPENROUTER_API_KEY);
  add('TokenRouter', 'deepseek/deepseek-v4.1-flash-1214-free', 'https://api.tokenrouter.com/v1', ENV.TOKENROUTER_API_KEY);
  add('Nvidia', 'qwen/qwen4-35b-a3b', 'https://integrate.api.nvidia.com/v1', ENV.NVIDIA_API_KEY_2);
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
async function nominatimCentres(coords, maxTerms = 5) {
  const seen = new Set();
  const out = [];
  const dLat = 0.11;
  const dLon = 0.11 / Math.max(Math.cos((coords.lat * Math.PI) / 180), 0.2);
  const viewbox = `${coords.lon - dLon},${coords.lat + dLat},${coords.lon + dLon},${coords.lat - dLat}`;
  for (const term of ['coaching', 'tuition', 'academy', 'classes', 'tutorials'].slice(0, maxTerms)) {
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
  const serverless = !!process.env.VERCEL;
  const queries = [
    ...extraQueries.slice(0, 3),
    `best coaching classes ${placeName} for ${classExam}`,
    `top coaching institutes in ${cityShort} for ${subjects}`,
    `coaching classes near ${placeName} fees reviews`,
    `${cityShort} ${classExam} tuition classes justdial urbanpro sulekha`,
    `local tuition study circle ${placeName} ${subjects}`,
  ].filter((v, i, arr) => v && arr.indexOf(v) === i).slice(0, serverless ? 4 : 6);
  const found = [];
  const seen = new Set();
  const searchBatches = await Promise.all(queries.map((q) => searchWeb(q)));
  searchBatches.forEach((list) => list.forEach((r) => { if (!seen.has(r.url)) { seen.add(r.url); found.push(r); } }));
  const ranked = found.slice().sort((a, b) => {
    const score = (x) => (/justdial|urbanpro|sulekha|edustoke|shiksha|careers360|collegedunia|coaching|tuition|list|top|best|review/i.test(x.title + ' ' + x.host) ? 1 : 0) + (/justdial|urbanpro|sulekha|edustoke|shiksha/i.test(x.host) ? 1 : 0);
    return score(b) - score(a);
  }).slice(0, serverless ? 12 : 20);
  if (late()) return { list: [], pagesRead: 0, pages: [] };
  const pages = [];
  const chunk = ranked.slice(0, serverless ? 8 : 12);
  const read = await Promise.all(chunk.map((r) => readPage(r.url, serverless ? 4000 : 5500)));
  read.forEach((p, k) => { if (p.ok && p.chars > 80) pages.push({ ...p, title: p.title || chunk[k].title, centreName: '' }); });
  if (!pages.length || !pool.length || late()) return { list: [], pagesRead: pages.length, pages };

  const digest = pages.slice(0, serverless ? 8 : 12).map((p) => `--- ${p.title} (${p.host})\n${trunc(String(p.text || '').replace(/\s+/g, ' '), 2400)}`).join('\n');
  const res = await callWithFallback(pool, 0, [
    { role: 'system', content: 'You are a research subagent for FeeFit. From the provided page text ONLY, list EVERY specific coaching/tuition institute or teacher batch mentioned for the student\'s city (both big brands and small local classes). Return strict JSON only: {"centres":[{"name":"exact name as written","area":"locality if stated, else empty"}]}. Maximum 30. Never invent a name that is not in the text. Skip generic words like "coaching classes".' },
    { role: 'user', content: `Student: ${classExam}, ${subjects}, near ${placeName} (${cityShort}).\nPages:\n${digest}` },
  ], { maxTokens: 1100, temperature: 0.2, timeoutMs: Math.max(4000, Math.min(serverless ? 7500 : 25000, deadline - Date.now())) });
  const parsed = res.ok ? parseJsonLoose(res.text) : null;
  const cands = (parsed && Array.isArray(parsed.centres)) ? parsed.centres.slice(0, 30) : [];
  const geoDeadline = Math.min(Date.now() + (serverless ? 4500 : 18000), deadline);
  const out = await geocodeNamedCentres(cands, { cityShort, coords, deadline: geoDeadline, limit: serverless ? 5 : 18 });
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
  const count = process.env.VERCEL ? Math.min(2, pool.length) : Math.min(4, Math.max(2, pool.length));
  for (let i = 0; i < count; i++) {
    const t = tasks[i % tasks.length];
    const startIdx = i % pool.length;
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

function normalizePlaceTypos(raw) {
  return String(raw || '')
    .replace(/\bchock\b/gi, 'chowk')
    .replace(/\bchowck\b/gi, 'chowk')
    .replace(/\bstn\b/gi, 'station')
    .replace(/\brd\b/gi, 'road')
    .replace(/\bnr\b/gi, 'near')
    .replace(/\bopp\b/gi, 'opposite')
    .replace(/\s+/g, ' ')
    .trim();
}

async function ensureCoords(placeName, lat, lon, pool = []) {
  const clean = normalizePlaceTypos(placeName);
  const commaParts = clean.split(',').map((s) => s.trim()).filter(Boolean);
  if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0)) {
    const city = commaParts.length >= 2 ? commaParts[1] : commaParts[0];
    return { lat, lon, city };
  }

  // 1. Try Nominatim FIRST on full address so multi-part localities ("Model Town, Ludhiana, Punjab")
  //    or landmarks ("Lal Chowk, Kalyan") resolve to the right city, not a homonym elsewhere.
  for (const nq of [...new Set([clean + ', India', commaParts.join(', ')].filter(Boolean))].slice(0, 2)) {
    try {
      const hits = await nominatimSearch('https://nominatim.openstreetmap.org/search?q=' + encodeURIComponent(nq) + '&format=jsonv2&limit=1&countrycodes=in&addressdetails=1');
      const hit = Array.isArray(hits) ? hits[0] : null;
      if (hit && Number.isFinite(Number(hit.lat)) && Number.isFinite(Number(hit.lon))) {
        const a = hit.address || {};
        return {
          lat: Number(hit.lat),
          lon: Number(hit.lon),
          city: a.city || a.town || commaParts[1] || a.suburb || commaParts[0] || clean,
        };
      }
    } catch { /* next */ }
  }

  // 2. Try Open-Meteo prioritizing full phrase & city parts (commaParts.slice(1) & trailing words)
  //    before generic locality names like "Model Town".
  const words = clean.replace(/,/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
  const wordPairs = [];
  for (let i = 0; i < words.length - 1; i++) wordPairs.push(words[i] + ' ' + words[i + 1]);
  const openMeteoTries = [...new Set([
    clean,
    ...commaParts.slice(1),
    ...words.slice().reverse(),
    ...wordPairs.slice().reverse(),
    commaParts[0],
  ].filter((x) => x && x.length >= 3))];

  for (const q of openMeteoTries) {
    try {
      const d = await fetchJson('https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(q) + '&count=5&language=en&format=json', {}, 6000);
      const hits = Array.isArray(d?.results) ? d.results : [];
      const hit = hits.find((h) => h.country_code === 'IN') || hits[0];
      if (hit) {
        return { lat: hit.latitude, lon: hit.longitude, city: hit.name || commaParts[1] || q };
      }
    } catch { /* next try */ }
  }

  // 3. Last-resort AI location resolution if both geocoders returned nothing
  if (pool.length && clean.length >= 3) {
    try {
      const res = await callWithFallback(pool, 0, [
        { role: 'system', content: 'Resolve an Indian locality/landmark/city name (even with spelling typos) to approximate coordinates. Return strict JSON only: {"city":"canonical city/town name","lat":0,"lon":0}. If completely unrecognizable return {"city":"","lat":0,"lon":0}.' },
        { role: 'user', content: `Place: "${placeName}"` },
      ], { maxTokens: 120, temperature: 0.1, timeoutMs: 8000 });
      const parsed = res && res.ok ? parseJsonLoose(res.text) : null;
      if (parsed && Number.isFinite(Number(parsed.lat)) && Number.isFinite(Number(parsed.lon)) && (Number(parsed.lat) !== 0 || Number(parsed.lon) !== 0)) {
        return { lat: Number(parsed.lat), lon: Number(parsed.lon), city: String(parsed.city || clean).trim() };
      }
    } catch { /* ignore */ }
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
      if (/\.(docx?|pptx?|xlsx?|zip|mp4|jpg|png|webp)(\?|$)/i.test(r.url)) continue;
      seen.add(r.url);
      out.push(r);
    }
  };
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
        while ((m = re.exec(html)) && res.length < 12) {
          const url = decodeHtml(m[1]);
          const title = stripTags(m[2]).slice(0, 120);
          if (/^https?:/.test(url) && title) res.push({ title, url, host: hostOf(url) });
        }
        return res;
      }).catch(() => [])
  );
  (await Promise.all(tasks)).forEach(add);
  return out.slice(0, 18);
}

const SUBLINK_RE = /(fee|fees|course|batch|class|jee|neet|cet|board|cbse|icse|science|math|about|contact|brochure|program|faculty|result|admission|syllabus|branch|centre|center|timing|schedule|review)/i;
const AGGREGATOR_HOST_RE = /(collegedunia|shiksha|careers360|wikipedia|byjus|vedantu|toppr|embibe|brainly|doubtnut|quora|reddit|justdial|sulekha|urbanpro|indiamart|jagranjosh|ndtv|timesofindia|hindustantimes|geeksforgeeks|w3schools|tutorialspoint)/i;
const SPAM_JUNK_RE = /\b(ifsc|swift code|dragon|tango|casino|lottery|betting|horoscope|zodiac|recipe|bitcoin|crypto|lyrics|wallpaper|ringtone|cruise tour|trekking|coding bootcamp|niser|iiser|b\.?tech admission|mba admission|iim )\b/i;
const COACHING_SIGNAL_RE = /\b(coach|tuition|tuitions|tutorial|tutorials|coaching class|coaching centre|coaching center|coaching institute|study circle|study centre|fee structure|monthly fee|batch timing|demo class)\b/i;

function isRelevantPage(page, cityAscii, classExam, subjects) {
  if (!page || !page.ok || page.chars < 80) return false;
  const hay = (page.title + ' ' + page.text).toLowerCase();
  const cityLow = asciiPlace(cityAscii).toLowerCase();
  const hasCity = cityLow.length >= 3 && hay.includes(cityLow);
  const hasCoaching = COACHING_SIGNAL_RE.test(hay);
  if (SPAM_JUNK_RE.test(hay) && !(hasCity && hasCoaching)) return false;
  // Require EITHER the student's city OR explicit coaching/tuition context
  if (hasCity && (hasCoaching || /\b(class|classes|academy|institute|jee|neet|cbse|fee|weather|rain|traffic|bus|station)\b/i.test(hay))) return true;
  if (hasCoaching && /\b(fee|fees|jee|neet|cbse|class 11|class 12|class 10|tuition|review)\b/i.test(hay)) return true;
  return false;
}

async function readPage(url, timeoutMs = 5500) {
  try {
    const raw = await fetchText(url, {
      headers: { Accept: 'text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,*/*;q=0.5', 'Accept-Language': 'en-IN,en;q=0.8' },
      redirect: 'follow',
    }, timeoutMs);
    let title = hostOf(url);
    let text = '';
    let subLinks = [];
    if (/\.pdf(\?|$)/i.test(url) || raw.startsWith('%PDF-')) {
      // Extract readable parenthesized strings / plain text lines from PDF documents
      const chunks = [];
      const re = /\(([^()\\]{4,160})\)/g;
      let m;
      while ((m = re.exec(raw)) && chunks.length < 180) {
        const clean = m[1].replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
        if (clean.length >= 4 && /[a-zA-Z]{3}/.test(clean)) chunks.push(clean);
      }
      text = chunks.join(' ').slice(0, 4000);
      title = decodeURIComponent(url.split('/').pop() || hostOf(url)).slice(0, 120);
    } else {
      title = stripTags((raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').slice(0, 120) || hostOf(url);
      const bodyMatch = raw.match(/<main[\s\S]*?<\/main>/i) || raw.match(/<body[\s\S]*?<\/body>/i);
      const chunk = (bodyMatch ? bodyMatch[0] : raw)
        .replace(/<(script|style|noscript|svg|template|iframe|nav|footer|header)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
      text = stripTags(chunk).slice(0, 4000);
      // Harvest relevant internal subpages & brochures on the same host
      try {
        const base = new URL(url);
        const linkRe = /<a[^>]+href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
        const seenSub = new Set();
        let lm;
        while ((lm = linkRe.exec(raw)) && subLinks.length < 6) {
          const href = decodeHtml(lm[1]).trim();
          const label = stripTags(lm[2]).slice(0, 80);
          if (!href || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) continue;
          const resolved = new URL(href, base);
          if (resolved.hostname !== base.hostname) continue;
          if (!SUBLINK_RE.test(resolved.pathname + ' ' + label)) continue;
          const full = resolved.toString();
          if (full === url || seenSub.has(full)) continue;
          seenSub.add(full);
          subLinks.push({ url: full, title: label || resolved.pathname });
        }
      } catch { /* ignore malformed base */ }
    }
    const feeMentions = [...new Set([...text.matchAll(/(?:₹|Rs\.?\s*|INR\s*)\d[\d,]{2,6}/gi)].map((m) => m[0].trim()))].slice(0, 4);
    const ratingMentions = [...new Set([...text.matchAll(/\b([345]\.\d)\s*(?:\/\s*5|out of 5|stars?)\b/gi)].map((m) => m[1] + '/5'))].slice(0, 2);
    const hasHypeWords = /\b(100%|guaranteed|rank\s*#?1|no\.?\s*1|assured|limited\s+seats|hurry)\b/i.test(text);
    return { ok: true, url, host: hostOf(url), title, text, chars: text.length, feeMentions, ratingMentions, hasHypeWords, subLinks };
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
  const baseStartedAt = Number(input?.startedAtMs) || t0;
  const phase = String(input?.phase || 'all');
  const sessionId = (input?.state && input.state.sessionId) || crypto.randomBytes(6).toString('hex');
  const pool = buildFastPool();

  const classExam = String(input?.classExam || '').trim();
  const rawPlaceName = String(input?.place?.name || '').trim();
  const placeName = normalizePlaceTypos(rawPlaceName) || rawPlaceName;
  const placeDetail = normalizePlaceTypos(String(input?.place?.detail || '').trim());
  const budget = Math.max(0, Math.round(Number(input?.budgetMonthly) || 0));
  const subjects = String(input?.subjects || '').trim();
  const notes = String(input?.notes || '').trim();

  const isServerless = !!process.env.VERCEL;
  const stIn = input?.state || {};
  const stats = {
    centresFound: stIn.centres?.length || 0,
    sitesSearched: stIn.stats?.sitesSearched || 0,
    sitesRead: stIn.pagesRead?.length || 0,
    aiCalls: stIn.stats?.aiCalls || 0,
  };
  const progress = (text) => emit({ t: 'progress', text: CLEAN_USER_TEXT(text), stats: { ...stats }, elapsedMs: Date.now() - baseStartedAt });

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

  const rules = 'You are FeeFit (Student Budget Coach). Honest-data rule: NEVER invent fees, Google ratings, pass rates, or centre names not present in the provided data. Mention a fee or rating ONLY when explicitly quoted from a read public page and mark it "unconfirmed public page". Return concise, structured output with zero fluff. Think like a sharp, practical senior mentor using your own gut and real evidence: first understand what truly matters to this exact student (their Anything-else notes outrank everything), then pick and rank the best options considering subject/exam fit, commute comfort (weather, air quality, terrain, transit), honest reviews vs marketing hype, and budget room. Never use the word "API" in any output text.';

  let state = null;

  /* ========================================================================
     PHASE 1: DISCOVER (resolve any Indian place + multi-source centre sweep)
     ======================================================================== */
  if (phase === 'discover' || phase === 'all') {
    emit({ t: 'start', sessionId, place: placeName, budget, classExam, subjects });
    progress(`Reading what you wrote — sizing up ${classExam || 'your goals'} near ${placeName} within ${fmtINR(budget)}/mo...`);

    const coords = await ensureCoords([placeName, placeDetail].filter(Boolean).join(' '), Number(input?.place?.lat), Number(input?.place?.lon), pool);
    if (cancelled()) return;
    const cityShort = (coords && coords.city) || placeName.split(',')[0].trim() || placeName;
    const cityAscii = asciiPlace(cityShort) || asciiPlace(placeName);
    const placeAscii = asciiPlace(placeName);

    const baseBrief = [
      `Class / Exam: ${classExam}`,
      `Location: ${placeName}`,
      `Exact spot (use this for distance and commute): ${placeDetail || '(not given — use the area above)'}`,
      `Exact coordinates: ${coords ? `${coords.lat}, ${coords.lon}` : '(not resolved)'}`,
      `Budget: ${fmtINR(budget)} / month`,
      `Subjects: ${subjects}`,
      `IMPORTANT STUDENT PREFERENCES (HIGH PRIORITY): ${notes}`,
    ].join('\n');

    const intuition = await analyzeBriefIntuition({ baseBrief, classExam, subjects, placeName: placeAscii, cityShort: cityAscii, budget, notes, aiCall });
    if (cancelled()) return;
    progress(intuition.gutThought);

    const discoverBudgetEnd = t0 + (isServerless ? 28000 : 50000);
    const earlyPages = [];
    const [climate, terrain, aqi, wiki, centresRaw, transitRaw] = await Promise.all([
      fetchClimate(coords),
      fetchTerrain(coords),
      fetchAirQuality(coords),
      fetchCityWiki(cityAscii !== placeAscii ? `${cityAscii}, ${placeAscii}` : cityAscii),
      (async () => {
        if (!coords) return { list: [], src: 'none' };
        const aiPromise = aiDiscoveryCentres({ placeName: placeAscii, cityShort: cityAscii, classExam, subjects, notes, coords, pool, timeoutMs: isServerless ? 10000 : 20000 })
          .catch(() => []);
        const webPromise = (async () => {
          try {
            const web = await discoverCentresOnWeb({
              placeName: placeAscii, cityShort: cityAscii, classExam, subjects,
              extraQueries: intuition.customQueries,
              coords, pool, deadline: Math.min(Date.now() + (isServerless ? 11000 : 15000), discoverBudgetEnd),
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
        if (combined.length < (isServerless ? 5 : 10) && Date.now() < discoverBudgetEnd - 2000) {
          const nomList = await nominatimCentres(coords, isServerless ? 2 : 5).catch(() => []);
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
    const centres = (centresRaw.list || []).filter((c) => {
      if (!(Number(c.distanceKm) <= MAX_TRAVEL_KM)) return false;
      if (!wantsCompetitiveAdult && offExamBrand.test(c.name)) return false;
      return true;
    });
    stats.centresFound = centres.length;

    const { stations, busCount } = transitRaw;
    const curW = climate?.current || null;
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
      title: centres.length ? `${centres.length} Coaching Options Within ${MAX_TRAVEL_KM} km` : (hadFarOnly ? `No Centres Within ${MAX_TRAVEL_KM} km` : 'Still Searching Nearby'),
      summary: centres.length
        ? trunc(`Closest: ${centres[0].name} (${fmtKm(centres[0].distanceKm)}), plus ${centres.slice(1, 5).map((c) => c.name).join(', ')}. Checking which ones genuinely match your subjects.`, 170)
        : hadFarOnly
          ? `Some centres exist farther out, though none mapped within ${MAX_TRAVEL_KM} km of ${cityAscii} for a sensible daily commute.`
          : `Initial map sweep was quiet around ${cityAscii} — digging deeper across directories & reviews for local classes.`,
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

    if (centres.length) {
      progress(`Spotted ${centres.length} coaching options around ${cityAscii} — starting deep research across websites, reviews, brochures & fee clues...`);
    } else {
      progress(`Running deep web discovery across directories & local tuition listings in ${cityAscii}...`);
    }

    const queryObjs = [
      ...intuition.customQueries.map((q) => ({ q: asciiPlace(q), centreName: '' })),
      { q: `${classExam} ${subjects} coaching classes ${placeAscii}`, centreName: '' },
      { q: `${classExam} ${subjects} coaching classes ${cityAscii}`, centreName: '' },
      { q: `best coaching classes near ${placeAscii} ${subjects} fees reviews`, centreName: '' },
      { q: `best tuition coaching institutes in ${cityAscii} ${subjects} fees`, centreName: '' },
      { q: `coaching classes ${cityAscii} justdial urbanpro sulekha`, centreName: '' },
      { q: `${cityAscii} ${classExam} coaching fee structure brochure pdf`, centreName: '' },
      { q: `${cityAscii} coaching reviews student feedback quora reddit`, centreName: '' },
      { q: `${cityAscii} weather rain traffic commute`, centreName: '' },
    ];
    centres.slice(0, 32).forEach((c) => {
      const cname = asciiPlace(c.name);
      queryObjs.push(
        { q: `"${cname}" ${cityAscii} coaching ${classExam} fees reviews`, centreName: c.name },
        { q: `"${cname}" ${cityAscii} tuition classes courses`, centreName: c.name },
      );
    });

    const seenUrl = [];
    const hostCounts = {};
    const pagesRead = [];
    const candidateUrls = [];
    const addUrl = (url, title, centreName = '') => {
      if (!url || seenUrl.includes(url) || BLOCKED_HOST.test(url)) return;
      if (/\.(docx?|pptx?|xlsx?|zip|mp4|jpg|png|webp)(\?|$)/i.test(url)) return;
      const h = hostOf(url);
      if ((hostCounts[h] || 0) >= 12) return;
      seenUrl.push(url);
      candidateUrls.push({ url, title: title || h, centreName, done: false });
    };
    centres.forEach((c) => {
      if (c.website && /^https?:\/\//.test(c.website)) addUrl(c.website, c.name + ' (official)', c.name);
    });
    earlyPages.forEach((p) => {
      if (p.url && !seenUrl.includes(p.url) && isRelevantPage(p, cityAscii, classExam, subjects)) {
        seenUrl.push(p.url);
        hostCounts[p.host] = (hostCounts[p.host] || 0) + 1;
        pagesRead.push({
          url: p.url, host: p.host, title: p.title,
          text: trunc(p.text, 1200), chars: p.chars,
          feeMentions: p.feeMentions || [], ratingMentions: p.ratingMentions || [],
          hasHypeWords: !!p.hasHypeWords, centreName: p.centreName || '',
        });
        if (!AGGREGATOR_HOST_RE.test(p.host)) {
          (p.subLinks || []).slice(0, 5).forEach((sl) => addUrl(sl.url, sl.title, p.centreName || ''));
        }
      }
    });
    stats.sitesRead = pagesRead.length;

    state = {
      sessionId,
      coords,
      cityShort,
      cityAscii,
      placeAscii,
      baseBrief,
      intuition,
      curW,
      climateDays,
      aqi,
      terrain,
      wiki,
      stations,
      busCount,
      centres,
      queryObjs,
      queryCursor: 0,
      candidateUrls,
      seenUrl,
      hostCounts,
      pagesRead,
      gutNotes: [intuition.gutThought],
      expansionWaves: 0,
      nextReportAt: Math.max(15, pagesRead.length + 15),
      interimCount: 0,
      stats,
    };

    if (phase === 'discover') {
      emit({ t: 'state', state });
      return;
    }
  } else {
    state = input?.state;
    if (!state) {
      emit({ t: 'error', message: 'Missing research state.' });
      return;
    }
  }

  /* ========================================================================
     PHASE 2: DEEP SWEEP (reads 100-300+ relevant pages, brochures & sublinks)
     ======================================================================== */
  if (phase === 'sweep' || phase === 'all') {
    const cityAscii = state.cityAscii;
    const placeAscii = state.placeAscii;
    const hostCounts = state.hostCounts || (state.hostCounts = {});
    const addUrl = (url, title, centreName = '') => {
      if (!url || state.seenUrl.includes(url) || BLOCKED_HOST.test(url)) return;
      if (/\.(docx?|pptx?|xlsx?|zip|mp4|jpg|png|webp)(\?|$)/i.test(url)) return;
      const h = hostOf(url);
      if ((hostCounts[h] || 0) >= 12) return;
      state.seenUrl.push(url);
      state.candidateUrls.push({ url, title: title || h, centreName, done: false });
    };

    const emitInterimReport = async () => {
      const n = state.pagesRead.length;
      if (!n || cancelled()) return;
      const snap = state.pagesRead.slice(-14);
      const feePages = state.pagesRead.filter((p) => p.feeMentions.length).length;
      const ratePages = state.pagesRead.filter((p) => p.ratingMentions.length).length;
      const lines = snap.map((p) => `- ${p.host}: ${trunc(p.title, 70)}${p.feeMentions.length ? ' | fee: ' + p.feeMentions.join(',') : ''}${p.ratingMentions.length ? ' | rating: ' + p.ratingMentions.join(',') : ''}`).join('\n');
      let summary = `Checked ${n} coaching & review pages so far — ${feePages} show fee clues and ${ratePages} show ratings.`;
      let thought = `Noticing clearer patterns across ${snap.slice(-2).map((p) => p.host).join(' & ')} around ${cityAscii}...`;
      try {
        const res = await aiCall('subagent', [
          { role: 'system', content: 'You are an intuitive student mentor sharing your live gut thoughts while reading real coaching pages. Return strict JSON only: {"thought":"1 casual first-person sentence of what caught your eye (max 22 words)","summary":"2 short plain-text sentences summarizing real clues from these pages (max 42 words)"}. Use ONLY given titles/notes. Never invent fees or ratings. Never use the word "API" or counters like "X/300".' },
          { role: 'user', content: `Student: ${classExam}, ${subjects}, near ${placeName}, budget ${fmtINR(budget)}/mo.\nFocus: ${state.intuition.focusNote}\nNewest relevant pages read:\n${lines}` },
        ], { maxTokens: 160, temperature: 0.35, timeoutMs: 9000 });
        const parsed = res && res.ok ? parseJsonLoose(res.text) : null;
        if (parsed?.thought) thought = CLEAN_USER_TEXT(parsed.thought);
        if (parsed?.summary) summary = trunc(CLEAN_USER_TEXT(parsed.summary), 220);
      } catch { /* keep fallback */ }
      progress(thought);
      state.interimCount = (state.interimCount || 0) + 1;
      state.gutNotes = state.gutNotes || [];
      state.gutNotes.push(CLEAN_USER_TEXT(thought) + ' — ' + trunc(CLEAN_USER_TEXT(summary), 160));
      emit({
        t: 'card', id: 'interim_' + state.interimCount, tag: 'AI GUT NOTE',
        title: `Patterns across ${n} pages`,
        summary,
        bullets: snap.slice(-3).map((p) => `${p.host}: ${trunc(p.title, 48)}`),
        source: 'Deep reading',
      });
    };

    const roundStart = Date.now();
    const roundDeadline = phase === 'sweep'
      ? roundStart + (isServerless ? 22000 : 38000)
      : roundStart + (isServerless ? 12000 : 120000);

    const drainReads = async (maxAttempts) => {
      let spent = 0;
      while (spent < maxAttempts && state.pagesRead.length < MAX_READ_TARGET && Date.now() < roundDeadline) {
        if (cancelled()) return;
        const batch = state.candidateUrls.filter((c) => !c.done).slice(0, 12);
        if (!batch.length) break;
        batch.forEach((c) => { c.done = true; });
        spent += batch.length;
        const pageTimeout = Math.min(5500, Math.max(1500, roundDeadline - Date.now()));
        const fetched = await Promise.all(batch.map((c) => readPage(c.url, pageTimeout).then((p) => ({ ...p, centreName: c.centreName }))));
        fetched.forEach((p) => {
          if (state.pagesRead.length < MAX_READ_TARGET && isRelevantPage(p, cityAscii, classExam, subjects)) {
            if ((hostCounts[p.host] || 0) >= 12) return;
            hostCounts[p.host] = (hostCounts[p.host] || 0) + 1;
            state.pagesRead.push({
              url: p.url, host: p.host, title: p.title,
              text: trunc(p.text, 1200), chars: p.chars,
              feeMentions: p.feeMentions || [], ratingMentions: p.ratingMentions || [],
              hasHypeWords: !!p.hasHypeWords, centreName: p.centreName || '',
            });
            stats.sitesRead = state.pagesRead.length;
            if (!AGGREGATOR_HOST_RE.test(p.host)) {
              (p.subLinks || []).slice(0, 5).forEach((sl) => addUrl(sl.url, sl.title, p.centreName || ''));
            }
          }
        });
        if (state.pagesRead.length >= state.nextReportAt && !cancelled() && Date.now() < roundDeadline - 4000) {
          await emitInterimReport();
          state.nextReportAt = state.pagesRead.length + 18;
        }
      }
    };

    const gutLines = [
      `Sweeping real coaching websites, brochures & local directory reviews in ${cityAscii}...`,
      `Checking course pages and faculty notes for ${subjects || classExam}...`,
      `Exploring internal fee & batch schedule sub-pages so nothing gets overlooked...`,
      `Cross-checking smaller neighbourhood classes alongside major coaching institutes...`,
      `Reading student forum feedback and review threads for honest ground reality...`,
    ];

    let sweepBatchIdx = 0;
    while (state.queryCursor < state.queryObjs.length && state.pagesRead.length < MAX_READ_TARGET && Date.now() < roundDeadline) {
      if (cancelled()) return;
      const batchQ = state.queryObjs.slice(state.queryCursor, state.queryCursor + 5);
      state.queryCursor += batchQ.length;
      if (sweepBatchIdx % 2 === 0) {
        progress(gutLines[(Math.floor(state.queryCursor / 5) + sweepBatchIdx) % gutLines.length]);
      }
      sweepBatchIdx++;
      const resultsArr = await Promise.all(batchQ.map((x) => searchWeb(x.q)));
      stats.sitesSearched += batchQ.length;
      resultsArr.forEach((list, k) => {
        list.forEach((r) => addUrl(r.url, r.title, batchQ[k].centreName));
      });
      await drainReads(24);
    }

    // Drain harvested sub-pages & brochures while time remains
    while (state.pagesRead.length < MAX_READ_TARGET && state.candidateUrls.some((c) => !c.done) && Date.now() < roundDeadline) {
      if (cancelled()) return;
      progress(`Reading deeper into coaching sub-pages & brochures (${state.pagesRead.length} checked so far)...`);
      await drainReads(24);
    }

    // Secondary discovery from newly read general pages (if time remains in this round)
    if (pool.length && state.pagesRead.length && !cancelled() && (!isServerless || Date.now() < roundStart + 28000)) {
      const generalDigest = state.pagesRead
        .filter((p) => !p.centreName)
        .slice(-12)
        .map((p) => `--- ${p.title} (${p.host})\n${trunc(String(p.text || '').replace(/\s+/g, ' '), 1100)}`)
        .join('\n');
      if (generalDigest && state.coords) {
        const extraRes = await aiCall('subagent', [
          { role: 'system', content: 'Extract any specific coaching/tuition centre names in the provided text that fit the student and city. Return strict JSON only: {"centres":[{"name":"exact name","area":"locality if mentioned"}]}. Max 18. Never invent names.' },
          { role: 'user', content: `Student: ${classExam}, ${subjects}, near ${placeAscii} (${cityAscii}).\nPages:\n${generalDigest}` },
        ], { maxTokens: 600, temperature: 0.2, timeoutMs: 6000 }).catch(() => null);
        const extraParsed = extraRes && extraRes.ok ? parseJsonLoose(extraRes.text) : null;
        const extraCands = Array.isArray(extraParsed?.centres) ? extraParsed.centres : [];
        if (extraCands.length) {
          const extraGeo = await geocodeNamedCentres(extraCands, {
            cityShort: cityAscii,
            coords: state.coords,
            existingNames: state.centres.map((c) => c.name),
            deadline: Date.now() + 5000,
            limit: 6,
          }).catch(() => []);
          if (extraGeo.length) {
            state.centres = mergeCentres([state.centres, extraGeo]);
            stats.centresFound = state.centres.length;
            extraGeo.forEach((nc) => {
              state.queryObjs.push({ q: `"${asciiPlace(nc.name)}" ${cityAscii} coaching fees reviews`, centreName: nc.name });
            });
          }
        }
      }
    }

    // Follow-up deep query wave: if initial queries are exhausted before deep target, let AI spin up next-wave queries
    // covering nearby neighbourhoods, PDF fee brochures, scholarship tests, and student review threads.
    if (
      state.pagesRead.length < 220 &&
      state.queryCursor >= state.queryObjs.length &&
      !state.candidateUrls.some((c) => !c.done) &&
      (state.expansionWaves || 0) < 3 &&
      (!isServerless || Date.now() < roundStart + 34000) &&
      !cancelled()
    ) {
      state.expansionWaves = (state.expansionWaves || 0) + 1;
      progress(`Expanding search into neighbouring areas, fee brochures & student reviews around ${cityAscii}...`);
      const knownList = state.centres.slice(0, 15).map((c) => c.name).join(', ');
      let nextQueries = [
        `${cityAscii} ${classExam} coaching fees brochure pdf`,
        `${placeAscii} nearby tuition teachers ${subjects}`,
        `${cityAscii} ${subjects} coaching student reviews`,
        `affordable coaching classes ${cityAscii} ${classExam}`,
        `${cityAscii} coaching scholarship admission test fees`,
      ];
      if (pool.length) {
        const expRes = await aiCall('subagent', [
          { role: 'system', content: 'Generate 10 fresh, hyper-targeted web search queries to find more local coaching classes, fee brochures/PDFs, batch schedules, and honest student reviews in the target Indian city. Return strict JSON only: {"queries":["query 1","query 2",...]}.' },
          { role: 'user', content: `City: ${cityAscii}, Spot: ${placeAscii}, Exam: ${classExam}, Subjects: ${subjects}, Notes: ${notes}, Already found centres: ${knownList}` },
        ], { maxTokens: 450, temperature: 0.4, timeoutMs: 6000 }).catch(() => null);
        const expParsed = expRes && expRes.ok ? parseJsonLoose(expRes.text) : null;
        if (Array.isArray(expParsed?.queries) && expParsed.queries.length) {
          nextQueries = expParsed.queries.map((q) => asciiPlace(String(q || '').trim())).filter(Boolean).slice(0, 12);
        }
      }
      const existingQ = new Set(state.queryObjs.map((x) => x.q.toLowerCase()));
      nextQueries.forEach((q) => {
        if (q && !existingQ.has(q.toLowerCase())) {
          existingQ.add(q.toLowerCase());
          state.queryObjs.push({ q, centreName: '' });
        }
      });
    }

    state.stats = { ...stats };
    const hasMoreWork = state.pagesRead.length < MAX_READ_TARGET &&
      (state.queryCursor < state.queryObjs.length || state.candidateUrls.some((c) => !c.done));

    if (phase === 'sweep') {
      emit({ t: 'state', state, doneSweeping: !hasMoreWork });
      return;
    }
  }

  /* ========================================================================
     PHASE 3: DEEP CROSS-EXAMINATION & LEADER AI GUT SYNTHESIS
     ======================================================================== */
  const { coords, cityShort, cityAscii, baseBrief, intuition, curW, climateDays, aqi, terrain, wiki, stations, busCount } = state;
  let centres = state.centres || [];
  const pagesRead = state.pagesRead || [];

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
    title: `Read ${pagesRead.length} Relevant Pages`,
    summary: `Deep-read coaching pages, brochures, reviews & fee mentions across ${cityAscii}. Found ${pagesRead.filter((p) => p.feeMentions.length).length} pages mentioning ₹ fees (unconfirmed — verify directly).`,
    bullets: pagesRead.slice(0, 3).map((p) => `${p.host}: ${trunc(p.title, 48)}`),
    source: `${pagesRead.length} pages read`,
  });
  if (cancelled()) return;

  progress(`Weighing all ${centres.length} local options against your subjects, notes, daily commute & weather...`);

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

  progress(`Trusting the evidence and trusting my gut to narrow down the Top 5 for you...`);
  const webContextPages = pagesRead.filter((p) => !p.centreName && /weather|temperature|rain|monsoon|traffic|road|climate|forecast/i.test(p.title + ' ' + p.url));
  const webContext = webContextPages.slice(0, 4).map((p) => `${p.host}: ${trunc(String(p.text || '').replace(/\s+/g, ' '), 220)}`).join(' | ') || 'none found on read pages';

  const candidatesForAi = scoredCentres.slice(0, 28);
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
  let gutSummary = '';
  let skepticNote = '';
  let askQuestions = [];
  if (pool.length && candidatesForAi.length) {
    const parallelSub = [];
    if (pagesRead.length > 0) {
      progress('Running Evidence Analyst & Skeptic AI in parallel across all read pages...');
      const evidenceDigest = candidatesForAi.slice(0, 18).map((c, i) => {
        const rel = pagesRead.filter((p) => p.centreName && sameCentreName(p.centreName, c.name)).slice(0, 3)
          .map((p) => `${p.host}: ${trunc(String(p.text || '').replace(/\s+/g, ' '), 300)}`).join(' | ');
        return `${i + 1}. ${c.name} | fees seen: ${c.feeMentions.join(',') || 'none'} | ratings seen: ${c.ratingMentions.join(',') || 'none'} | hype: ${c.hypeFlag} | pages: ${rel || 'none'}`;
      }).join('\n');
      parallelSub.push(
        aiCall('subagent', [
          { role: 'system', content: 'You are an Evidence Analyst for FeeFit. Extract ONLY facts/pros/cons actually present in the provided snippets. Return strict JSON only: {"evidence":[{"name":"exact centre name","pros":["short evidence fact"],"cons":["short evidence fact"]}]}. Never invent fees or ratings.' },
          { role: 'user', content: `${baseBrief}\nExtract pros/cons evidence per centre from these read-page snippets:\n${evidenceDigest}` },
        ], { maxTokens: 1100, temperature: 0.2, timeoutMs: isServerless ? 14000 : 25000 }).catch(() => null)
      );
      parallelSub.push(
        aiCall('subagent', [
          { role: 'system', content: 'You are the Skeptic / Devil\'s Advocate AI for FeeFit. Spot hidden traps (hidden GST/books, budget squeeze, commute strain in current weather/AQI, vague fee pages) and write 4 razor-sharp questions the student must ask before paying a rupee. Return strict JSON only: {"skepticNote":"1-2 crisp warning sentences grounded in the student\'s budget, commute & weather","questions":["Q1?","Q2?","Q3?","Q4?"]}. Never use the word "API".' },
          { role: 'user', content: `${digest}` },
        ], { maxTokens: 450, temperature: 0.3, timeoutMs: isServerless ? 12000 : 20000 }).catch(() => null)
      );
    }

    if (parallelSub.length) {
      const [subRes, skepRes] = await Promise.all(parallelSub);
      const subParsed = subRes && subRes.ok ? parseJsonLoose(subRes.text) : null;
      if (subParsed && Array.isArray(subParsed.evidence)) subagentEvidence = subParsed.evidence;
      const skepParsed = skepRes && skepRes.ok ? parseJsonLoose(skepRes.text) : null;
      if (skepParsed) {
        if (skepParsed.skepticNote) skepticNote = CLEAN_USER_TEXT(skepParsed.skepticNote);
        if (Array.isArray(skepParsed.questions)) askQuestions = skepParsed.questions.map((q) => CLEAN_USER_TEXT(q)).filter(Boolean).slice(0, 4);
      }
    }

    progress('Synthesizing Lead AI gut verdict, pros/cons & Top 5 ranking...');
    const r = await aiCall('leader', [
      { role: 'system', content: rules + ' Return STRICT JSON only.' },
      { role: 'user', content: `${digest}${subagentEvidence ? `\n\nSubagent evidence notes:\n${JSON.stringify(subagentEvidence).slice(0, 6000)}` : ''}${skepticNote ? `\n\nSkeptic AI warning: ${skepticNote}` : ''}\n\nCRITICAL EXAM CHECK: Only pick institutes that ACTUALLY teach ${classExam} (${subjects}). Reject any centre meant for a completely different exam (e.g., never pick MBA/CAT/CLAT/UPSC/GATE-only institutes for Class 10-12/JEE/NEET). Using your own judgment and gut grounded in the evidence above, CHOOSE and RANK the best 5 centres from the candidate list. Weigh: (1) exact match for ${classExam} (${subjects}) and the student's Anything-else notes, (2) genuine review signals + LOW marketing hype, (3) distance and monthly travel cost vs ${fmtINR(budget)} budget, (4) weather/air/terrain/transit ease. Never mention "API". Return JSON with this exact shape:\n{"gutSummary":"1-2 crisp mentor sentences explaining your ranking instinct and trade-offs","skepticNote":"1 crisp caution before paying any deposit","questions":["sharp question 1","question 2","question 3","question 4"],"top5":[{"name":"exact centre name from candidate list","badge":"2-word label like Best Fit or Closest Walk or Budget Pick","why":"1 crisp sentence why your gut & evidence pick it for this student","how":"1 crisp sentence best road/transit mode given weather & terrain","when":"1 crisp sentence best batch timing given weather/air/notes","where":"1 crisp sentence area/contact check","hype":"low/medium note grounded in data","pros":["short pro 1"],"cons":["short caution 1"]}],"angles":[{"q":"Why this Top 5?","a":"short <=24 words"},{"q":"How to commute?","a":"..."},{"q":"When to attend?","a":"..."},{"q":"Where to verify?","a":"..."}]}` },
    ], { maxTokens: 1700, temperature: 0.25, timeoutMs: isServerless ? 22000 : 45000 });
    const parsed = r.ok ? parseJsonLoose(r.text) : null;
    if (parsed) {
      if (Array.isArray(parsed.top5)) aiTop5Notes = parsed.top5;
      if (Array.isArray(parsed.angles)) keyAngles = parsed.angles.slice(0, 4);
      if (parsed.gutSummary) {
        gutSummary = CLEAN_USER_TEXT(parsed.gutSummary);
        progress(gutSummary);
      }
      if (!skepticNote && parsed.skepticNote) skepticNote = CLEAN_USER_TEXT(parsed.skepticNote);
      if (!askQuestions.length && Array.isArray(parsed.questions)) {
        askQuestions = parsed.questions.map((q) => CLEAN_USER_TEXT(q)).filter(Boolean).slice(0, 4);
      }
    }
  }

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

  const top5 = chosenTop5.map(({ centre: c, note }, idx) => {
    const subMatch = Array.isArray(subagentEvidence)
      ? subagentEvidence.find((e) => e?.name && sameCentreName(e.name, c.name))
      : null;
    const pros = [...new Set([...(Array.isArray(note.pros) ? note.pros : []), ...(Array.isArray(subMatch?.pros) ? subMatch.pros : [])])].map(CLEAN_USER_TEXT).filter(Boolean).slice(0, 3);
    const cons = [...new Set([...(Array.isArray(note.cons) ? note.cons : []), ...(Array.isArray(subMatch?.cons) ? subMatch.cons : [])])].map(CLEAN_USER_TEXT).filter(Boolean).slice(0, 3);
    return {
      rank: idx + 1,
      ...c,
      badge: CLEAN_USER_TEXT(note.badge) || (idx === 0 ? 'Top Pick' : c.distanceKm <= 1.2 ? 'Closest Walk' : 'Option #' + (idx + 1)),
      pros,
      cons,
      why: CLEAN_USER_TEXT(note.why) || `Fits ${classExam || 'your goal'} within ${fmtKm(c.distanceKm)} against your enquiry notes.`,
      how: CLEAN_USER_TEXT(note.how) || (c.distanceKm <= 1.8 ? `Walkable (${fmtKm(c.distanceKm)}) or ~${fmtINR(c.travel.bus)}/mo bus.` : `Bus (~${fmtINR(c.travel.bus)}/mo) or shared auto (~${fmtINR(c.travel.sharedAuto)}/mo).`),
      when: CLEAN_USER_TEXT(note.when) || (curW && curW.temperature_2m >= 31 ? 'Prefer early morning or evening batches to beat heat.' : 'Match batch timing directly to your note and traffic.'),
      where: CLEAN_USER_TEXT(note.where) || (c.address || 'Verify exact branch floor & demo room before enrolling.'),
      hypeNote: CLEAN_USER_TEXT(note.hype) || c.hypeFlag,
    };
  });

  if (!gutSummary && top5.length) {
    gutSummary = `With ${fmtINR(budget)}/mo near ${cityAscii}, ${top5[0].name} (${fmtKm(top5[0].distanceKm)}) balances commute cost and ${classExam || 'subject'} fit best — always get the all-in fee on paper first.`;
  }
  if (!skepticNote) {
    skepticNote = `Watch out for hidden GST, module fees, or full-year lump-sum pressure that pushes total spend past your ${fmtINR(budget)}/mo cap.`;
  }
  if (!askQuestions.length) {
    askQuestions = [
      `Does the monthly fee include GST, study material, and test series?`,
      `Can I attend 2 demo classes in the morning/evening batch before paying?`,
      `What is the exact batch size and refund policy if I leave in 15 days?`,
      `Will I get an official printed fee receipt with the centre name?`,
    ];
  }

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
      ? `Picked Top ${top5.length} centres from ${centres.length} local options after reading ${pagesRead.length} relevant pages, weather, terrain & travel cost. Open View Result!`
      : 'Open Result for the full visual breakdown & sources.',
    bullets: top5.slice(0, 3).map((c) => `#${c.rank} ${c.name} · ${fmtKm(c.distanceKm)}`),
    source: 'Ready',
  });

  const elapsedMs = Date.now() - baseStartedAt;
  emit({
    t: 'result',
    dossier: {
      enquiry: { classExam, placeName, placeDetail, budget, subjects, notes, userAns1: '', placeCoords: coords },
      climate: curW ? { temp: Math.round(curW.temperature_2m), feels: Math.round(curW.apparent_temperature), humidity: curW.relative_humidity_2m, wind: curW.wind_speed_10m, days: climateDays } : null,
      aqi,
      terrain,
      wiki,
      centresTotal: centres.length,
      stations,
      busCount,
      travelRef: refTravel,
      safeFeeRoom,
      gutSummary,
      skepticNote,
      askQuestions,
      gutNotes: state.gutNotes || [],
      top5,
      keyAngles,
      pagesRead: pagesRead.map((p) => ({ title: p.title, url: p.url, host: p.host, feeMentions: p.feeMentions, ratingMentions: p.ratingMentions, hasHypeWords: p.hasHypeWords, centreName: p.centreName })),
      stats,
      elapsedMs,
    },
  });
  emit({ t: 'done', elapsedMs, stats });
}
