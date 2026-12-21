// FeeFit deep research searcher — real web work, real time.
//
// For each coaching centre this engine:
//   1. searches the live web (public SearXNG instances),
//   2. fetches and reads real public pages (centre website + top search results),
//   3. asks several AI models to read the page text and extract fee / course facts,
//   4. checks every quoted fee against the exact page text shown to the AI,
//   5. runs several AI analysts with different lenses in parallel,
//   6. asks one lead AI to write a report and a different AI to fact-check it.
//
// There is no fake timer and no invented data. The run takes as long as the
// real searches, page reads and model calls take. Keys come from .env or the
// process environment and are never sent to the browser.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv() {
  const env = { ...process.env };
  try {
    const raw = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env file: use process env only */ }
  return env;
}
export const ENV = loadEnv();
export { callWithFallback, parseJsonLoose, normText };

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_CENTRES = 10;
const MAX_CENTRE_TOKENS = 2200;   // page text shown to an AI per source
const MAX_DIGEST_CHARS = 9000;

/* ---------- AI provider pool (env keys only, never exposed) ---------- */
function buildPool() {
  const p = [];
  const add = (provider, model, base, key) => { if (key) p.push({ provider, model, base, key }); };
  // Fastest verified HTTP 200 providers first (prevents Vercel 60s timeouts)
  add('Groq', 'qwen/qwen3.8-27b', 'https://api.groq.com/openai/v1', ENV.GROQ_API_KEY);
  add('Gemini', 'gemini-flash-lite-latest', 'https://generativelanguage.googleapis.com/v1beta/openai', ENV.GEMINI_API_KEY);
  add('TokenHarbor', 'deepseek-v4.1-flash:free', 'https://tokenharbor.ai/v1', ENV.TOKENHARBOR_API_KEY);
  add('Groq', 'allam-2-7b', 'https://api.groq.com/openai/v1', ENV.GROQ_API_KEY);
  add('TokenHarbor', 'mimo-v2.6-flash:free', 'https://tokenharbor.ai/v1', ENV.TOKENHARBOR_API_KEY);
  add('TokenHarbor', 'deepseek-v4-flash:free', 'https://tokenharbor.ai/v1', ENV.TOKENHARBOR_API_KEY);
  add('TokenHarbor', 'mimo-v2.5:free', 'https://tokenharbor.ai/v1', ENV.TOKENHARBOR_API_KEY);
  add('Nvidia', 'qwen/qwen4-35b-a3b', 'https://integrate.api.nvidia.com/v1', ENV.NVIDIA_API_KEY);
  add('OpenRouter', 'openrouter/free', 'https://openrouter.ai/api/v1', ENV.OPENROUTER_API_KEY);
  add('TokenRouter', 'deepseek/deepseek-v4.1-flash-1214-free', 'https://api.tokenrouter.com/v1', ENV.TOKENROUTER_API_KEY);
  add('Nvidia', 'qwen/qwen4-35b-a3b', 'https://integrate.api.nvidia.com/v1', ENV.NVIDIA_API_KEY_2);
  return p;
}
export function providerSummary() {
  const pool = buildPool();
  return {
    configured: pool.length > 0,
    count: pool.length,
    providers: pool.map((x) => ({ provider: x.provider, model: x.model })),
    webSearch: 'SearXNG public instances',
  };
}

// Per-provider transient failure cooldown so dead/rate-limited slots don't stall every call
const slotCooldownUntil = new Map();
function slotKey(pick) { return `${pick.provider}|${pick.model}|${String(pick.key || '').slice(-6)}`; }

async function callOne(pick, messages, opts = {}) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 25000);
  const reqTokens = pick.provider === 'Nvidia'
    ? Math.max(opts.maxTokens || 650, 1000)
    : (opts.maxTokens || 650);
  try {
    const r = await fetch(pick.base.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + pick.key },
      body: JSON.stringify({
        model: pick.model,
        messages,
        max_tokens: reqTokens,
        temperature: typeof opts.temperature === 'number' ? opts.temperature : 0.2,
      }),
      signal: ctrl.signal,
    });
    const raw = await r.text();
    let j = null;
    try { j = JSON.parse(raw); } catch { /* not json */ }
    if (!r.ok) {
      const msg = (j && j.error && (j.error.message || j.error)) || raw.slice(0, 100);
      if (r.status === 401 || r.status === 402 || r.status === 404) {
        slotCooldownUntil.set(slotKey(pick), Date.now() + 600000);
      } else if (r.status === 429) {
        slotCooldownUntil.set(slotKey(pick), Date.now() + 120000);
      }
      return { ok: false, status: r.status, ms: Date.now() - t0, error: 'HTTP ' + r.status + ' ' + String(msg).slice(0, 90) };
    }
    const msgObj = j && j.choices && j.choices[0] && j.choices[0].message;
    let text = msgObj && msgObj.content;
    if (Array.isArray(text)) text = text.map((x) => x.text || '').join('');
    text = String(text || '').trim();
    if (!text && msgObj && msgObj.reasoning_content) {
      const recovered = parseJsonLoose(msgObj.reasoning_content);
      if (recovered) text = JSON.stringify(recovered);
    }
    if (!text) {
      slotCooldownUntil.set(slotKey(pick), Date.now() + 25000);
      return { ok: false, ms: Date.now() - t0, error: 'empty reply' };
    }
    return { ok: true, text, ms: Date.now() - t0, provider: pick.provider, model: pick.model };
  } catch (e) {
    slotCooldownUntil.set(slotKey(pick), Date.now() + 20000);
    return { ok: false, ms: Date.now() - t0, error: e && e.name === 'AbortError' ? 'timeout' : String(e && e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

async function callWithFallback(pool, startIndex, messages, opts = {}) {
  const now = Date.now();
  const order = [];
  for (let i = 0; i < pool.length; i++) order.push((startIndex + i) % pool.length);
  const fresh = order.filter((idx) => (slotCooldownUntil.get(slotKey(pool[idx])) || 0) <= now);
  const candidates = (fresh.length ? fresh : order).slice(0, Math.min(6, order.length));
  const perCallTimeout = Math.min(opts.timeoutMs || 15000, process.env.VERCEL ? 9000 : 20000);
  for (const idx of candidates) {
    const pick = pool[idx];
    if (!pick) continue;
    const res = await callOne(pick, messages, { ...opts, timeoutMs: perCallTimeout });
    if (res.ok) return { ...res, idx };
  }
  return { ok: false, ms: 0, error: 'all models failed' };
}

/* ---------- small text helpers ---------- */
function decodeHtml(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}
function stripTags(s) {
  return decodeHtml(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}
function normText(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9₹ ]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function parseJsonLoose(text) {
  let t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a === -1 || b <= a) return null;
  const s = t.slice(a, b + 1);
  try { return JSON.parse(s); } catch { /* try repair */ }
  try { return JSON.parse(s.replace(/,\s*([}\]])/g, '$1')); } catch { return null; }
}
function nameTokens(name) {
  return String(name || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
}

/* ---------- live web search (SearXNG public instances, with fallback) ---------- */
const SEARX = [
  'https://paulgo.io',
  'https://searxng.world',
  'https://searx.dresden.network',
  'https://search.rhscz.eu',
  'https://etsi.me',
];
let searxCursor = 0;
const BLOCKED_HOST = /(facebook\.com|instagram\.com|twitter\.com|x\.com|linkedin\.com|youtube\.com|youtu\.be|pinterest\.|tiktok\.com|reddit\.com|quora\.com|justdial\.com|sulekha\.com|indiamart\.com|glassdoor\.|amazon\.|flipkart\.|play\.google\.com|apps\.apple\.com|google\.com|goo\.gl|wikipedia\.org|wikimedia\.org|olm\.|duckduckgo\.com|bing\.com|searx|paulgo\.io|dresden\.network|rhscz\.eu|etsi\.me)/i;

function parseSearx(html) {
  const out = [];
  const arts = html.match(/<article[^>]*class="[^"]*result[^"]*"[\s\S]*?<\/article>/g) || [];
  for (const a of arts) {
    const links = [...a.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)];
    let url = '', title = '';
    for (const l of links) {
      const href = decodeHtml(l[1]);
      if (!/^https?:\/\//.test(href)) continue;
      const txt = stripTags(l[2]);
      if (txt.length > 2) { url = href; title = txt; break; }
    }
    if (!url) {
      for (const l of links) {
        const href = decodeHtml(l[1]);
        if (/^https?:\/\//.test(href)) { url = href; break; }
      }
    }
    if (!url) continue;
    const h3 = a.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
    const t = h3 ? stripTags(h3[1]) : title;
    const sn = a.match(/<p[^>]*class="[^"]*(?:snippet|content)[^"]*"[^>]*>([\s\S]*?)<\/p>/);
    const snippet = sn ? stripTags(sn[1]).slice(0, 320) : '';
    out.push({ title: (t || hostOf(url)).slice(0, 140), url, snippet, host: hostOf(url) });
    if (out.length >= 8) break;
  }
  const seen = {};
  return out.filter((r) => (seen[r.url] ? false : (seen[r.url] = 1)));
}

async function webSearch(query) {
  const start = searxCursor++ % SEARX.length;
  for (let k = 0; k < Math.min(3, SEARX.length); k++) {
    const base = SEARX[(start + k) % SEARX.length];
    try {
      const r = await fetch(base + '/search?q=' + encodeURIComponent(query), {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.8' },
        signal: AbortSignal.timeout(14000),
      });
      if (!r.ok) continue;
      const html = await r.text();
      const results = parseSearx(html);
      if (results.length) return { ok: true, engine: hostOf(base), results };
    } catch { /* try next instance */ }
  }
  return { ok: false, engine: '', results: [] };
}

/* ---------- real page fetch + readable text ---------- */
async function fetchPage(url) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'Accept-Language': 'en-IN,en;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return { ok: false, url, error: 'HTTP ' + r.status, ms: Date.now() - t0 };
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    if (!/text\/html|application\/xhtml|text\/plain/.test(ct)) {
      return { ok: false, url, error: 'not a web page (' + (ct.split(';')[0] || 'unknown') + ')', ms: Date.now() - t0 };
    }
    const raw = (await r.text()).slice(0, 900000);
    const html = raw;
    const title = stripTags((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').slice(0, 140);
    // internal links (for fee / admission / contact sub-pages)
    const links = [];
    for (const m of html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]{0,160}?)<\/a>/gi)) {
      const href = decodeHtml(m[1]);
      const txt = stripTags(m[2]);
      try {
        const abs = new URL(href, r.url || url).toString();
        if (!/^https?:/.test(abs)) continue;
        if (hostOf(abs) !== hostOf(r.url || url)) continue;
        links.push({ url: abs.split('#')[0], text: txt });
      } catch { /* bad link */ }
    }
    const bodyMatch = html.match(/<main[\s\S]*?<\/main>/i) || html.match(/<body[\s\S]*?<\/body>/i);
    let chunk = bodyMatch ? bodyMatch[0] : html;
    chunk = chunk.replace(/<(script|style|noscript|svg|template|iframe|nav|footer|header)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
    const text = stripTags(chunk);
    return { ok: true, url: r.url || url, sourceUrl: url, title, text: text.slice(0, 14000), chars: text.length, links, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, url, error: e && e.name === 'AbortError' ? 'timeout' : String(e && e.message || e), ms: Date.now() - t0 };
  }
}

function pickResultUrls(centre, searchResults) {
  const tokens = nameTokens(centre.name);
  const siteHost = centre.website ? hostOf(normaliseUrl(centre.website)) : '';
  const scored = [];
  for (const r of searchResults) {
    if (!r.url || BLOCKED_HOST.test(r.url)) continue;
    if (/\.(pdf|docx?|pptx?|xlsx?)(\?|$)/i.test(r.url)) continue;
    const hay = (r.title + ' ' + r.snippet + ' ' + r.host).toLowerCase();
    let score = 0;
    if (siteHost && r.host === siteHost) score += 6;
    if (tokens.some((t) => hay.includes(t))) score += 3;
    if (/fee|fees|admission|charges|structure|course|batch|contact/i.test(hay)) score += 2;
    scored.push({ ...r, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 3);
}
function normaliseUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  return /^https?:\/\//i.test(u) ? u : 'https://' + u;
}
function pickSubLinks(page, limit) {
  const re = /fee|fees|admission|charges|structure|course|batch|contact|enquir|about|program|class/i;
  const seen = {};
  const out = [];
  for (const l of page.links || []) {
    if (l.url === page.url || seen[l.url]) continue;
    if (!re.test(l.url + ' ' + l.text)) continue;
    if (/\.(pdf|jpg|jpeg|png|webp|gif|zip|mp4)(\?|$)/i.test(l.url)) continue;
    seen[l.url] = 1;
    out.push(l.url);
    if (out.length >= limit) break;
  }
  return out;
}

/* ---------- per-centre web research (search + page reads) ---------- */
async function researchCentre(centre, place, emit, ctx) {
  const nodeId = 'web:' + centre.id;
  const t0 = Date.now();
  emit({ t: 'node', id: nodeId, group: 'web', title: 'Web: ' + centre.name, sub: 'searching the web…', status: 'start' });
  const stats = { searches: 0, searchFailures: 0, pages: 0, pagesFailed: 0 };
  const city = String(place.name || '').replace(/^Your location$/i, '').trim();
  const q1 = (centre.name + ' ' + city + ' fees').trim();
  let search = await webSearch(q1);
  stats.searches++;
  if (!search.results.length) {
    stats.searchFailures++;
    search = await webSearch((centre.name + ' ' + city + ' coaching').trim());
    stats.searches++;
    if (search.results.length) stats.searchFailures--;
  }
  const sources = [];
  const fetched = [];
  const seenUrls = {};

  // 1) centre website from OpenStreetMap (home page + fee/admission/contact sub-pages)
  if (centre.website) {
    const homeUrl = normaliseUrl(centre.website);
    if (!seenUrls[homeUrl]) {
      seenUrls[homeUrl] = 1;
      const home = await fetchPage(homeUrl);
      if (home.ok && home.chars > 120) {
        stats.pages++;
        fetched.push(home);
        for (const sub of pickSubLinks(home, 2)) {
          if (seenUrls[sub]) continue;
          seenUrls[sub] = 1;
          const p = await fetchPage(sub);
          if (p.ok && p.chars > 120) { stats.pages++; fetched.push(p); } else stats.pagesFailed++;
        }
      } else stats.pagesFailed++;
    }
  }

  // 2) top scored search results (real pages)
  for (const r of pickResultUrls(centre, search.results)) {
    if (fetched.length >= 4) break;
    const u = r.url;
    if (seenUrls[u]) continue;
    seenUrls[u] = 1;
    const p = await fetchPage(u);
    if (p.ok && p.chars > 120) { stats.pages++; fetched.push(p); } else { stats.pagesFailed++; }
  }

  // 3) build evidence sources: real pages first (each with excerpt shown to AI), then search snippets
  let sid = 0;
  for (const p of fetched.slice(0, 4)) {
    sid++;
    sources.push({
      id: 'S' + sid, kind: 'page', title: p.title || hostOf(p.url), url: p.url,
      chars: p.chars, excerpt: p.text.slice(0, MAX_CENTRE_TOKENS),
    });
  }
  if (sources.length < 3) {
    for (const r of search.results.slice(0, 4)) {
      if (BLOCKED_HOST.test(r.url) || !r.snippet) continue;
      if (sources.some((s) => s.url === r.url)) continue;
      sid++;
      sources.push({
        id: 'S' + sid, kind: 'snippet', title: r.title || hostOf(r.url), url: r.url,
        chars: r.snippet.length, excerpt: r.snippet,
      });
      if (sources.length >= 4) break;
    }
  }
  const ms = Date.now() - t0;
  const detail = sources.length
    ? stats.pages + (stats.pages === 1 ? ' page' : ' pages') + ' read · ' + sources.length + (sources.length === 1 ? ' source' : ' sources') + (search.engine ? ' · search: ' + search.engine : '')
    : 'no public page or result found';
  emit({ t: 'node', id: nodeId, group: 'web', title: 'Web: ' + centre.name, sub: detail, status: 'done', ms });
  emit({
    t: 'centre-web', centreId: centre.id, name: centre.name, engine: search.engine,
    sources: sources.map((s) => ({ id: s.id, kind: s.kind, title: s.title, url: s.url, chars: s.chars })),
    webMs: ms, stats,
  });
  if (ctx.cancelled()) return { skipped: true, stats };
  return { sources, stats, ms, engine: search.engine };
}

/* ---------- per-centre AI deep read (with exact quote check) ---------- */
async function aiReadCentre(centre, place, budget, why, sources, pool, emit, ctx) {
  const nodeId = 'ai-read:' + centre.id;
  if (!sources.length) {
    emit({ t: 'node', id: nodeId, group: 'ai', title: 'AI read: ' + centre.name, sub: 'skipped — no public text to read', status: 'done', ms: 0 });
    return { ok: false, skipped: true, quotes: [], summary: 'No public page or search result was found for this centre. The web check found nothing to read.', courses: [], redFlags: [], contact: [] };
  }
  emit({ t: 'node', id: nodeId, group: 'ai', title: 'AI read: ' + centre.name, sub: 'reading ' + sources.length + ' source(s)…', status: 'start' });
  const digest = sources.map((s) => '[' + s.id + '] ' + s.title + ' — ' + s.url + ' (' + s.kind + ')\n' + s.excerpt).join('\n\n');
  const prompt =
    'You are a careful research reader. Read ONLY the SOURCES below about one coaching centre. Extract facts, nothing else.\n' +
    'Return ONLY valid JSON with this exact shape:\n' +
    '{"fees":[{"quote":"exact words copied from a source","amount_inr":number_or_null,"period":"month|year|one-time|unknown"}],' +
    '"courses":["short course or class-level names actually mentioned"],"contact":["phone/email/address actually mentioned"],' +
    '"red_flags":["claims actually visible in the sources, e.g. 100% guaranteed selection"],"summary":"two short plain-English sentences"}\n' +
    'Rules:\n' +
    '- Every quote MUST be copied word-for-word from the SOURCES text. Never write a quote you cannot copy.\n' +
    '- If no fee amount is stated in the sources, return "fees": [].\n' +
    '- amount_inr is the number found in the quote (number only, INR). If unclear, use null.\n' +
    '- Never guess a fee, course, contact or rating. Use empty arrays when not found.\n' +
    '- In summary, say plainly when no fee was found.\n\n' +
    'STUDENT: budget ' + budget + ' Rs/month; reason: ' + (why || 'not given') + '\n' +
    'CENTRE: ' + centre.name + (centre.address ? ' — ' + centre.address : '') + ' — ' + centre.distanceKm + ' km away\n\n' +
    'SOURCES:\n' + digest;
  const res = await callWithFallback(pool, 0, [
    { role: 'system', content: 'You extract only facts visible in the provided sources and reply with valid JSON only.' },
    { role: 'user', content: prompt },
  ], { maxTokens: 600, temperature: 0.1, timeoutMs: 50000 });
  if (!res.ok) {
    emit({ t: 'node', id: nodeId, group: 'ai', title: 'AI read: ' + centre.name, sub: 'AI call failed — no AI notes for this centre', status: 'error', ms: 0 });
    return { ok: false, quotes: [], summary: 'The AI reader could not be reached for this centre.', courses: [], redFlags: [], contact: [] };
  }
  const j = parseJsonLoose(res.text) || {};
  // Verify every fee quote against the exact excerpt shown to the AI.
  const quotes = [];
  const rawFees = Array.isArray(j.fees) ? j.fees : [];
  for (const f of rawFees.slice(0, 4)) {
    const q = String((f && f.quote) || '').trim();
    if (q.length < 8 || q.length > 320) continue;
    const nq = normText(q);
    if (nq.length < 6) continue;
    const src = sources.find((s) => normText(s.excerpt).includes(nq));
    if (!src) continue; // not in the page text: drop it (anti-invention guard)
    let amount = typeof f.amount_inr === 'number' && isFinite(f.amount_inr) ? Math.round(f.amount_inr) : null;
    if (!amount) {
      const rm = q.match(/(?:₹|rs\.?|inr)\s*([\d,]{3,})/i) || q.match(/([\d,]{3,})/);
      if (rm) { const n = parseInt(rm[1].replace(/,/g, ''), 10); if (n >= 500 && n <= 500000) amount = n; }
    }
    if (amount !== null) {
      const digits = String(amount).replace(/,/g, '');
      const plain = q.replace(/,/g, '');
      if (!plain.includes(digits)) amount = null;
    }
    const period = ['month', 'year', 'one-time', 'unknown'].includes(String(f.period || '').toLowerCase()) ? String(f.period).toLowerCase() : 'unknown';
    if (quotes.some((x) => normText(x.text) === nq)) continue;
    quotes.push({ text: q.slice(0, 300), amountInr: amount, period, sourceId: src.id, sourceUrl: src.url, sourceTitle: src.title });
  }
  const arr = (v) => (Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 5);
  const out = {
    ok: true, provider: res.provider, model: res.model, ms: res.ms,
    quotes, courses: arr(j.courses), contact: arr(j.contact), redFlags: arr(j.red_flags),
    summary: String(j.summary || '').trim().slice(0, 400) || (quotes.length ? 'Page text mentions a fee. Check the quote and source link.' : 'No fee found in the public text read.'),
  };
  emit({ t: 'node', id: nodeId, group: 'ai', title: 'AI read: ' + centre.name, sub: res.provider + ' · ' + res.model + (quotes.length ? ' · ' + quotes.length + ' fee quote(s) checked' : ' · no fee found'), status: 'done', ms: res.ms, provider: res.provider, model: res.model });
  emit({
    t: 'centre', centreId: centre.id, name: centre.name,
    quotes: out.quotes,
    summary: out.summary,
    courses: out.courses, contact: out.contact, redFlags: out.redFlags,
    provider: res.provider, model: res.model, aiMs: res.ms,
  });
  if (ctx.cancelled()) return { ...out, cancelled: true };
  return out;
}

/* ---------- digest for analysts ---------- */
function buildDigest(place, centres, budget, why, webById, readById) {
  const lines = [];
  lines.push('PLACE: ' + place.name + ' | RADIUS: ' + (place.radiusKm || '?') + ' km | BUDGET: Rs ' + Math.round(budget) + ' per month');
  lines.push('STUDENT REASON (their words): ' + (why || 'not given') + ' — if the student names a class or exam (e.g. Class 10), only give advice for that level. A Class 10 student does not need Class 12/JEE/NEET advice unless they said so.');
  lines.push('CENTRES CHECKED: ' + centres.length + '. Fee fields marked "student-entered" are typed by the student; "not added" means no fee is known.');
  for (const c of centres) {
    const web = webById[c.id] || { sources: [] };
    const rd = readById[c.id] || {};
    lines.push('');
    lines.push('CENTRE ' + c.name + ' | ' + c.distanceKm + ' km | phone: ' + (c.phone || 'not listed') + ' | website: ' + (c.website || 'not listed') + ' | student-entered fee: ' + (c.studentFee || 'not added'));
    lines.push('Sources read: ' + (web.sources.length ? web.sources.map((s) => s.id + ' ' + s.title + ' (' + s.url + ')').join('; ') : 'none found'));
    if (rd.quotes && rd.quotes.length) {
      for (const q of rd.quotes) {
        lines.push('Verified fee quote [' + q.sourceId + ']: "' + q.text + '"' + (q.amountInr ? ' → approx Rs ' + q.amountInr + ' (' + q.period + ')' : ' (amount unclear)'));
      }
    } else if (rd.ok || rd.skipped) {
      lines.push('Fee quotes: none found in the pages read.');
    }
    if (rd.courses && rd.courses.length) lines.push('Courses/levels seen: ' + rd.courses.join('; '));
    if (rd.contact && rd.contact.length) lines.push('Contact seen on page: ' + rd.contact.join('; '));
    if (rd.redFlags && rd.redFlags.length) lines.push('Claims noticed on page: ' + rd.redFlags.join('; '));
    if (rd.summary) lines.push('Reader summary: ' + rd.summary);
  }
  let out = lines.join('\n');
  if (out.length > MAX_DIGEST_CHARS) out = out.slice(0, MAX_DIGEST_CHARS) + '\n…(digest shortened)';
  return out;
}

const COMMON_RULES =
  'You are one of several AI analysts working for FeeFit, a student budget coach. Use ONLY the DIGEST and numbers provided. ' +
  'Never invent fees, centres, ratings, discounts, results or deadlines. If a fee is not in the digest, say it is "not found on public pages" or "not added by the student". ' +
  'Quote numbers exactly. Write plain simple English in short sentences. Do not use emojis.';

const ANALYSTS = [
  { id: 'fee-budget', role: 'Fee & budget analyst', poolIndex: 0,
    ask: 'Compare every centre with a verified fee quote against the student monthly budget. Which centres are likely within budget, which are over, and which have no public fee found? Give exact numbers only from the digest.' },
  { id: 'level-fit', role: 'Level & course fit analyst', poolIndex: 1,
    ask: 'Look at the student reason and the courses/levels seen on the pages. Which centres show any evidence of teaching the right class or exam? Which are unclear? Respect the level rule in the digest.' },
  { id: 'enquiry-plan', role: 'Enquiry & action planner', poolIndex: 4,
    ask: 'Write a practical enquiry plan: for each shortlisted or nearest centre, what should the student ask on a call or visit to get the real fee (tuition, admission, materials, test series), and which centres have a phone or website listed?' },
  { id: 'red-flags', role: 'Red-flag & scam-signal reviewer', poolIndex: 5,
    ask: 'Check the digest for claims that need caution, such as guaranteed selection, 100 percent results, pressure tactics or missing contact details. Do not accuse any centre; list only what the page text or missing info suggests the student should verify.' },
  { id: 'missing-info', role: 'Missing-info analyst', poolIndex: 7,
    ask: 'List what information is still missing for a safe decision (fees, class fit, batch timing, contact) and how that limits any advice. Be specific per centre where you can.' },
  { id: 'distance-value', role: 'Distance & value analyst', poolIndex: 8,
    ask: 'Using the distances in the digest and any verified fee quotes, explain which centres look like better value once travel time and cost are considered. Use only the numbers given; do not estimate travel money.' },
];

async function runAnalyst(analyst, digest, pool, emit, ctx) {
  const nodeId = 'analyst:' + analyst.id;
  const title = 'AI analyst: ' + analyst.role;
  emit({ t: 'node', id: nodeId, group: 'analyst', title, sub: 'thinking…', status: 'start' });
  const res = await callWithFallback(pool, analyst.poolIndex, [
    { role: 'system', content: COMMON_RULES },
    { role: 'user', content: analyst.ask + '\n\nDIGEST:\n' + digest + '\n\nAnswer in at most 150 words, plain text, no markdown headings.' },
  ], { maxTokens: 380, temperature: 0.2, timeoutMs: 50000 });
  if (!res.ok) {
    emit({ t: 'node', id: nodeId, group: 'analyst', title, sub: 'failed', status: 'error', ms: 0 });
    return { id: analyst.id, role: analyst.role, ok: false, text: '', ms: 0 };
  }
  emit({ t: 'node', id: nodeId, group: 'analyst', title, sub: res.provider + ' · ' + res.model, status: 'done', ms: res.ms, provider: res.provider, model: res.model });
  emit({ t: 'analyst', id: analyst.id, role: analyst.role, provider: res.provider, model: res.model, ms: res.ms, text: res.text });
  return { id: analyst.id, role: analyst.role, ok: true, provider: res.provider, model: res.model, ms: res.ms, text: res.text };
}

/* ---------- main entry ---------- */
export async function runResearch(input, emit, ctx = {}) {
  const cancelled = ctx.cancelled || (() => false);
  const t0 = Date.now();
  const pool = buildPool();
  const stats = { searches: 0, searchFailures: 0, pages: 0, pagesFailed: 0, aiCalls: 0, aiFailures: 0, quoteChecksDropped: 0 };
  const place = {
    name: String((input && input.place && input.place.name) || 'your area').slice(0, 120),
    lat: Number(input && input.place && input.place.lat),
    lon: Number(input && input.place && input.place.lon),
    radiusKm: Number(input && input.radiusKm) || 5,
  };
  const budget = Math.max(0, Math.round(Number(input && input.budget) || 0));
  const why = String((input && input.why) || '').trim().slice(0, 300);
  const incoming = Array.isArray(input && input.centres) ? input.centres : [];
  const centres = incoming
    .filter((c) => c && c.name)
    .map((c) => ({
      id: String(c.id || c.name).slice(0, 80),
      name: String(c.name).slice(0, 140),
      address: String(c.address || '').slice(0, 160),
      phone: String(c.phone || '').slice(0, 60),
      website: String(c.website || '').slice(0, 220),
      distanceKm: Number(c.distanceKm) || 0,
      studentFee: c.studentFee ? 'Rs ' + Math.round(Number(c.studentFee) || 0) + '/month (student-entered)' : '',
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, MAX_CENTRES);

  const totalNodes = centres.length * 2 + ANALYSTS.length + 3;
  emit({
    t: 'start', total: totalNodes, startedAt: new Date().toISOString(),
    place: place.name, centreCount: centres.length,
    providers: pool.map((x) => ({ provider: x.provider, model: x.model })),
  });
  if (!pool.length) {
    emit({ t: 'error', message: 'No AI keys are configured on the server. Add them to .env and restart the server.' });
    emit({ t: 'done', elapsedMs: Date.now() - t0, stats });
    return { ok: false };
  }
  if (!centres.length) {
    emit({ t: 'error', message: 'No centres to research yet.' });
    emit({ t: 'done', elapsedMs: Date.now() - t0, stats });
    return { ok: false };
  }

  let done = 0;
  const bump = () => { done++; emit({ t: 'progress', done, total: totalNodes }); };

  // Stage 1 + 2: web research + AI read per centre, limited concurrency 3
  const webById = {}, readById = {};
  const queue = centres.slice();
  async function worker() {
    while (queue.length) {
      if (cancelled()) return;
      const c = queue.shift();
      const web = await researchCentre(c, place, emit, { cancelled });
      webById[c.id] = web;
      if (web.stats) { stats.searches += web.stats.searches; stats.searchFailures += web.stats.searchFailures; stats.pages += web.stats.pages; stats.pagesFailed += web.stats.pagesFailed; }
      bump();
      if (cancelled()) return;
      const rd = await aiReadCentre(c, place, budget, why, web.sources || [], pool, emit, { cancelled });
      if (!rd.skipped) {
        stats.aiCalls++;
        if (!rd.ok) stats.aiFailures++;
        if (rd.ok) {
          const rawCount = Array.isArray(rd.rawFeeCount) ? rd.rawFeeCount : null; // reserved
          void rawCount;
        }
      }
      readById[c.id] = rd;
      bump();
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  if (cancelled()) { emit({ t: 'done', elapsedMs: Date.now() - t0, stats, cancelled: true }); return { ok: false, cancelled: true }; }

  // Stage 3: analysts in parallel
  const digest = buildDigest(place, centres, budget, why, webById, readById);
  const analystResults = await Promise.all(ANALYSTS.map(async (a) => {
    const r = await runAnalyst(a, digest, pool, emit, { cancelled });
    bump();
    if (r.ok) stats.aiCalls++; else stats.aiFailures++;
    return r;
  }));
  if (cancelled()) { emit({ t: 'done', elapsedMs: Date.now() - t0, stats, cancelled: true }); return { ok: false, cancelled: true }; }

  // Stage 4: lead synthesis
  const analystText = analystResults.map((r) => '[' + r.role + ']\n' + (r.ok ? r.text : '(this analyst could not answer)')).join('\n\n');
  emit({ t: 'node', id: 'synth:lead', group: 'synth', title: 'Lead analyst: writing the report', sub: 'combining analyst notes…', status: 'start' });
  const leadPrompt =
    COMMON_RULES + '\n' +
    'You are the lead analyst. Write the final report for the student in at most 380 words, plain text, no markdown headings or asterisks. ' +
    'Use short sentences and clear section labels on their own line: "What was checked", "Fee information found", "Best fit for you", "Watch out for", "Your next step". ' +
    'Rules: cite centre names exactly; mention a fee only when it comes from a verified quote in the digest, and say "from a public page, not confirmed" and name the source; if no fee was found say so; never invent fees, centres, ratings or results; match your advice to the student level in the digest; keep the mood calm and practical.\n\n' +
    'DIGEST:\n' + digest + '\n\nANALYST NOTES:\n' + analystText;
  const lead = await callWithFallback(pool, 0, [
    { role: 'system', content: COMMON_RULES },
    { role: 'user', content: leadPrompt },
  ], { maxTokens: 750, temperature: 0.2, timeoutMs: 55000 });
  stats.aiCalls++; if (!lead.ok) stats.aiFailures++;
  emit({ t: 'node', id: 'synth:lead', group: 'synth', title: 'Lead analyst: writing the report', sub: lead.ok ? lead.provider + ' · ' + lead.model : 'failed', status: lead.ok ? 'done' : 'error', ms: lead.ms, provider: lead.provider, model: lead.model });
  bump();

  let report = lead.ok ? lead.text : '';

  // Stage 5: fact-check by a different AI, then one revision if needed
  emit({ t: 'node', id: 'synth:review', group: 'synth', title: 'Fact-check: a second AI checks the report', sub: 'looking for unsupported claims…', status: 'start' });
  let review = { ok: false, text: '' };
  if (report) {
    review = await callWithFallback(pool, 5, [
      { role: 'system', content: 'You are a strict fact-checker. You only compare a draft with the provided digest.' },
      { role: 'user', content:
        'Read the DIGEST and the DRAFT REPORT. List any claim in the DRAFT that is NOT supported by the DIGEST, or that states a fee, centre, rating or result that is not in the digest. If the draft is fully supported, reply with exactly: No unsupported claims found.\n\nDIGEST:\n' + digest + '\n\nDRAFT REPORT:\n' + report },
    ], { maxTokens: 220, temperature: 0.1, timeoutMs: 45000 });
    stats.aiCalls++; if (!review.ok) stats.aiFailures++;
  }
  emit({ t: 'node', id: 'synth:review', group: 'synth', title: 'Fact-check: a second AI checks the report', sub: review.ok ? review.provider + ' · ' + review.model : 'check skipped', status: review.ok ? 'done' : 'error', ms: review.ms, provider: review.provider, model: review.model });
  bump();
  const reviewClean = review.ok && /^no unsupported claims/i.test(review.text.trim());

  emit({ t: 'node', id: 'synth:revise', group: 'synth', title: 'Lead analyst: final correction', sub: 'handling reviewer notes…', status: 'start' });
  let revise = { ok: false };
  if (report && review.ok && !reviewClean) {
    revise = await callWithFallback(pool, 0, [
      { role: 'system', content: COMMON_RULES },
      { role: 'user', content:
        'Revise the DRAFT REPORT using the FACT-CHECK NOTES. Remove or correct every unsupported claim. Keep the same section labels, plain text, at most 380 words, and keep only facts supported by the DIGEST.\n\nDIGEST:\n' + digest + '\n\nDRAFT REPORT:\n' + report + '\n\nFACT-CHECK NOTES:\n' + review.text },
    ], { maxTokens: 750, temperature: 0.15, timeoutMs: 55000 });
    stats.aiCalls++; if (!revise.ok) stats.aiFailures++;
    if (revise.ok) report = revise.text;
  }
  emit({ t: 'node', id: 'synth:revise', group: 'synth', title: 'Lead analyst: final correction', sub: reviewClean ? 'reviewer found no unsupported claims' : revise.ok ? revise.provider + ' · ' + revise.model : 'no revision needed', status: 'done', ms: revise.ms || 0 });
  bump();

  if (!report) {
    emit({ t: 'error', message: 'The AI models could not be reached, so no AI report was written. Web sources found are shown on the cards.' });
  }
  emit({
    t: 'report',
    text: report,
    review: review.ok ? review.text : '',
    reviewClean,
    analysts: analystResults,
  });
  const elapsedMs = Date.now() - t0;
  emit({ t: 'done', elapsedMs, stats });
  return { ok: !!report, elapsedMs, stats };
}

/* ---------- simple web research about one named centre (used by Scam Finder) ---------- */
export async function webResearchAbout(name, place) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!clean) return { sources: [], stats: { pages: 0, searches: 0 }, engine: '' };
  const res = await researchCentre({ id: 'scam', name: clean, website: '' }, { name: place || '' }, () => {}, { cancelled: () => false });
  return { sources: res.sources || [], stats: res.stats || {}, engine: res.engine || '' };
}

export const _test = { parseSearx, parseJsonLoose, normText, pickResultUrls, providerSummary };
