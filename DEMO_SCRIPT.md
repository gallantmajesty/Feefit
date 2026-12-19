# FeeFit — demo script (judge walkthrough)

Format: 48-hour round. Total demo: about 3 minutes. Works offline on the
three demo cities; live search needs internet.

## Before you start

- `npm start`, open http://localhost:5174 (or the deployed link).
- Know one real coaching fee from your own area — you will type it live.
  That moment is the demo's credibility proof; do not skip it.

## The walkthrough

1. **Landing (0:00–0:30).** "Most coaching marketing shows the brochure
   fee. FeeFit starts from the student's real monthly money." Drag the
   ticket slider; the split recomputes. Point at the honest-data section:
   "Locations are real. Fees are never invented — watch."
2. **Studio dashboard (0:30–1:30).** Open the Studio. Left box: budget
   ₹3,300, radius 5 km. The Mumbai snapshot is already loaded on the
   right — real centres, real distances, map above the list. Type a
   centre's real fee into one card → the verdict chip flips to
   "Within budget" or "₹X over" instantly, computed against ₹3,300.
3. **Shortlist (1:30–2:15).** Shortlist two or three priced centres.
   Open Shortlist & plan: fees + travel estimate vs budget, over/under in
   plain numbers. Change "class days per month" — the total moves.
   Set a savings goal (admission fee) → months-to-goal appears.
4. **A live place (2:15–2:40).** Search your own area (or a second demo
   city, Delhi). Results fetch live from OpenStreetMap; if the public
   server is busy, say so — the app shows a retry, demo cities keep
   working. That honesty is a feature, point at it.
5. **Scam Finder with AI (2:40–3:15).** Back to the start, choose Scam
   Finder. Tick a couple of red flags, tap "Try an example offer" (or
   paste a real message), add a quoted fee → the fee verdict compares it
   with the budget. Press "Analyse with AI": FeeFit's phrase scan quotes
   the pressure lines ("result guaranteed", "pay today", "cash"), the AI
   explains the warning signs in simple words and lists questions to ask
   the centre. Say plainly: "It flags warning signs — it never calls a
   centre a scam." With a personal key (TokenHarbor free DeepSeek/MiMo,
   TokenRouter, Groq, OpenRouter, Gemini) the same panel uses that
   provider; if AI is unreachable, FeeFit's checklist summary answers and
   says so.
6. **Method close (3:15–3:30).** Method view: sources, formulas, limits.
   "Every number on screen is either OpenStreetMap's, computed, or typed
   by the student in front of you. Nothing else."

## If something goes wrong live

- Overpass busy (502): use a demo city chip — instant, offline.
- Geolocation denied: inline message only; search still works.
- Map embed fails: fallback panel shows; ranked list unaffected.

## Submission checklist

- [ ] Live URL tested in a private/incognito window
- [ ] Repo pushed with README + AI_LOG.md; `npm test` passing
- [ ] One clean run-through of this script, timed
- [ ] Offline check: airplane mode → demo cities still load, fees still save
- [ ] Phone width check (375px): two-box frame stacks, no horizontal scroll
- [ ] A real local fee ready to type during the demo
