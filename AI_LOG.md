# AI Log — FeeFit

This project was built with AI assistance. This log records what was used
and what a human decided or reviewed. Except the React Bits FadeContent
component copied at the human's request (open source, credited above), no
code, assets, copy or metadata were copied from any other project.

## Tools used

| Tool / model | Role |
|---|---|
| Muse Ember 1.1 Free (Meta MSL), via OpenCode | Primary build assistant: project structure, landing page, Studio dashboard, data scripts, npm setup, README and this log. |
| Kilo (prime-intellect/intellect-4), via Kilo CLI | Paper restyle of the Studio at the human's request: removed the Antigravity sci-fi overrides, rethemed to the landing page's paper look (cream paper, typewriter fonts, red ink stamps, light map tiles). Also added the two start option frames (School & Coaching Finder, Scam Finder) and the Scam Finder red-flag checklist at the human's request. No fees, centres or map data touched; the checklist only counts student-entered ticks. |
| DeepSeek V4.1 Flash 1214 (Free), via OpenCode | Upgraded Scam Finder with the AI layer at the human's request ("use maximum AI"): pasted-offer textarea, deterministic phrase scan, centre-name map check, quoted-fee vs budget check, AI prompt with strict honesty guards (never declares fraud, pasted text treated as untrusted) and a labelled fallback summary. Also fixed the landing page's paper backgrounds (missing url() on CSS data URIs), wired the official logo (header, footer, favicons), applied the two downloaded typewriter fonts locally, and updated landing copy, FAQ, README and demo script for the two tools. |
| Kilo (prime-intellect/intellect-4), via Kilo CLI | FadeContent integration on the full landing page at the human's request: copied React Bits' open-source FadeContent component (mist effect, gsap) into `src/FadeContent.jsx`, wrapped every landing section in it via `src/main.jsx` → `fade-boot.js`. Component is credited to React Bits; no fees, centres or map data touched. |
| Antigravity (Gemini), via CLI | Configured Vercel deployment (`vercel.json` + `api/index.mjs` + shared `scripts/api-handler.mjs`), upgraded mobile landing layout (`<=768px`), wired server-side AI provider pool (`Groq`, `Gemini`, `OpenRouter`, `TokenHarbor`, `Nvidia`, `TokenRouter`), and upgraded the Research Desk (`scripts/desk.mjs`) with gut-driven AI reasoning, multi-source centre discovery, and serverless time-budgeting. |

## Human decisions

- Topic pivot: the human chose EC1 (Student Budget Coach) over an earlier
  SC5 climate prototype, confirmed the topic was not locked, and chose the
  coaching-centre scope with real locations + student-entered fees.
- Studio layout: dashboard-first, two-box frame (left: choices, right:
  results) — specified by the human.
- 48-hour round format confirmed by the human.
- Studio paper restyle: the human asked for the Studio to stop looking sci-fi and match the landing page's paper look; the Antigravity overrides were removed and colours/fonts/motifs aligned to the landing page. Human-reviewed before submission.
- Scam Finder: the human asked for two option frames at the studio start — Scam Finder and School & Coaching Finder. The checklist items and tally wording were chosen so FeeFit never labels a real centre a scam; it counts only student-entered ticks and generic advice. Human-reviewed before submission.
- Scam Finder AI: the human asked for the Scam Finder to use AI ("maximum AI" for the hackathon). The AI read is limited to warning signs from the student's ticks, the pasted offer text, the map name check and the fee-vs-budget check; the prompt forbids declaring fraud and treats the pasted message as untrusted. The AI runs only when the student presses "Analyse with AI". Human-reviewed before submission.
- Official logo and fonts: the human supplied the logo image and the two typewriter fonts (Shine Typewriter, Mom's Typewriter) and asked for them to be used on the site. The logo was cropped/resized locally for the header, footer and favicons; no changes were made to its artwork.
- Natural gut-driven Research Desk & zero misses: the human rejected rigid step-counter logs (`Step N`, `4/300`) and technical `"API"` wording in user-facing output, and directed that AI discovery cover smaller local coaching classes alongside major institutes without missing options or hallucinating off-exam centres.
- Mobile-only landing layout: the human requested mobile-only (`<=768px`) refinements while preserving the desktop landing page unchanged.

## Reference inspection (structure only)

At the human's request, the folder structure of the human's earlier
project was inspected to understand the expected product shape (a landing
page plus a separate studio workspace with dashboard, live-run feedback
and per-item reports). **No code, assets, copy, data or metadata from that
project were copied into FeeFit.** FeeFit's design, palette, copy, data
pipeline and code are original to this project.

## Honest-data commitments (enforced in code and tests)

- Centre locations are fetched live from OpenStreetMap (Overpass API) or
  from a generated snapshot (`demo-centres.js`, made by
  `scripts/fetch-demo.mjs` from the same source).
- Fees, ratings and "best centre" claims are never generated by the app.
  A fee exists only when the student types it; the UI labels it as theirs.
- `npm test` includes a guard that fails if demo data ever gains
  fee/rating fields.

## AI integration (runtime, optional)

At the human's request, the Studio includes an optional "Ask FeeFit AI"
coach. It calls a free keyless text endpoint (Pollinations) **only when
the student presses Ask**, sending only the numbers already computed on
the page (budget, student-entered fees, distances, totals) with explicit
instructions never to invent fees, centres or ratings. Replies are
labelled as AI and paired with an on-page disclaimer. If the endpoint
fails or times out, the same questions are answered locally by
deterministic templates from the same numbers, labelled "answered by
FeeFit calculations". No API key is used or required by default; no data
is sent without a click. Optionally, a student may paste their own
free OpenAI-compatible API key in the AI Coach panel (stored only in
their browser's localStorage, never in project files or git); the app
then calls that provider's chat endpoint, falling back to the free
default and then to deterministic answers. The assistant's own coding
session credentials were not used or embedded anywhere.

## Verification performed

- Overpass API probed live before building (58 real places returned for a
  Mumbai test query; noisy matches confirmed the need for filtering).
- `node --check` on both browser scripts.
- `npm test` (smoke test): files present, demo data integrity (3 cities,
  centres with coordinates/distances, no fee fields), both pages served
  by the dev server, traversal blocked.
- FadeContent landing check (Playwright): all 8 landing sections wrapped in
  `.fc-inner`, hero fades on load, sections reveal on scroll, ticket widget
  listener still updates after React mount, no console errors.
- Production Vercel verification (21 Dec 2026): `npm test` passed all 35 checks; live `https://feefit.vercel.app/` and `/studio` returned HTTP 200; live `POST /api/desk` (Andheri West, Class 12 JEE, ₹3,500/mo) discovered 45 centres within 10 km, read 8 public pages, and streamed the final Top 5 dossier within Vercel's 60s limit (`57.3s`); live `POST /api/scam/scan` completed in `8.0s`.

## Statement

All code and copy in this project are original work created for ATLAS 2026
topic EC1, except the React Bits FadeContent component (open source,
credited in Tools used). Public data (OpenStreetMap under ODbL, Open-Meteo
geocoding) is used under its terms and credited on the page and in the README.
