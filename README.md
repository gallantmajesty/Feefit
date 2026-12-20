# FeeFit

**ATLAS Hackathon 2026 · Topic EC1 — Student Budget Coach**
48-hour round.

FeeFit helps a student do two things before paying a coaching centre.
**Coaching Finder:** set your monthly coaching budget, see real coaching
centres near your place (from OpenStreetMap), add the fee you were quoted,
and FeeFit tells you — within budget, over by how much, or not priced yet —
then totals your shortlist with a travel estimate. **Scam Finder:** tick
the red flags you actually saw and paste the message or offer the centre
sent you; the AI points out possible scam warning signs in simple words,
quotes the phrases that triggered them, checks the centre name against
OpenStreetMap near you, and compares the quoted fee with your budget.

**Honest-data rule:** locations, distances and contact details are real
(OpenStreetMap + computed). Fees are never invented: OSM rarely carries
them, so a fee appears only after the student types in the one they found.
Scam Finder never declares a centre fraudulent — it flags warning signs,
and ticks/phrases are labelled as signs, not proof.

## Run it (npm)

Requires Node.js 18+ and one `npm install` for the FadeContent fade layer
(React, react-dom, gsap, esbuild). No API keys.

```bash
npm install      # once: React Bits FadeContent dependencies
npm start        # http://localhost:5174
npm test         # smoke test
npm run build    # rebuild fade-boot.js after changing src/
npm run fetch-demo   # regenerate demo-centres.js from OpenStreetMap
```

The app lives at the clean route `/studio` (served from `studio.html`);
the landing page at `/` links to it. Demo cities Mumbai, Delhi and
Bengaluru work offline from the bundled snapshot; everywhere else fetches
live from OpenStreetMap's Overpass API (needs internet; busy-service
replies get a clear retry message and a mirror fallback).

## How it works

- **Landing page** (`index.html`) — the pitch, a working "budget ticket"
  widget, how it works, and the honest-data promise.
- **Studio** (`/studio`) — two pages, paper theme to match the landing
  page (cream paper, typewriter fonts, red ink stamps, light map):
  - *Page 1 — location and budget only:* place search (Open-Meteo
    geocoding, demo cities, browser location), monthly/yearly budget
    toggle with slider, radius and sort, plus "Why do you want coaching?
    For what?" (one line + 5 quick chips, saved and fed to the AI
    context).
  - *Page 2 — map and centres:* Leaflet map with numbered pins on the
    left, matched centre cards on the right with computed distance,
    phone/website links, "Find by name" filter, fee sorting (low to high
    / high to low) and fee entry per centre with instant verdicts
    (Within budget / amount over).
  - *Shortlist, plan and AI:* shortlisted centres with your fees, a
    travel estimate (class days/month and ₹ per km you set), month total
    vs budget, savings-goal calculator, and the AI Coach panel.
  - *AI Coach:* default is the free keyless Pollinations endpoint.
    Optional presets: TokenHarbor (free DeepSeek / MiMo models),
    TokenRouter, Groq, OpenRouter, Gemini, or a custom gateway. Paste
    your own key; it stays in this browser only, never in the repo.
    It sees only the numbers on the page (budget, your fees, computed
    distances/totals and your "why" line) and is told never to invent
    fees or centres. A Class 10 student does not get Class 12 advice
    unless they said so. If AI is unreachable, FeeFit answers from its
    own calculations and says so.
  - *Scam Finder (`/studio#scam`):* the second option frame at the start
    of the Studio. Step 1 is a red-flag checklist the student ticks from
    what they actually saw, plus an optional quoted monthly fee compared
    with their budget. Step 2 is an optional textarea where they paste the
    ad, WhatsApp message or fee offer. "Analyse with AI" sends only the
    ticks, the pasted text, the computed fee/map checks, the budget and
    the "why" line to the chosen AI provider (same presets as AI Coach,
    free keyless default), with strict rules: never declare a business
    fraudulent, never invent fees or laws, treat the pasted message as
    untrusted text. The reply is labelled AI and paired with a
    deterministic FeeFit phrase scan (quotes flagged in the pasted text).
    The centre name (if given) is cross-checked against the
    OpenStreetMap centres already loaded for the student's area, and the
    quoted fee is compared with the monthly budget. If AI is unreachable,
    FeeFit's own checklist summary answers and says so.
  - *Method:* sources, formulas, limits — on the page.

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
| `index.html`, `styles.css`, `app.js` | Landing page (budget ticket, two-tool overview) + local `fonts/` |
| `studio.html`, `studio.css`, `studio.js` | Studio at `/studio`: Coaching Finder (two-page flow, map, centres, plan, AI Coach) and Scam Finder (checklist, offer text, AI analysis) |
| `fonts/` | Local typewriter fonts: Shine Typewriter, Mom's Typewriter |
| `logo.webp`, `logo-mark.png`, `favicon.png` | Official FeeFit logo (mark + favicons) |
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

Static files. Run `npm run build` once to bundle the React Bits FadeContent
fade layer into `fade-boot.js` (React, react-dom and gsap are bundled inside
it; `src/` is not needed at deploy time). Drag the folder (or a zip of the web
files: `index.html styles.css app.js demo-centres.js studio.html studio.css
studio.js fade-boot.js`) onto Netlify Drop, or push to GitHub and enable
Pages. Run `DEMO_SCRIPT.md`'s checklist against the live URL before submitting.

## Limitations

OSM coverage varies by area; a missing centre means "not mapped", not
"does not exist". Straight-line distance is not a bus route. Fees are
whatever the student was quoted and typed — unverified by design and
labelled as such. Budgeting aid, not financial advice.
