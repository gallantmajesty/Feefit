# FeeFit

**ATLAS Hackathon 2026 · Topic EC1 — Student Budget Coach**
48-hour round.

FeeFit helps a student find a coaching centre that fits the money they
actually have. Set your monthly coaching budget, see real coaching centres
near your place (from OpenStreetMap), add the fee you were quoted, and
FeeFit tells you — within budget, over by how much, or not priced yet —
then totals your shortlist with a travel estimate so the month adds up
before you enrol.

**Honest-data rule:** locations, distances and contact details are real
(OpenStreetMap + computed). Fees are never invented: OSM rarely carries
them, so a fee appears only after the student types in the one they found.

## Run it (npm)

Requires Node.js 18+. No dependencies, no API keys.

```bash
npm start        # http://localhost:5174
npm test         # smoke test
npm run fetch-demo   # regenerate demo-centres.js from OpenStreetMap
```

`studio.html` is the app (dashboard-first). Demo cities Mumbai, Delhi and
Bengaluru work offline from the bundled snapshot; everywhere else fetches
live from OpenStreetMap's Overpass API (needs internet; busy-service
replies get a clear retry message and a mirror fallback).

## How it works

- **Landing page** (`index.html`) — the pitch, a working "budget ticket"
  widget, how it works, and the honest-data promise.
- **Studio** (`studio.html`) — a two-box dashboard:
  - *Left box (yours):* place search (Open-Meteo geocoding, demo cities,
    browser location), monthly coaching budget, travel radius, ranking.
  - *Right box (the looking):* OpenStreetMap embed + ranked real centres
    with computed distance, phone/website links where the map has them,
    fee entry per centre, and instant budget verdicts.
  - *Shortlist & plan:* shortlisted centres with your fees, a travel
    estimate (assumptions you set: class days/month, ₹ per km), month
    total vs budget, and a savings-goal calculator.
  - *Method:* sources, formulas, limits — on the page.
  - *Ask FeeFit AI* — a core, user-triggered AI coach with its own Studio
    tab (plus an AI summary for every results list and the plan panel).
    Default: free keyless Pollinations endpoint. It receives only the
    numbers already on the page — budget, student-entered fees, computed
    distances/totals, shown in the "what the AI can see" panel — with
    instructions never to invent fees or centres. A student with their
    own free OpenAI-compatible key (OpenRouter, Groq, TokenHarbor /
    TokenRouter-style gateways, …) can paste it in the AI Coach panel;
    it is stored only in that browser, never in the repo. If AI is
    unreachable, the identical questions are answered by the app's own
    deterministic calculations and labelled as such.

Everything a student enters (budget, fees, shortlist) stays in their own
browser's `localStorage`. No accounts, no uploads, no tracking.

## Method (summary)

Centres: OpenStreetMap — live via Overpass (`amenity=coaching|tutoring|
language_school|training` plus name-matched coaching/tuition/classes/
academy/institute places, colleges/hospitals/shops filtered out,
deduplicated); the bundled demo snapshot was built with Nominatim
term searches ("coaching", "tuition", "academy", "classes") with the
same filtering, because the public Overpass server was at capacity. Distance: haversine from the searched place. Verdict:
student-entered monthly fee vs student-set budget. Travel estimate:
2 × distance × class days/month × ₹ per km (editable assumptions).
Full method is in the Studio's Method view.

## Files

| File | Purpose |
|---|---|
| `index.html`, `styles.css`, `app.js` | Landing page + budget-ticket widget |
| `studio.html`, `studio.css`, `studio.js` | Studio dashboard, results, shortlist & plan |
| `demo-centres.js` | Real OSM snapshot for Mumbai/Delhi/Bengaluru (offline) |
| `scripts/fetch-demo.mjs` | Regenerates `demo-centres.js` (no fees, ever) |
| `scripts/serve.mjs` | Zero-dependency dev server (`npm start`) |
| `scripts/smoke-test.mjs` | `npm test` checks (incl. no-fee-fields guard) |
| `DEMO_SCRIPT.md` | Judge walkthrough + submission checklist |
| `AI_LOG.md` | AI assistance disclosure |

## Data sources

- Locations & contacts: OpenStreetMap contributors (ODbL) via Overpass API
- Place search: Open-Meteo Geocoding API (keyless)
- Map embed: OpenStreetMap export/embed
- Fees: entered by the student in the browser — never sourced, never invented

## Deploy

Static files, no build step. Drag the folder (or a zip of the web files:
`index.html styles.css app.js demo-centres.js studio.html studio.css
studio.js`) onto Netlify Drop, or push to GitHub and enable Pages.
Run `DEMO_SCRIPT.md`'s checklist against the live URL before submitting.

## Limitations

OSM coverage varies by area; a missing centre means "not mapped", not
"does not exist". Straight-line distance is not a bus route. Fees are
whatever the student was quoted and typed — unverified by design and
labelled as such. Budgeting aid, not financial advice.
