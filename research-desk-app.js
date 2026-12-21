'use strict';
(function () {
  var LS_ENQUIRY = 'feefit_enquiry_v1';
  var LS_RESULT = 'feefit_result_v2';
  var ctrl = null;
  var queue = [];
  var playing = false;
  var paused = false;
  var activeCard = null;
  var filedCards = [];
  var holdTimer = 0;
  var clockTimer = 0;
  var mcqTimer = 0;
  var startedAt = 0;
  var streamDone = false;
  var lastDossier = null;
  var needsFresh = false;
  var mcqActive = false;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trunc(s, max) {
    var t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length <= max ? t : t.slice(0, max - 1).trimEnd() + '...';
  }
  function fmtINR(v) { return '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN'); }
  function fmtKm(v) { v = Number(v) || 0; return v < 1 ? Math.round(v * 1000) + ' m' : v.toFixed(1) + ' km'; }
  function fmtClock(ms) {
    var sec = Math.max(0, Math.floor(ms / 1000));
    var m = Math.floor(sec / 60), s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function loadJSON(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }

  function renderBrief(enq) {
    var box = $('rd-brief-list');
    if (!box) return;
    if (!enq) {
      box.innerHTML = '<div class="rd-brief-row"><dt>Status</dt><dd>No enquiry saved yet.</dd></div>';
      return;
    }
    var rows = [
      ['Class / Exam', enq.classExam || '—'],
      ['Location', trunc(((enq.place && enq.place.name) || '—') + (enq.place && enq.place.detail ? ' · ' + enq.place.detail : ''), 70)],
      ['Budget', fmtINR(enq.budgetMonthly) + ' / mo'],
      ['Subjects', trunc(enq.subjects || '—', 44)],
      ['Important Note', trunc(enq.notes || '—', 64)],
    ];
    box.innerHTML = rows.map(function (r) {
      return '<div class="rd-brief-row"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
    }).join('');
  }

  function setStatus(text, done) {
    var bar = $('rd-status-bar'), txt = $('rd-status-text');
    if (bar) bar.classList.toggle('is-done', !!done);
    if (txt) txt.textContent = text;
    if (window.FeeFitSetBoyWriting) window.FeeFitSetBoyWriting(!done);
  }

  function setMetrics(stats) {
    if (!stats) return;
    if ($('rd-m-sites')) $('rd-m-sites').textContent = String(stats.sitesRead || 0);
    if ($('rd-m-centres')) $('rd-m-centres').textContent = String(stats.centresFound || 0);
  }

  function startClock() {
    clearInterval(clockTimer);
    startedAt = Date.now();
    if ($('rd-m-time')) $('rd-m-time').textContent = '00:00';
    clockTimer = setInterval(function () {
      if ($('rd-m-time')) $('rd-m-time').textContent = fmtClock(Date.now() - startedAt);
    }, 1000);
  }
  function stopClock() { clearInterval(clockTimer); clockTimer = 0; }

  function maybeShowResultBtn() {
    var btn = $('rd-result-btn');
    if (btn) btn.hidden = !(streamDone && lastDossier);
  }

  function updateCount() {
    var el = $('rd-panel-count');
    if (el) el.textContent = filedCards.length + ' filed';
  }

  function fileCardIntoPanel(card) {
    if (filedCards.some(function (c) { return c.id === card.id; })) return;
    filedCards.push(card);
    updateCount();
    var empty = $('rd-panel-empty');
    if (empty) empty.hidden = true;
    var list = $('rd-panel-list');
    if (!list) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rd-mini-card';
    btn.setAttribute('data-card-id', card.id);
    btn.innerHTML =
      '<div class="rd-mini-top">' +
        '<span class="rd-mini-tag">' + esc(card.tag) + '</span>' +
        '<span class="rd-mini-src">' + esc(card.source || '') + '</span>' +
      '</div>' +
      '<h3 class="rd-mini-title">' + esc(trunc(card.title, 40)) + '</h3>' +
      '<p class="rd-mini-summary">' + esc(trunc(card.summary, 110)) + '</p>';
    btn.addEventListener('click', function () { openCardManually(card); });
    list.appendChild(btn);
    list.scrollTop = list.scrollHeight;
  }

  function markActiveMini(id) {
    document.querySelectorAll('.rd-mini-card').forEach(function (el) {
      el.classList.toggle('is-active', el.getAttribute('data-card-id') === id);
    });
  }

  function renderSpotlightHTML(card, manualMode) {
    var bulletsHtml = '';
    if (Array.isArray(card.bullets) && card.bullets.length) {
      bulletsHtml = '<ul class="rd-note-bullets">' + card.bullets.slice(0, 3).map(function (b) {
        return '<li>' + esc(trunc(b, 60)) + '</li>';
      }).join('') + '</ul>';
    }
    var actionBtn = manualMode
      ? '<button type="button" class="rd-note-btn" data-rd-close>Close</button>'
      : '<button type="button" class="rd-note-btn" data-rd-pause>' + (paused ? 'Resume' : 'Hold') + '</button>' +
        '<button type="button" class="rd-note-btn" data-rd-skip>File &rarr;</button>';

    return '<article class="rd-note-card is-entering" id="rd-active-card">' +
      '<div class="rd-note-head">' +
        '<span class="rd-tag-stamp">' + esc(card.tag) + '</span>' +
        '<span class="rd-note-source">' + esc(card.source || '') + '</span>' +
      '</div>' +
      '<h2 class="rd-note-title">' + esc(trunc(card.title, 36)) + '</h2>' +
      '<p class="rd-note-summary">' + esc(trunc(card.summary, 150)) + '</p>' +
      bulletsHtml +
      '<div class="rd-note-foot">' + actionBtn + '</div>' +
    '</article>';
  }

  function openCardManually(card) {
    if (mcqActive) return; // don't interrupt active MCQ timer
    clearTimeout(holdTimer);
    paused = false;
    activeCard = card;
    markActiveMini(card.id);
    var slot = $('rd-spotlight-slot');
    if (!slot) return;
    slot.innerHTML = renderSpotlightHTML(card, true);
    var closeBtn = slot.querySelector('[data-rd-close]');
    if (closeBtn) closeBtn.addEventListener('click', function () {
      markActiveMini('');
      slot.innerHTML = streamDone
        ? '<p class="rd-idle-hint">Ready — click <strong>View Result</strong> on the left for graphs, table &amp; Top 5.</p>'
        : '<p class="rd-idle-hint">Working on the next note...</p>';
    });
  }

  /* ---------- Interactive Real-Time MCQ Card (25s timer / Skip) ---------- */
  function showMCQ(sessionId, q) {
    clearTimeout(holdTimer);
    clearInterval(mcqTimer);
    mcqActive = true;
    var slot = $('rd-spotlight-slot');
    if (!slot) return;
    var totalSec = Math.max(10, Number(q.timeoutSec) || 25);
    var leftSec = totalSec;
    var answered = false;

    function send(ans) {
      if (answered) return;
      answered = true;
      mcqActive = false;
      clearInterval(mcqTimer);
      fetch('/api/desk/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionId, qId: q.id, answer: ans || '' })
      }).catch(function () { /* ignore */ });
      slot.innerHTML = '<p class="rd-idle-hint">' + (ans ? 'Got it: <strong>' + esc(ans) + '</strong> — ranking Top 5...' : 'Skipped — continuing with your enquiry...') + '</p>';
      playing = false;
      pumpQueue();
    }

    var optsHtml = (q.options || []).map(function (o) {
      return '<button type="button" class="rd-mcq-opt" data-ans="' + esc(o) + '">' + esc(o) + '</button>';
    }).join('');

    slot.innerHTML =
      '<article class="rd-mcq-card" role="group" aria-label="Quick question">' +
        '<div class="rd-mcq-top">' +
          '<span class="rd-tag-stamp">QUICK QUESTION</span>' +
          '<span class="rd-mcq-timer-num" id="rd-mcq-sec">' + leftSec + 's</span>' +
        '</div>' +
        '<div class="rd-mcq-bar-track"><div class="rd-mcq-bar-fill" id="rd-mcq-fill"></div></div>' +
        '<p class="rd-mcq-q">' + esc(q.prompt) + '</p>' +
        '<div class="rd-mcq-opts">' + optsHtml + '</div>' +
        '<div class="rd-mcq-skip"><button type="button" class="rd-note-btn" id="rd-mcq-skip-btn">Skip &rarr;</button></div>' +
      '</article>';

    slot.querySelectorAll('.rd-mcq-opt').forEach(function (b) {
      b.addEventListener('click', function () { send(b.getAttribute('data-ans')); });
    });
    var skipBtn = $('rd-mcq-skip-btn');
    if (skipBtn) skipBtn.addEventListener('click', function () { send(''); });

    var startMs = Date.now();
    mcqTimer = setInterval(function () {
      var elapsed = (Date.now() - startMs) / 1000;
      leftSec = Math.max(0, Math.ceil(totalSec - elapsed));
      var pct = Math.max(0, 1 - elapsed / totalSec);
      if ($('rd-mcq-sec')) $('rd-mcq-sec').textContent = leftSec + 's';
      if ($('rd-mcq-fill')) $('rd-mcq-fill').style.transform = 'scaleX(' + pct.toFixed(3) + ')';
      if (elapsed >= totalSec) send('');
    }, 200);
  }

  function finishActiveCard() {
    if (!activeCard) { playing = false; pumpQueue(); return; }
    var card = activeCard;
    var el = $('rd-active-card');
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function done() {
      fileCardIntoPanel(card);
      activeCard = null;
      playing = false;
      var slot = $('rd-spotlight-slot');
      if (slot && !queue.length && !mcqActive) {
        slot.innerHTML = streamDone
          ? '<p class="rd-idle-hint">All done &rarr; Click <strong>View Result</strong> on the left for graphs, table &amp; Top 5.</p>'
          : '<p class="rd-idle-hint">Analysing next detail...</p>';
      }
      pumpQueue();
    }
    if (el && !reduce) {
      el.classList.remove('is-entering');
      el.classList.add('is-filing');
      setTimeout(done, 440);
    } else done();
  }

  function scheduleFile() {
    clearTimeout(holdTimer);
    if (paused) return;
    holdTimer = setTimeout(finishActiveCard, 3600);
  }

  function pumpQueue() {
    if (playing || mcqActive || !queue.length) return;
    playing = true;
    paused = false;
    activeCard = queue.shift();
    if (window.FeeFitPulseBin) window.FeeFitPulseBin();
    var slot = $('rd-spotlight-slot');
    if (!slot) { fileCardIntoPanel(activeCard); activeCard = null; playing = false; pumpQueue(); return; }
    slot.innerHTML = renderSpotlightHTML(activeCard, false);
    var pauseBtn = slot.querySelector('[data-rd-pause]');
    var skipBtn = slot.querySelector('[data-rd-skip]');
    if (pauseBtn) {
      pauseBtn.addEventListener('click', function () {
        paused = !paused;
        pauseBtn.textContent = paused ? 'Resume' : 'Hold';
        if (paused) clearTimeout(holdTimer); else scheduleFile();
      });
    }
    if (skipBtn) {
      skipBtn.addEventListener('click', function () {
        clearTimeout(holdTimer); paused = false; finishActiveCard();
      });
    }
    scheduleFile();
  }

  var activeWatchdog = null;

  function resetDesk() {
    clearTimeout(holdTimer);
    clearTimeout(activeWatchdog);
    activeWatchdog = null;
    clearInterval(mcqTimer);
    mcqActive = false;
    stopClock();
    if (ctrl) { try { ctrl.abort(); } catch (e) { /* ignore */ } ctrl = null; }
    queue = [];
    playing = false;
    paused = false;
    activeCard = null;
    filedCards = [];
    streamDone = false;
    lastDossier = null;
    updateCount();
    setMetrics({ sitesRead: 0, centresFound: 0 });
    maybeShowResultBtn();
    var list = $('rd-panel-list');
    if (list) list.innerHTML = '<p class="rd-panel-empty" id="rd-panel-empty">Live findings stack here as AI checks local centres, routes, weather &amp; reviews.</p>';
    var slot = $('rd-spotlight-slot');
    if (slot) slot.innerHTML = '<p class="rd-idle-hint">Reading your enquiry... He&rsquo;ll toss each finished note up here.</p>';
  }

  function startSearch() {
    var enq = loadJSON(LS_ENQUIRY);
    renderBrief(enq);
    if (window.FeeFitMountBinBalls) window.FeeFitMountBinBalls();
    if (!enq || !enq.place || !enq.place.name) {
      setStatus('Fill out the Coaching Enquiry Form first.', true);
      return;
    }
    resetDesk();
    startClock();
    var runStartedAt = Date.now();
    setStatus('Reading your brief & sizing up the area...', false);
    ctrl = new AbortController();
    var signal = ctrl.signal;

    function streamPhase(payload) {
      var phaseState = null;
      var doneSweeping = false;
      var sawError = false;
      return fetch('/api/desk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: signal,
      }).then(function (res) {
        if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buf = '';
        function handleLine(line) {
          if (!line.trim()) return;
          var ev;
          try { ev = JSON.parse(line); } catch (e) { return; }
          if (ev.t === 'progress') {
            setStatus(ev.text, false);
            setMetrics(ev.stats);
          } else if (ev.t === 'question') {
            showMCQ(ev.sessionId, ev.question);
          } else if (ev.t === 'card') {
            queue.push(ev);
            pumpQueue();
          } else if (ev.t === 'state') {
            phaseState = ev.state;
            doneSweeping = !!ev.doneSweeping;
          } else if (ev.t === 'result' && ev.dossier) {
            lastDossier = ev.dossier;
            saveJSON(LS_RESULT, ev.dossier);
            setMetrics(ev.dossier.stats);
          } else if (ev.t === 'done') {
            stopClock();
            streamDone = true;
            setMetrics(ev.stats);
            setStatus('Done in ' + fmtClock(ev.elapsedMs || (Date.now() - runStartedAt)) + ' — open Result!', true);
            maybeShowResultBtn();
          } else if (ev.t === 'error') {
            sawError = true;
            stopClock();
            setStatus(ev.message || 'Search had an issue.', true);
          }
        }
        function read() {
          return reader.read().then(function (chunk) {
            if (chunk.done) {
              if (buf.trim()) handleLine(buf);
              return { state: phaseState, doneSweeping: doneSweeping, sawError: sawError };
            }
            buf += decoder.decode(chunk.value, { stream: true });
            var lines = buf.split('\n');
            buf = lines.pop() || '';
            lines.forEach(handleLine);
            return read();
          });
        }
        return read();
      });
    }

    var currentState = null;
    var hardCapHit = false;
    var inSynthesize = false;
    var watchdog = setTimeout(function () {
      if (streamDone || inSynthesize) return;
      hardCapHit = true;
      setStatus('5-minute limit reached — wrapping up final Top 5 result now...', false);
      if (ctrl) { try { ctrl.abort(); } catch (e) {} }
    }, 285000);
    activeWatchdog = watchdog;

    function finishWithSynthesize(stateObj) {
      if (!stateObj || streamDone) return Promise.resolve();
      inSynthesize = true;
      // Fresh controller so an aborted sweep never cancels final synthesis
      ctrl = new AbortController();
      signal = ctrl.signal;
      return streamPhase(Object.assign({}, enq, {
        phase: 'synthesize',
        state: stateObj,
        startedAtMs: runStartedAt,
      }));
    }

    streamPhase(Object.assign({}, enq, { phase: 'discover', startedAtMs: runStartedAt }))
      .then(function (r) {
        if (!r || r.sawError || !r.state) throw new Error('discover failed');
        currentState = r.state;
        var round = 0;
        function nextSweep() {
          if (hardCapHit || signal.aborted) return Promise.resolve();
          var elapsed = Date.now() - runStartedAt;
          var pagesCount = (currentState.pagesRead && currentState.pagesRead.length) || 0;
          if (round >= 6 || elapsed >= 255000 || pagesCount >= 300) {
            return Promise.resolve();
          }
          round++;
          return streamPhase(Object.assign({}, enq, {
            phase: 'sweep',
            state: currentState,
            startedAtMs: runStartedAt,
          })).then(function (sr) {
            if (sr && sr.state) currentState = sr.state;
            if (hardCapHit || (sr && sr.doneSweeping)) return Promise.resolve();
            return nextSweep();
          }).catch(function (err) {
            if (err && err.name === 'AbortError' && !hardCapHit) throw err;
            return Promise.resolve();
          });
        }
        return nextSweep();
      })
      .then(function () {
        if (!currentState) return;
        if (signal.aborted && !hardCapHit) return;
        return finishWithSynthesize(currentState);
      })
      .then(function () {
        clearTimeout(watchdog);
      })
      .catch(function (err) {
        clearTimeout(watchdog);
        if (err && err.name === 'AbortError' && !hardCapHit) return;
        stopClock();
        setStatus('Live search stopped — click Re-run search.', true);
      });
  }

  /* ---------- Visual Result Dossier (Charts + Table + ^/v Accordions — NO Essay!) ---------- */
  function initResultMap(d) {
    var el = $('rs-map');
    if (!el || !window.L) return;
    var pts = [];
    var pc = d.enquiry && d.enquiry.placeCoords;
    if (pc && pc.lat && pc.lon) pts.push({ lat: pc.lat, lon: pc.lon, label: 'You', cls: 'rs-pin-you', name: '' });
    (d.top5 || []).forEach(function (c) {
      if (typeof c.lat === 'number' && typeof c.lon === 'number') pts.push({ lat: c.lat, lon: c.lon, label: String(c.rank), cls: '', name: c.name });
    });
    if (!pts.length) { el.innerHTML = '<p class="rs-meta">Map pins unavailable for this result.</p>'; return; }
    try {
      var map = L.map(el, { scrollWheelZoom: false }).setView([pts[0].lat, pts[0].lon], 12);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap contributors', maxZoom: 19 }).addTo(map);
      var bounds = [];
      pts.forEach(function (p) {
        var icon = L.divIcon({ className: 'rs-pin-wrap ' + p.cls, html: '<span class="rs-pin">' + esc(p.label) + '</span>', iconSize: [26, 26], iconAnchor: [13, 13] });
        var m = L.marker([p.lat, p.lon], { icon: icon }).addTo(map);
        m.bindPopup(p.name ? '<strong>' + esc(p.label) + '. ' + esc(p.name) + '</strong>' : '<strong>Your location</strong>');
        bounds.push([p.lat, p.lon]);
      });
      if (bounds.length > 1) map.fitBounds(bounds, { padding: [24, 24] });
      setTimeout(function () { map.invalidateSize(); }, 60);
    } catch (e) {
      el.innerHTML = '<p class="rs-meta">Map could not load right now — the table below has all distances.</p>';
    }
  }

  function buildClimateSvg(days) {
    if (!days || !days.length) return '<p class="rs-meta">No 5-day forecast available.</p>';
    var w = 320, h = 112, pad = 22;
    var maxT = Math.max.apply(null, days.map(function (d) { return d.max; })) + 2;
    var minT = Math.min.apply(null, days.map(function (d) { return d.min; })) - 2;
    var span = Math.max(4, maxT - minT);
    var step = (w - pad * 2) / Math.max(1, days.length - 1);
    var maxPts = days.map(function (d, i) { return (pad + i * step).toFixed(1) + ',' + (h - 24 - ((d.max - minT) / span) * (h - 42)).toFixed(1); }).join(' ');
    var minPts = days.map(function (d, i) { return (pad + i * step).toFixed(1) + ',' + (h - 24 - ((d.min - minT) / span) * (h - 42)).toFixed(1); }).join(' ');
    var rainBars = days.map(function (d, i) {
      var x = pad + i * step - 10;
      var bh = Math.round((d.rain / 100) * 32);
      return '<rect x="' + x.toFixed(1) + '" y="' + (h - 22 - bh) + '" width="20" height="' + bh + '" fill="#5e8f97" opacity="0.26" rx="1"/>';
    }).join('');
    var labels = days.map(function (d, i) {
      var x = pad + i * step;
      return '<text x="' + x.toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle" font-size="9" fill="#5e5243">' + esc(d.day) + ' ' + d.max + '°</text>';
    }).join('');
    return '<svg class="rs-climate-svg" viewBox="0 0 ' + w + ' ' + h + '">' + rainBars +
      '<polyline fill="none" stroke="#b86a5e" stroke-width="2" points="' + maxPts + '"/>' +
      '<polyline fill="none" stroke="#6b957b" stroke-width="2" stroke-dasharray="3 2" points="' + minPts + '"/>' +
      labels + '</svg>';
  }

  function renderResultPage() {
    var box = $('rs-content');
    if (!box) return;
    var d = lastDossier || loadJSON(LS_RESULT);
    if (!d) {
      box.innerHTML = '<p class="rs-meta">No result yet. Complete the Coaching Enquiry Form first.</p>' +
        '<div class="rs-actions"><a class="rd-link-btn" href="#dashboard">&larr; Enquiry Form</a></div>';
      return;
    }

    var e = d.enquiry || {};
    var tr = d.travelRef || {};
    var budget = Math.max(1, e.budget || 1);
    // Hard rule: never show a centre more than 10 km away (also protects against old saved results).
    var top5 = (d.top5 || []).filter(function (c) { return Number(c.distanceKm) <= 10; });
    top5.forEach(function (c, i) { c.rank = i + 1; });
    if (!top5.length) d = Object.assign({}, d, { top5: [] });
    var angles = d.keyAngles || [];
    var pages = d.pagesRead || [];

    // Chart 1: Travel Cost vs Monthly Budget (light ink washes)
    var travelModes = [
      { label: 'Walk (<1.8k)', val: tr.walk === 0 ? 0 : null, cls: 'ink-sage' },
      { label: 'Bus', val: tr.bus || 0, cls: 'ink-teal' },
      { label: 'Shared Auto', val: tr.sharedAuto || 0, cls: 'ink-ochre' },
      { label: 'Private Auto', val: tr.privateAuto || 0, cls: 'ink-rose' },
      { label: 'Safe Fee Room', val: d.safeFeeRoom || 0, cls: 'ink-slate' },
    ].filter(function (m) { return m.val !== null; });
    var maxBar = Math.max(budget, Math.max.apply(null, travelModes.map(function (m) { return m.val; })));
    var budgetChart = travelModes.map(function (m) {
      var pct = Math.min(100, Math.round((m.val / maxBar) * 100));
      return '<div class="rs-bar-row"><span>' + esc(m.label) + '</span>' +
        '<div class="rs-bar-track"><div class="rs-bar-fill ' + m.cls + '" style="width:' + pct + '%"></div></div>' +
        '<span class="rs-bar-val">' + fmtINR(m.val) + '</span></div>';
    }).join('');

    // Chart 2: Top 5 Evidence Fit Index (light ink)
    var fitColors = ['ink-sage', 'ink-teal', 'ink-ochre', 'ink-slate', 'ink-rose'];
    var fitChart = top5.length
      ? top5.map(function (c, i) {
        return '<div class="rs-bar-row"><span title="' + esc(c.name) + '">' + esc(trunc(c.name, 13)) + '</span>' +
          '<div class="rs-bar-track"><div class="rs-bar-fill ' + fitColors[i % 5] + '" style="width:' + c.fitScore + '%"></div></div>' +
          '<span class="rs-bar-val">' + c.fitScore + '/100</span></div>';
      }).join('')
      : '<p class="rs-meta">No centres to chart yet.</p>';

    // Comparison Table (Top 5)
    var tableHtml = top5.length
      ? '<div class="rs-table-wrap"><table class="rs-table"><thead><tr>' +
          '<th>#</th><th>Centre</th><th>Dist</th><th>Bus / mo</th><th>Auto / mo</th><th>Fit</th><th>Claims</th><th>Ratings*</th><th>Fees*</th>' +
        '</tr></thead><tbody>' +
        top5.map(function (c) {
          var feeTxt = (c.feeMentions && c.feeMentions.length) ? esc(c.feeMentions[0]) + '*' : 'Ask direct';
          var revTxt = (c.ratingMentions && c.ratingMentions.length) ? esc(c.ratingMentions.join(', ')) + '*' : '—';
        return '<tr><td><strong>' + c.rank + '</strong></td><td>' + esc(c.name) + '</td><td>' + fmtKm(c.distanceKm) + '</td>' +
            '<td>~' + fmtINR(c.travel.bus) + '</td><td>~' + fmtINR(c.travel.privateAuto) + '</td>' +
            '<td><strong>' + c.fitScore + '</strong></td><td>' + esc(c.hypeFlag.replace('Marketing hype phrases seen', 'Big claims').replace('Low hype seen', 'Few claims')) + '</td>' +
            '<td>' + revTxt + '</td><td>' + feeTxt + '</td></tr>';
        }).join('') +
        '</tbody></table></div>'
      : '<p class="rs-meta">No mapped centres found in this area.</p>';

    // Expandable ^/v decision cards for Top 5 (#1 expanded by default!)
    var top5Acc = top5.map(function (c, idx) {
      var links = (c.webLinks || []).map(function (l) {
        return '<div><a href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer">' + esc(l.title) + ' &#8599;</a></div>';
      }).join('');
      var prosHtml = (c.pros && c.pros.length)
        ? '<div class="rs-chips">' + c.pros.map(function (p) { return '<span class="rs-chip is-pro">+ ' + esc(p) + '</span>'; }).join('') + '</div>'
        : '';
      var consHtml = (c.cons && c.cons.length)
        ? '<div class="rs-chips">' + c.cons.map(function (p) { return '<span class="rs-chip is-con">! ' + esc(p) + '</span>'; }).join('') + '</div>'
        : '';
      var badge = c.badge ? '<span class="rs-badge">' + esc(c.badge) + '</span>' : '';
      return '<details class="rs-acc"' + (idx === 0 ? ' open' : '') + '>' +
        '<summary>' +
          '<span class="rs-acc-left"><span class="rs-acc-rank">#' + c.rank + '</span>' +
          '<span>' + esc(c.name) + '</span>' + badge +
          '<span class="rs-acc-meta">' + fmtKm(c.distanceKm) + ' &middot; Bus ~' + fmtINR(c.travel.bus) + '/mo &middot; Fit ' + c.fitScore + '/100</span></span>' +
          '<span class="rs-acc-chev" aria-hidden="true">&#9662;</span>' +
        '</summary>' +
        '<div class="rs-acc-body">' +
          prosHtml + consHtml +
          '<dl class="rs-kv">' +
            '<dt>Best for</dt><dd>' + esc(c.why) + '</dd>' +
            '<dt>Getting there</dt><dd>' + esc(c.how) + '</dd>' +
            '<dt>Timing</dt><dd>' + esc(c.when) + '</dd>' +
            '<dt>Location</dt><dd>' + esc(c.where) + (c.phone ? ' · ' + esc(c.phone) : '') + '</dd>' +
            '<dt>Claims check</dt><dd>' + esc(String(c.hypeNote || '').replace('Marketing hype phrases seen', 'Big claims on their pages').replace('Low hype seen', 'Few big claims seen')) + '</dd>' +
            '<dt>Ratings*</dt><dd>' + ((c.ratingMentions && c.ratingMentions.length) ? esc(c.ratingMentions.join(', ')) + ' — seen on read pages, unconfirmed' : 'No rating found on read pages') + '</dd>' +
            '<dt>Fees*</dt><dd>' + ((c.feeMentions && c.feeMentions.length) ? esc(c.feeMentions.join(', ')) + ' — unconfirmed, verify in writing' : 'Ask direct — no fee found on read pages') + '</dd>' +
            (links ? '<dt>Links</dt><dd>' + links + '</dd>' : '') +
          '</dl>' +
        '</div>' +
      '</details>';
    }).join('');

    // Why / How / When / Where short cards (now rendered in the dossier!)
    var anglesHtml = angles.length
      ? '<section class="rs-sec"><h3>AI Reasoning — Why / How / When / Where</h3><div class="rs-angles-grid">' +
        angles.map(function (x) {
          return '<div class="rs-angle-card"><b>' + esc(x.q) + '</b><p>' + esc(x.a) + '</p></div>';
        }).join('') +
        '</div></section>'
      : '';

    // AI Gut Verdict Hero Banner + Skeptic Caution
    var top1 = top5[0] || null;
    var bestModeTxt = top1
      ? (top1.distanceKm <= 1.8 ? 'Walk (' + fmtKm(top1.distanceKm) + ', ₹0)' : 'Bus (~' + fmtINR(top1.travel.bus) + '/mo)')
      : '—';
    var verdictHtml = '<section class="rs-verdict-hero">' +
      '<div class="rs-verdict-top">' +
        '<span class="rs-verdict-stamp">AI GUT VERDICT</span>' +
        (top1 ? '<span class="rs-verdict-pick">#1: ' + esc(top1.name) + ' &middot; ' + fmtKm(top1.distanceKm) + ' &middot; ' + esc(bestModeTxt) + '</span>' : '') +
      '</div>' +
      '<p class="rs-verdict-summary">' + esc(d.gutSummary || (top1 ? top1.why : 'Completed live area, weather, commute & coaching review checks.')) + '</p>' +
      (d.skepticNote ? '<div class="rs-fact is-warn"><strong>Skeptic Check:</strong> ' + esc(d.skepticNote) + '</div>' : '') +
    '</section>';

    // Questions to ask before paying
    var qs = Array.isArray(d.askQuestions) ? d.askQuestions : [];
    var questionsHtml = qs.length
      ? '<section class="rs-sec"><h3>Ask Before Paying A Rupee</h3><div class="rs-questions-box"><ol class="rs-q-list">' +
        qs.map(function (q) { return '<li>' + esc(q) + '</li>'; }).join('') +
        '</ol></div></section>'
      : '';

    // AI Thinking Trail (live gut notes captured during research)
    var gutNotes = Array.isArray(d.gutNotes) ? d.gutNotes : [];
    var gutTrailAcc = gutNotes.length
      ? '<details class="rs-acc"><summary><span class="rs-acc-left"><span>AI Thinking Trail</span>' +
        '<span class="rs-acc-meta">' + gutNotes.length + ' live observations</span></span>' +
        '<span class="rs-acc-chev" aria-hidden="true">&#9662;</span></summary>' +
        '<div class="rs-acc-body"><ul class="rs-list">' +
        gutNotes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') +
        '</ul></div></details>'
      : '';

    // Collapsible sources (^/v)
    var pagesAcc = '<details class="rs-acc"><summary><span class="rs-acc-left"><span>Sources Checked</span>' +
      '<span class="rs-acc-meta">' + pages.length + ' public pages read</span></span>' +
      '<span class="rs-acc-chev" aria-hidden="true">&#9662;</span></summary>' +
      '<div class="rs-acc-body">' +
      (pages.length ? '<div class="rs-links">' + pages.map(function (p) {
        var fp = (p.feeMentions && p.feeMentions.length) ? '<span class="rs-fee-pill">unconfirmed: ' + esc(p.feeMentions.join(', ')) + '</span>' : '';
        return '<div class="rs-link-item"><a href="' + esc(p.url) + '" target="_blank" rel="noopener noreferrer">' + esc(p.title) + ' &#8599;</a>' + fp + '<small>' + esc(p.host) + '</small></div>';
      }).join('') + '</div>' : '<p>Search pages were busy, so centres come from AI research. Always verify the address, batch and fee in person.</p>') +
      '</div></details>';

    box.innerHTML =
      '<img class="rs-seal" src="stamp-logo.webp?v=2" alt="Verified FeeFit" width="92" height="92" draggable="false">' +
      '<p class="rs-kicker">FeeFit Visual Research Dossier</p>' +
      '<h1 class="rs-title">' + esc(e.placeName || 'Your Area') + '</h1>' +
      '<p class="rs-meta">' + esc(e.classExam || '') + ' · ' + esc(e.subjects || '') + (e.notes ? ' · Note: ' + esc(trunc(e.notes, 70)) : '') + ' · ' + fmtClock(d.elapsedMs || 0) + '</p>' +
      '<div class="rs-rule"></div>' +

      verdictHtml +

      '<div class="rs-grid-stats">' +
        '<div class="rs-stat"><b>' + fmtINR(e.budget || 0) + '</b><span>Budget / mo</span></div>' +
        '<div class="rs-stat"><b>~' + fmtINR(d.safeFeeRoom || 0) + '</b><span>Safe Fee Room</span></div>' +
        '<div class="rs-stat"><b>' + (d.centresTotal || 0) + '</b><span>Centres Found</span></div>' +
        '<div class="rs-stat"><b>' + (d.climate ? d.climate.temp + '°C' : '—') + '</b><span>Weather Now</span></div>' +
        '<div class="rs-stat"><b>' + (d.aqi ? 'AQI ' + d.aqi.aqi : '—') + '</b><span>' + esc(d.aqi ? d.aqi.band : 'Air') + '</span></div>' +
        '<div class="rs-stat"><b>' + (d.terrain ? d.terrain.centerM + 'm' : '—') + '</b><span>' + esc(d.terrain ? d.terrain.kind : 'Terrain') + '</span></div>' +
      '</div>' +

      anglesHtml +

      '<section class="rs-sec"><h3>Top 5 Ranked For You</h3>' + tableHtml + top5Acc + '</section>' +

      '<div class="rs-charts">' +
        '<div class="rs-chart-box"><h3 class="rs-chart-title">Budget &amp; Travel Alternatives (/mo)</h3>' + budgetChart + '</div>' +
        '<div class="rs-chart-box"><h3 class="rs-chart-title">Top 5 Fit Index (evidence-based)</h3>' + fitChart + '</div>' +
      '</div>' +

      '<div class="rs-charts">' +
        '<div class="rs-chart-box"><h3 class="rs-chart-title">5-Day Weather &amp; Rain Risk</h3>' + buildClimateSvg(d.climate && d.climate.days) + '</div>' +
        '<div class="rs-chart-box"><h3 class="rs-chart-title">Nearest Transit</h3>' +
          ((d.stations || []).length
            ? '<ul class="rs-list">' + d.stations.slice(0, 4).map(function (s) { return '<li>' + esc(s.name) + ' (' + esc(s.kind) + ') — ' + fmtKm(s.distanceKm) + '</li>'; }).join('') + '</ul>'
            : '<p class="rs-meta">' + (d.busCount ? d.busCount + ' bus stops within 1.5 km.' : 'No live rail nodes returned.') + '</p>') +
        '</div>' +
      '</div>' +

      '<section class="rs-sec"><h3>Map — Top 5 vs Your Location</h3><div id="rs-map" class="rs-map"></div></section>' +
      questionsHtml +
      '<section class="rs-sec"><h3>Research Audit &amp; Sources</h3>' + gutTrailAcc + pagesAcc + '</section>' +

      '<p class="rs-meta" style="opacity:.65;font-size:.66rem;">*Fit Index uses proximity, contacts, web evidence, rating mentions &amp; claims cues. Ratings/Fees marked * come directly from read public pages (unconfirmed) — never invented; confirm in writing before paying.</p>' +

      '<div class="rs-actions">' +
        '<a class="rd-link-btn" href="#research">&larr; Back to Desk</a>' +
        '<a class="rd-link-btn" href="#dashboard">Edit Enquiry</a>' +
        '<button type="button" class="rd-link-btn" id="rs-print-btn">Print / PDF</button>' +
        '<span class="rd-link-btn" style="opacity:.65;cursor:default">Scam Finder &middot; Soon</span>' +
      '</div>';

    var printBtn = $('rs-print-btn');
    if (printBtn) printBtn.addEventListener('click', function () { window.print(); });
    initResultMap(d);
  }

  document.addEventListener('DOMContentLoaded', function () {
    var rerun = $('rd-rerun-btn');
    if (rerun) rerun.addEventListener('click', startSearch);
    var resBtn = $('rd-result-btn');
    if (resBtn) resBtn.addEventListener('click', function () { location.hash = 'result'; });
  });

  window.FeeFitResearchDesk = {
    markFresh: function () { needsFresh = true; },
    enter: function () {
      var enq = loadJSON(LS_ENQUIRY);
      renderBrief(enq);
      if (window.FeeFitMountBinBalls) window.FeeFitMountBinBalls();
      if (needsFresh || (!filedCards.length && !playing && !queue.length && !streamDone)) {
        needsFresh = false;
        startSearch();
      } else maybeShowResultBtn();
    },
    renderResult: renderResultPage,
    restart: startSearch
  };
})();
