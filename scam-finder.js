/* =====================================================================
   FeeFit Scam Finder — live AI desk (browser side)
   Scope: only the #view-scam section of the Studio. Everything else on
   the site is untouched.

   Reads the NDJSON stream from POST /api/scam/scan and renders every
   piece of output as structured paper UI (stamps, meters, cards, chips).
   No free-text dumps: the AI reply is JSON and each field has its own
   component.
   ===================================================================== */
'use strict';
(function () {
  var LS_OFFER = 'feefit_scam_offer_v1', LS_CENTRE = 'feefit_scam_centre_v1',
      LS_FEE = 'feefit_scam_fee_v1', LS_FLAGS = 'feefit_scam_v1', LS_AUTO = 'feefit_scam_auto_v1';

  var FLAGS = [
    'Asked for full-year fee or big advance before classes',
    'No receipt or enrolment slip after paying',
    'Promised guaranteed marks, rank or selection',
    'Fee went up after I paid the deposit',
    'Pushed me to join the same day ("discount ends today")',
    'No fixed address I could visit',
    'Phone number does not work or kept changing',
    'Could not find the centre by name on a map'
  ];

  var SAMPLES = {
    pressure: {
      offer: 'Admission open for Class 10 batch! 100% result guaranteed. Fee ₹4,500/month — pay today in cash and get 20% off. Only 3 seats left! Call 98xxxxxx. No refund after admission.',
      centre: '', fee: ''
    },
    calm: {
      offer: 'Dear parents, admissions are open for Class 8 to 10 Maths and Science batches from 1 July. Fee is ₹3,000 per month, paid by cheque or UPI after a receipt. You can visit the centre with your child and attend one free demo class. Please call the front desk between 10 am and 5 pm for the full fee structure.',
      centre: '', fee: ''
    }
  };

  var LENS_META = {
    pressure: { label: 'Pressure lens', icon: '<svg class="sf-lens-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>' },
    promise: { label: 'Promise lens', icon: '<svg class="sf-lens-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="5"/><path d="M8.5 13.5 7 21l5-3 5 3-1.5-7.5"/></svg>' },
    money: { label: 'Money lens', icon: '<svg class="sf-lens-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h10M7 9h10M16 5c0 4-3.5 4.6-8 4.6L16 20"/></svg>' },
    trust: { label: 'Trust lens', icon: '<svg class="sf-lens-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/></svg>' }
  };
  var BAND_LABEL = { high: 'High warning signs', caution: 'Be careful', low: 'Few warning signs' };
  var CLAIM_KIND_LABEL = { fee: 'Fee', promise: 'Promise', urgency: 'Urgency', discount: 'Discount', payment: 'Payment', authority: 'Authority', refund: 'Refund', contact: 'Contact', legal: 'Legal', other: 'Other' };
  var MESSAGE_TYPE_LABEL = { whatsapp: 'WhatsApp', sms: 'SMS', advertisement: 'Ad', email: 'Email', 'phone-script': 'Call script', other: 'Message' };

  /* ---------- tiny helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function loadJSON(key, fb) { try { var v = JSON.parse(localStorage.getItem(key)); return v === null || v === undefined ? fb : v; } catch (e) { return fb; } }
  function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  function fmtINR(v) { return '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN'); }
  function fmtMs(ms) { ms = Number(ms) || 0; return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms) + 'ms'; }
  function providerShort(p) { return String(p || '').replace(/^TokenHarbor$/, 'TokenHarbor'); }
  function words(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function ctx() {
    var c = window.FeeFitContext;
    if (c && typeof c.getBudget === 'function') return c;
    return { getBudget: function () { return 0; }, getWhy: function () { return ''; }, getArea: function () { return { place: '', radiusKm: 5, centres: [] }; } };
  }

  /* ---------- state ---------- */
  var S = {
    built: false,
    offer: '', centre: '', feeRaw: '', flags: [], auto: true,
    centreAutofilled: false, feeAutofilled: false,
    status: null, statusLoading: false,
    stages: [], stageState: {}, startedAt: 0, elapsedMs: 0, timer: null, _doneCount: 0,
    scanning: false, reqId: 0, abort: null, lastSig: '', nudgeTimer: null,
    checks: null, reader: null, lenses: {}, liveSignals: [], verdict: null, error: null
  };

  var els = {};

  /* ---------- build / restore ---------- */
  function init() {
    els.result = $('sf-result');
    els.pipeline = $('sf-pipeline');
    els.board = $('sf-board');
    els.boardSub = $('sf-board-sub');
    els.offer = $('scam-offer');
    els.centre = $('scam-centre');
    els.fee = $('scam-fee');
    els.flags = $('scam-checklist');
    els.btn = $('scam-ai-btn');
    els.btnLabel = $('scam-ai-btn-label');
    els.autoBtn = $('sf-auto-btn');
    els.count = $('sf-count');
    els.feeVerdict = $('scam-fee-verdict');
    els.budgetNote = $('sf-budget-note');
    els.centreFound = $('sf-centre-found');
    els.feeFound = $('sf-fee-found');
    els.live = $('sf-live');
    els.liveText = $('sf-live-text');
    if (!els.result || !els.offer) return;
    S.built = true;

    // restore saved drafts (same keys the old panel used, so nothing is lost)
    S.offer = String(loadJSON(LS_OFFER, '') || '').slice(0, 3000);
    S.centre = String(loadJSON(LS_CENTRE, '') || '').slice(0, 80);
    S.feeRaw = String(loadJSON(LS_FEE, '') == null ? '' : loadJSON(LS_FEE, ''));
    var savedFlags = loadJSON(LS_FLAGS, []);
    S.flags = (Array.isArray(savedFlags) ? savedFlags : []).filter(function (i) { return typeof i === 'number' && i >= 0 && i < FLAGS.length; });
    var savedAuto = loadJSON(LS_AUTO, true);
    S.auto = savedAuto !== false;
    els.offer.value = S.offer;
    els.centre.value = S.centre;
    els.fee.value = S.feeRaw;
    updateCount();
    updateAutoBtn();
    renderFlags();
    updateFeeVerdict();

    // events
    els.offer.addEventListener('input', function () {
      S.offer = this.value.slice(0, 3000);
      saveJSON(LS_OFFER, S.offer);
      updateCount();
      onUserEdit();
    });
    els.centre.addEventListener('input', function () {
      S.centre = this.value.trim().slice(0, 80);
      saveJSON(LS_CENTRE, S.centre);
      if (S.centreAutofilled) { S.centreAutofilled = false; if (els.centreFound) els.centreFound.hidden = true; }
      onUserEdit(700);
    });
    els.fee.addEventListener('input', function () {
      S.feeRaw = this.value;
      if (S.feeAutofilled) { S.feeAutofilled = false; if (els.feeFound) els.feeFound.hidden = true; }
      updateFeeVerdict(true);
      onUserEdit(750);
    });
    els.fee.addEventListener('change', function () { saveJSON(LS_FEE, S.feeRaw); updateFeeVerdict(); onUserEdit(350); });

    els.flags.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-flag]') : null;
      if (!b) return;
      var k = parseInt(b.getAttribute('data-flag'), 10);
      var at = S.flags.indexOf(k);
      if (at > -1) S.flags.splice(at, 1); else S.flags.push(k);
      saveJSON(LS_FLAGS, S.flags);
      renderFlags();
      onUserEdit(450);
    });

    els.btn.addEventListener('click', function () { runScan('manual'); });
    els.autoBtn.addEventListener('click', function () {
      S.auto = !S.auto;
      saveJSON(LS_AUTO, S.auto);
      updateAutoBtn();
      if (S.auto) onUserEdit(150);
    });
    var pasteBtn = $('sf-paste-btn');
    if (pasteBtn) pasteBtn.addEventListener('click', pasteFromClipboard);
    var clearBtn = $('sf-clear-btn');
    if (clearBtn) clearBtn.addEventListener('click', clearAll);
    document.querySelectorAll('[data-sf-sample]').forEach(function (b) {
      b.addEventListener('click', function () { loadSample(b.getAttribute('data-sf-sample')); });
    });

    els.result.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var copyBtn = t.closest('[data-copy-q]');
      if (copyBtn) { copyQuestion(copyBtn); return; }
      var copyAll = t.closest('#sf-copy-all');
      if (copyAll) { copyAllQuestions(copyAll); return; }
      var retry = t.closest('#sf-retry');
      if (retry) { runScan('manual'); }
    });

    renderPipeline();
    renderResult();
  }

  function onUserEdit(delay) {
    if (els.board) els.board.classList.add('is-stale');
    if (!S.auto) return;
    clearTimeout(S.autoTimer);
    S.autoTimer = setTimeout(function () {
      var p = buildPayload();
      if (!hasMinimum(p)) return;
      if (sigOf(p) === S.lastSig && (S.scanning || S.verdict)) { if (els.board) els.board.classList.remove('is-stale'); return; }
      runScan('auto');
    }, delay == null ? 900 : delay);
  }

  function updateCount() { if (els.count) els.count.textContent = (S.offer || '').length + ' / 3000'; }
  function updateAutoBtn() {
    if (!els.autoBtn) return;
    els.autoBtn.classList.toggle('is-on', S.auto);
    els.autoBtn.setAttribute('aria-pressed', S.auto ? 'true' : 'false');
    els.autoBtn.title = S.auto ? 'Auto-scan is on — scans as you paste or change a field' : 'Auto-scan is off — press Scan when ready';
  }

  function renderFlags() {
    if (!els.flags) return;
    els.flags.innerHTML = FLAGS.map(function (text, i) {
      var on = S.flags.indexOf(i) > -1;
      return '<button type="button" class="sf-flag" data-flag="' + i + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(text) + '</button>';
    }).join('');
  }

  function parseFee() {
    var v = parseFloat(els.fee ? els.fee.value : S.feeRaw);
    return isFinite(v) && v >= 0 ? Math.round(v) : null;
  }

  function updateFeeVerdict(silentSave) {
    if (!els.feeVerdict) return;
    var budget = Number(ctx().getBudget()) || 0;
    var v = parseFee();
    var cls = 'sf-stamp sf-stamp-idle', txt = 'Add fee to compare';
    if (v !== null) {
      if (silentSave) saveJSON(LS_FEE, els.fee.value);
      if (budget <= 0) { cls = 'sf-stamp sf-stamp-idle'; txt = 'Fee: ' + fmtINR(v) + ' / month'; }
      else if (v <= budget) { cls = 'sf-stamp sf-stamp-ok'; txt = 'Within budget'; }
      else { cls = 'sf-stamp sf-stamp-bad'; txt = fmtINR(v - budget) + ' over'; }
    }
    els.feeVerdict.className = cls;
    els.feeVerdict.textContent = txt;
    if (els.budgetNote) {
      els.budgetNote.textContent = budget > 0 ? 'Your budget: ' + fmtINR(budget) + ' / month' : 'No budget set yet — add one in Coaching Finder';
    }
  }

  function clearAll() {
    if (S.abort) { try { S.abort.abort(); } catch (e) {} }
    S.reqId++;
    S.scanning = false; stopTimer();
    S.offer = ''; S.centre = ''; S.feeRaw = ''; S.flags = [];
    S.checks = null; S.reader = null; S.lenses = {}; S.liveSignals = []; S.verdict = null; S.error = null;
    S.stages = []; S.stageState = {}; S.lastSig = ''; S.elapsedMs = 0;
    S.centreAutofilled = false; S.feeAutofilled = false;
    els.offer.value = ''; els.centre.value = ''; els.fee.value = '';
    if (els.centreFound) els.centreFound.hidden = true;
    if (els.feeFound) els.feeFound.hidden = true;
    saveJSON(LS_OFFER, ''); saveJSON(LS_CENTRE, ''); saveJSON(LS_FEE, ''); saveJSON(LS_FLAGS, []);
    if (els.board) els.board.classList.remove('is-stale');
    updateCount(); renderFlags(); updateFeeVerdict(); setBusy(false); renderPipeline(); renderResult();
    els.offer.focus();
  }

  function pasteFromClipboard() {
    var btn = $('sf-paste-btn');
    if (!navigator.clipboard || !navigator.clipboard.readText) { els.offer.focus(); return; }
    var old = btn ? btn.textContent : '';
    navigator.clipboard.readText().then(function (text) {
      text = String(text || '').slice(0, 3000);
      if (!text) return;
      els.offer.value = text;
      S.offer = text;
      saveJSON(LS_OFFER, S.offer);
      updateCount();
      onUserEdit(250);
    }, function () {
      if (btn) { btn.textContent = 'Press Ctrl+V'; setTimeout(function () { btn.textContent = old; }, 1600); }
      els.offer.focus();
    });
  }

  function loadSample(key) {
    var s = SAMPLES[key]; if (!s) return;
    S.offer = s.offer; S.centre = s.centre; S.feeRaw = s.fee; S.flags = [];
    els.offer.value = S.offer; els.centre.value = S.centre; els.fee.value = S.feeRaw;
    if (els.centreFound) els.centreFound.hidden = true;
    if (els.feeFound) els.feeFound.hidden = true;
    saveJSON(LS_OFFER, S.offer); saveJSON(LS_CENTRE, S.centre); saveJSON(LS_FEE, S.feeRaw); saveJSON(LS_FLAGS, []);
    updateCount(); renderFlags(); updateFeeVerdict();
    runScan('sample');
    if (window.innerWidth < 1060 && els.board) {
      setTimeout(function () { els.board.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 80);
    }
  }

  /* ---------- AI desk status ---------- */
  function loadStatus() {
    if (S.statusLoading) return;
    S.statusLoading = true;
    if (els.liveText) els.liveText.textContent = 'Checking the AI desk…';
    fetch('/api/scam/status', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) {
      S.statusLoading = false;
      S.status = j;
      if (els.live) {
        els.live.classList.remove('is-off');
        els.live.classList.toggle('is-live', !!j.configured);
        if (!j.configured) els.live.classList.add('is-off');
      }
      if (els.liveText) {
        els.liveText.textContent = j.configured
          ? 'AI desk live · ' + j.modelCount + ' models · ' + j.providerCount + ' providers'
          : 'AI desk has no keys — add them to .env and restart';
      }
    }).catch(function () {
      S.statusLoading = false;
      S.status = null;
      if (els.live) { els.live.classList.remove('is-live'); els.live.classList.add('is-off'); }
      if (els.liveText) els.liveText.textContent = 'AI desk offline — start the app with npm start';
    });
  }

  /* ---------- payload ---------- */
  function buildPayload() {
    var c = ctx();
    var area = c.getArea ? c.getArea() : { place: '', radiusKm: 5, centres: [] };
    var centre = (els.centre ? els.centre.value : S.centre).trim().slice(0, 80);
    return {
      offer: (els.offer ? els.offer.value : S.offer).slice(0, 3000),
      centre: centre,
      fee: parseFee(),
      budget: Number(c.getBudget()) || 0,
      why: c.getWhy ? c.getWhy() : '',
      ticks: S.flags.slice().sort(function (a, b) { return a - b; }).map(function (i) { return FLAGS[i]; }).filter(Boolean),
      area: {
        place: area.place || '',
        radiusKm: area.radiusKm || 5,
        centres: (area.centres || []).slice(0, 80).map(function (x) { return { name: x.name, distanceKm: x.distanceKm, hasContact: !!x.hasContact }; })
      }
    };
  }
  function hasMinimum(p) {
    return p.offer.trim().length >= 12 || p.ticks.length > 0 || p.centre.length >= 3 || p.fee !== null;
  }
  function sigOf(p) {
    return JSON.stringify([p.offer.trim(), p.centre, p.fee, p.budget, p.why, p.ticks, p.area.place, p.area.radiusKm, p.area.centres.length]);
  }

  /* ---------- scanning ---------- */
  function setBusy(busy, hasResult) {
    if (!els.btn) return;
    els.btn.disabled = !!busy;
    els.btn.classList.toggle('is-busy', !!busy);
    if (els.btnLabel) els.btnLabel.textContent = busy ? 'AI desk is reading…' : (hasResult || S.verdict ? 'Re-scan with AI' : 'Scan this offer with AI');
  }
  function startTimer() {
    stopTimer();
    S.timer = setInterval(tickClock, 120);
  }
  function stopTimer() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }
  function tickClock() {
    var el = $('sf-progress-text');
    if (!el) return;
    var total = S.stages.length || 7;
    var secs = ((Date.now() - S.startedAt) / 1000).toFixed(1);
    el.textContent = S._doneCount + ' / ' + total + ' AI passes · ' + secs + 's';
  }

  function nudgeBoard(message) {
    if (els.boardSub) {
      if (!els.boardSub.getAttribute('data-default')) els.boardSub.setAttribute('data-default', els.boardSub.textContent);
      els.boardSub.textContent = message;
      clearTimeout(S.nudgeTimer);
      S.nudgeTimer = setTimeout(function () { els.boardSub.textContent = els.boardSub.getAttribute('data-default'); }, 3500);
    }
    if (els.offer) els.offer.focus();
  }

  function runScan(trigger) {
    if (!S.built) return;
    var payload = buildPayload();
    if (!hasMinimum(payload)) {
      if (trigger !== 'auto') nudgeBoard('Paste a message or tap a flag first — the AI needs something to read.');
      if (els.board) els.board.classList.remove('is-stale');
      return;
    }
    var sig = sigOf(payload);
    S.lastSig = sig;
    if (S.abort) { try { S.abort.abort(); } catch (e) {} }
    S.abort = new AbortController();
    var reqId = ++S.reqId;

    S.scanning = true; S.error = null; S.verdict = null; S.reader = null; S.lenses = {};
    S.liveSignals = []; S.checks = null; S.stages = []; S.stageState = {};
    S.startedAt = Date.now(); S.elapsedMs = 0; S._doneCount = 0;
    S.centreAutofilled = false; S.feeAutofilled = false;
    if (els.centreFound) els.centreFound.hidden = true;
    if (els.feeFound) els.feeFound.hidden = true;
    if (els.board) els.board.classList.remove('is-stale');
    setBusy(true, true);
    renderPipeline();
    renderResult();
    startTimer();

    fetch('/api/scam/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: S.abort.signal
    }).then(function (res) {
      if (reqId !== S.reqId) return;
      if (!res.ok) {
        throw new Error(res.status === 404
          ? 'The AI desk route is not on this server. Run the app with “npm start” so /api/scam/scan is available.'
          : 'The AI desk answered with an error (HTTP ' + res.status + '). Try again in a moment.');
      }
      if (!res.body || !res.body.getReader) {
        return res.text().then(function (t) {
          if (reqId !== S.reqId) return;
          String(t || '').split('\n').forEach(function (l) { handleLine(l, reqId); });
          finishStream(reqId);
        });
      }
      var reader = res.body.getReader();
      var dec = new TextDecoder();
      var buf = '';
      function pump() {
        return reader.read().then(function (r) {
          if (reqId !== S.reqId) { try { reader.cancel(); } catch (e) {} return; }
          if (r.done) {
            buf += dec.decode();
            if (buf.trim()) String(buf).split('\n').forEach(function (l) { handleLine(l, reqId); });
            finishStream(reqId);
            return;
          }
          buf += dec.decode(r.value, { stream: true });
          var i;
          while ((i = buf.indexOf('\n')) > -1) {
            handleLine(buf.slice(0, i), reqId);
            buf = buf.slice(i + 1);
            if (reqId !== S.reqId) return;
          }
          return pump();
        });
      }
      return pump();
    }).catch(function (err) {
      if (reqId !== S.reqId) return;
      if (err && err.name === 'AbortError') return;
      S.error = { code: 'network', message: (err && err.message) || 'The AI desk could not be reached. Check your connection and try again.' };
      S.scanning = false; S.elapsedMs = Date.now() - S.startedAt;
      stopTimer(); setBusy(false, true); markRunningStages('error'); renderPipeline(); renderResult();
    });
  }

  function finishStream(reqId) {
    if (reqId !== S.reqId) return;
    S.scanning = false;
    if (!S.elapsedMs) S.elapsedMs = Date.now() - S.startedAt;
    stopTimer(); setBusy(false, true); renderPipeline();
    if (!S.verdict && !S.error) {
      S.error = { code: 'empty_stream', message: 'The AI desk closed the connection before sending a verdict. Nothing was made up — try again.' };
      markRunningStages('error');
      renderPipeline(); renderResult();
    }
  }

  function markRunningStages(status) {
    Object.keys(S.stageState).forEach(function (k) {
      if (S.stageState[k].status === 'start') S.stageState[k] = Object.assign({}, S.stageState[k], { status: status || 'error', sub: 'stopped' });
    });
  }

  function handleLine(line, reqId) {
    line = String(line || '').trim();
    if (!line) return;
    var ev;
    try { ev = JSON.parse(line); } catch (e) { return; }
    if (!ev || !ev.t) return;
    if (reqId !== S.reqId) return;
    switch (ev.t) {
      case 'start':
        S.stages = Array.isArray(ev.stages) ? ev.stages : [];
        renderPipeline();
        break;
      case 'stage':
        S.stageState[ev.id] = ev;
        renderPipeline();
        break;
      case 'checks':
        S.checks = ev.data;
        if (!S.verdict) renderResult();
        break;
      case 'reader':
        S.reader = ev.data;
        applyReaderAutofill(ev.data);
        if (!S.verdict) renderResult();
        break;
      case 'lens':
        S.lenses[ev.id] = ev.data;
        (ev.data.signals || []).forEach(function (s, i) { S.liveSignals.push(Object.assign({ id: 'L-' + ev.id + '-' + i }, s)); });
        if (!S.verdict) renderResult();
        break;
      case 'verdict':
        S.verdict = ev.data;
        S.liveSignals = (ev.data.signals || []).slice();
        if (ev.data.checks) S.checks = ev.data.checks;
        if (ev.data.reader) S.reader = ev.data.reader;
        if (!ev.data.elapsedMs) ev.data.elapsedMs = Date.now() - S.startedAt;
        if (!S.elapsedMs) S.elapsedMs = ev.data.elapsedMs;
        renderResult();
        break;
      case 'done':
        S.elapsedMs = ev.elapsedMs || (Date.now() - S.startedAt);
        S.scanning = false;
        stopTimer(); setBusy(false, true); renderPipeline();
        break;
      case 'error':
        S.error = { code: ev.code || 'error', message: ev.message || 'The scan failed.' };
        S.scanning = false; S.elapsedMs = Date.now() - S.startedAt;
        stopTimer(); setBusy(false, true); markRunningStages('error'); renderPipeline(); renderResult();
        break;
      default: break;
    }
  }

  function applyReaderAutofill(d) {
    if (!d) return;
    if (els.centre && !els.centre.value.trim() && d.centreName) {
      els.centre.value = d.centreName;
      S.centre = d.centreName;
      saveJSON(LS_CENTRE, d.centreName);
      S.centreAutofilled = true;
      if (els.centreFound) els.centreFound.hidden = false;
    }
    if (els.fee && !els.fee.value.trim() && Array.isArray(d.fees) && d.fees.length) {
      var pick = null;
      for (var i = 0; i < d.fees.length; i++) { if (d.fees[i] && d.fees[i].amount != null && d.fees[i].period === 'month') { pick = d.fees[i]; break; } }
      if (!pick) { for (var j = 0; j < d.fees.length; j++) { if (d.fees[j] && d.fees[j].amount != null) { pick = d.fees[j]; break; } } }
      if (pick) {
        els.fee.value = String(pick.amount);
        S.feeRaw = String(pick.amount);
        saveJSON(LS_FEE, S.feeRaw);
        S.feeAutofilled = true;
        if (els.feeFound) els.feeFound.hidden = false;
        updateFeeVerdict();
      }
    }
  }

  /* ---------- pipeline rendering ---------- */
  function renderPipeline() {
    if (!els.pipeline) return;
    if (!S.stages.length) { els.pipeline.hidden = true; els.pipeline.innerHTML = ''; return; }
    els.pipeline.hidden = false;
    var total = S.stages.length, done = 0, running = null, last = null;
    var tokens = S.stages.map(function (st) {
      var ss = S.stageState[st.id] || {};
      var cls = 'sf-stage';
      if (ss.status === 'start') { cls += ' is-run'; running = st; }
      else if (ss.status === 'done') { cls += ' is-done'; done++; last = ss; }
      else if (ss.status === 'error') { cls += ' is-error'; done++; last = ss; }
      else if (ss.status === 'skip') { cls += ' is-skip'; done++; }
      var tip = st.title + (st.lens ? ' — ' + st.lens : '');
      if (ss.provider && ss.model) tip += ' · ' + ss.provider + ' / ' + ss.model + (ss.ms ? ' · ' + fmtMs(ss.ms) : '');
      return '<span class="' + cls + '" title="' + esc(tip) + '"><span class="sf-stage-dot"></span>' + esc(st.title) + '</span>';
    }).join('');
    S._doneCount = done;
    var pct = total ? Math.round((done / total) * 100) : 0;
    var secs = (((S.scanning ? Date.now() - S.startedAt : (S.elapsedMs || 0))) / 1000).toFixed(1);
    var line = '';
    if (S.scanning && running) line = 'Working on: ' + running.title + (running.lens ? ' — ' + running.lens : '');
    else if (last && last.sub) line = last.sub;
    els.pipeline.innerHTML =
      '<div class="sf-stages">' + tokens + '</div>' +
      '<div class="sf-progress-row">' +
        '<div class="sf-progress-track" role="progressbar" aria-label="AI passes complete" aria-valuemin="0" aria-valuemax="' + total + '" aria-valuenow="' + done + '"><div class="sf-progress-fill" style="width:' + pct + '%"></div></div>' +
        '<span class="sf-progress-text" id="sf-progress-text">' + done + ' / ' + total + ' AI passes · ' + secs + 's</span>' +
      '</div>' +
      (line ? '<div class="sf-progress-model" title="' + esc(line) + '">' + esc(line) + '</div>' : '');
  }

  /* ---------- result root ---------- */
  function setBoardSub(text) {
    if (!els.boardSub) return;
    if (!els.boardSub.getAttribute('data-default')) els.boardSub.setAttribute('data-default', els.boardSub.textContent);
    els.boardSub.textContent = text;
  }

  function renderResult() {
    if (!els.result) return;
    var html;
    if (S.error) {
      html = buildErrorHtml();
      setBoardSub('Scan stopped — nothing was made up.');
    } else if (!S.verdict && !S.reader && !S.checks && !S.liveSignals.length) {
      html = buildIdleHtml();
      setBoardSub('Seven AI passes, four angles, one stamped sheet.');
    } else {
      var parts = [];
      if (S.verdict) parts.push(buildTicketHtml(S.verdict));
      else parts.push(buildSkeletonTicket());
      if (S.checks) parts.push(buildChecksHtml(S.checks));
      parts.push(buildEvidenceHtml());
      if (S.reader) parts.push(buildAnatomyHtml(S.reader));
      if (S.verdict) parts.push(buildAdviceHtml(S.verdict));
      else parts.push(buildSkeletonSections());
      html = parts.filter(Boolean).join('');
      setBoardSub(S.verdict ? 'Stamped verdict · quotes checked word-for-word' : 'Reading with the AI desk — cards appear as each pass finishes');
    }
    els.result.innerHTML = html;
    afterRender();
  }

  function afterRender() {
    animateGauge();
    if (els.btnLabel) {
      if (S.scanning) els.btnLabel.textContent = 'AI desk is reading…';
      else els.btnLabel.textContent = (S.verdict || S.lastSig) ? 'Re-scan with AI' : 'Scan this offer with AI';
    }
  }

  function animateGauge() {
    var g = els.result.querySelector('.sf-gauge-fill');
    if (!g) return;
    var target = Number(g.getAttribute('data-score') || 0);
    var numEl = els.result.querySelector('.sf-gauge-num');
    var C = 2 * Math.PI * 48;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !numEl) {
      if (numEl) numEl.textContent = String(target);
      g.style.strokeDashoffset = String(C * (1 - target / 100));
      return;
    }
    g.style.transition = 'none';
    g.style.strokeDashoffset = String(C);
    numEl.textContent = '0';
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        g.style.transition = '';
        g.style.strokeDashoffset = String(C * (1 - target / 100));
      });
    });
    var t0 = performance.now(), dur = 1100;
    function step(now) {
      var p = Math.min(1, (now - t0) / dur);
      var e = 1 - Math.pow(1 - p, 3);
      numEl.textContent = String(Math.round(target * e));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  /* ---------- HTML builders ---------- */
  function buildIdleHtml() {
    return '<div class="sf-idle">' +
      '<div class="sf-idle-art" aria-hidden="true">' +
        '<div class="sf-idle-card"></div>' +
        '<div class="sf-idle-stamp">AI<br>read</div>' +
      '</div>' +
      '<h3 class="sf-idle-title">Paste an offer. Get a stamped second opinion.</h3>' +
      '<div class="sf-idle-steps">' +
        '<div class="sf-idle-step"><span class="sf-idle-n">1</span><strong>Paste</strong><span>message, ad or fee slip</span></div>' +
        '<div class="sf-idle-step"><span class="sf-idle-n">2</span><strong>AI desk reads</strong><span>7 passes · 4 warning lenses</span></div>' +
        '<div class="sf-idle-step"><span class="sf-idle-n">3</span><strong>Stamped read</strong><span>quotes flagged · questions to ask</span></div>' +
      '</div>' +
      '<p class="sf-idle-foot">It flags warning signs. It never calls a centre a scam, and a quiet result never proves an offer is safe.</p>' +
    '</div>';
  }

  function buildSkeletonTicket() {
    return '<div class="sf-skel sf-skel-ticket" aria-hidden="true">' +
      '<div class="sf-skel-circle"></div>' +
      '<div class="sf-skel-lines">' +
        '<div class="sf-skel-line is-short"></div>' +
        '<div class="sf-skel-line is-tall"></div>' +
        '<div class="sf-skel-line is-mid"></div>' +
      '</div>' +
    '</div>';
  }
  function buildSkeletonSections() {
    return '<div class="sf-skel-grid" aria-hidden="true">' +
      '<div class="sf-skel sf-skel-card"></div>' +
      '<div class="sf-skel sf-skel-card"></div>' +
    '</div>';
  }

  function buildErrorHtml() {
    var e = S.error || {};
    if (e.code === 'empty') {
      return '<div class="sf-error-card">' +
        '<span class="sf-stamp sf-stamp-xl sf-stamp-warn">Nothing to read yet</span>' +
        '<h3 class="sf-error-title">Give the AI desk something to work with</h3>' +
        '<p class="sf-error-msg">' + esc(e.message || 'Paste the offer or tap a flag first.') + '</p>' +
      '</div>';
    }
    var offline = e.code === 'network';
    return '<div class="sf-error-card">' +
      '<span class="sf-stamp sf-stamp-xl sf-stamp-bad">' + (offline ? 'AI desk offline' : 'Scan stopped') + '</span>' +
      '<h3 class="sf-error-title">No verdict was stamped</h3>' +
      '<p class="sf-error-msg">' + esc(e.message || 'The scan did not finish.') + '</p>' +
      '<div class="sf-error-chips">' +
        '<span class="sf-chip-soft">Nothing was made up</span>' +
        '<span class="sf-chip-soft">Your message stayed on this page and the app’s server</span>' +
      '</div>' +
      '<button type="button" class="sf-cta" id="sf-retry"><span class="sf-cta-dot" aria-hidden="true"></span>Try again<span class="sf-cta-arrow" aria-hidden="true">→</span></button>' +
    '</div>';
  }

  function modelsSummary(v) {
    var models = v.models || [];
    var provs = {};
    models.forEach(function (m) { if (m.provider) provs[m.provider] = 1; });
    var provCount = Object.keys(provs).length;
    var passes = models.length || 7;
    var list = models.map(function (m) { return m.stage + ': ' + m.provider + ' / ' + m.model + ' (' + fmtMs(m.ms) + ')'; }).join('\n');
    return { passes: passes, providers: provCount, list: list };
  }

  function buildTicketHtml(v) {
    var band = v.band || 'caution';
    var score = Math.max(0, Math.min(100, Math.round(Number(v.score) || 0)));
    var label = BAND_LABEL[band] || BAND_LABEL.caution;
    var ms = modelsSummary(v);
    var passCount = ms.passes;
    var secs = ((Number(v.elapsedMs) || 0) / 1000).toFixed(1);
    var typ = (v.typology || []).map(function (t) { return '<span class="sf-type-chip">' + esc(t) + '</span>'; }).join('');
    var reasons = (v.keyReasons || []).map(function (r) {
      return '<div class="sf-reason"><span class="sf-reason-dot" aria-hidden="true"></span><span>' + esc(r) + '</span></div>';
    }).join('');
    var rv = v.review || {};
    var badgeCls = 'is-skip', badgeTxt = 'Second AI check skipped', badgeTip = rv.note || '';
    if (!rv.skipped) {
      if (rv.clean) { badgeCls = 'is-clean'; badgeTxt = 'Second AI check passed'; badgeTip = (rv.provider || '') + (rv.model ? ' · ' + rv.model : '') + (rv.note ? ' — ' + rv.note : ''); }
      else { badgeCls = 'is-note'; badgeTxt = 'Checker notes · ' + words((rv.issues || []).length + (rv.removed || []).length, 'note'); badgeTip = rv.note || ''; }
    }
    var reviewNotes = '';
    if (!rv.skipped && !rv.clean) {
      var notes = (rv.issues || []).map(function (it) { return (it.target || 'note') + ': ' + it.problem; });
      (rv.removed || []).forEach(function (id) { notes.push(id + ' removed by the checker'); });
      if (notes.length) {
        reviewNotes = '<div class="sf-error-chips" aria-label="Fact-checker notes">' +
          notes.slice(0, 4).map(function (n) { return '<span class="sf-chip-soft">' + esc(n) + '</span>'; }).join('') + '</div>';
      }
    }
    return '<section class="sf-ticket sf-band-' + esc(band) + '" aria-label="AI verdict ticket">' +
      '<div class="sf-ticket-top">' +
        '<div class="sf-gauge-wrap">' +
          '<svg class="sf-gauge" viewBox="0 0 120 120" aria-hidden="true">' +
            '<circle class="sf-gauge-track" cx="60" cy="60" r="48"></circle>' +
            '<circle class="sf-gauge-fill" cx="60" cy="60" r="48" data-score="' + score + '" style="stroke-dashoffset:' + (2 * Math.PI * 48).toFixed(2) + '"></circle>' +
          '</svg>' +
          '<div class="sf-gauge-center">' +
            '<span class="sf-gauge-num" aria-label="Warning score ' + score + ' out of 100">0</span>' +
            '<span class="sf-gauge-den">/ 100</span>' +
            '<span class="sf-gauge-cap">warning score</span>' +
          '</div>' +
        '</div>' +
        '<div class="sf-ticket-main">' +
          '<div class="sf-ticket-meta-row">' +
            '<span class="sf-stamp sf-stamp-xl">' + esc(label) + '</span>' +
            '<span class="sf-ticket-pass">AI verdict · anchored to verified signals</span>' +
          '</div>' +
          '<h3 class="sf-headline">' + esc(v.headline || '') + '</h3>' +
          (typ ? '<div class="sf-type-chips">' + typ + '</div>' : '') +
        '</div>' +
      '</div>' +
      (reasons ? '<div class="sf-reasons">' + reasons + '</div>' : '') +
      (v.summaryLine ? '<div class="sf-ticket-strip"><span class="sf-strip-label">In one line</span><span class="sf-strip-text">' + esc(v.summaryLine) + '</span></div>' : '') +
      reviewNotes +
      '<div class="sf-ticket-foot" title="' + esc(ms.list) + '">' +
        '<span class="sf-meta-chip">' + passCount + ' AI passes</span>' +
        (ms.providers ? '<span class="sf-meta-chip">' + words(ms.providers, 'provider') + '</span>' : '') +
        '<span class="sf-meta-chip">' + secs + 's</span>' +
        '<span class="sf-verify-badge ' + badgeCls + '" title="' + esc(badgeTip) + '">' + esc(badgeTxt) + '</span>' +
      '</div>' +
    '</section>';
  }

  function buildChecksHtml(checks) {
    var b = checks.budget || { status: 'none' };
    var m = checks.map || { status: 'none' };
    /* budget card */
    var bHead = '', bChips = '', bBar = '';
    if (b.status === 'within' || b.status === 'over') {
      var over = b.status === 'over';
      var max = Math.max(b.fee, b.budget, 1) * 1.16;
      var fillPct = Math.max(3, Math.min(100, (b.fee / max) * 100));
      var budgetPct = Math.max(0, Math.min(100, (b.budget / max) * 100));
      bHead = fmtINR(b.fee) + ' <small>/ month · ' + (over ? 'budget is ' + fmtINR(b.budget) : 'fits ' + fmtINR(b.budget) + ' budget') + '</small>';
      bBar = '<div class="sf-bar" aria-hidden="true"><div class="sf-bar-track">' +
        '<div class="sf-bar-fill' + (over ? '' : ' is-ok') + '" style="width:' + fillPct.toFixed(1) + '%"></div>' +
        '<div class="sf-bar-budget" style="left:' + budgetPct.toFixed(1) + '%"></div>' +
        '</div></div>';
      var pctOver = b.budget > 0 ? Math.round((Math.abs(b.diff) / b.budget) * 100) : 0;
      bChips = '<span class="sf-stamp ' + (over ? 'sf-stamp-bad' : 'sf-stamp-ok') + '">' + (over ? fmtINR(b.diff) + ' over' : fmtINR(Math.abs(b.diff)) + ' under') + '</span>' +
        '<span class="sf-chip-soft">' + (over ? pctOver + '% above your monthly budget' : 'Fits inside your monthly budget') + '</span>';
    } else if (b.status === 'no_budget') {
      bHead = fmtINR(b.fee) + ' <small>/ month quoted</small>';
      bChips = '<span class="sf-stamp sf-stamp-idle">No budget set</span><span class="sf-chip-soft">Add a budget in Coaching Finder to compare</span>';
    } else {
      bHead = 'No fee quoted yet';
      bChips = '<span class="sf-stamp sf-stamp-idle">' + (b.budget > 0 ? 'Budget ' + fmtINR(b.budget) + ' / month' : 'No fee, no budget') + '</span><span class="sf-chip-soft">Type the fee you were quoted</span>';
    }

    /* map card */
    var mHead = '', mChips = '', mMatches = '';
    if (m.status === 'found') {
      mHead = '“' + esc(m.centre) + '”';
      mChips = '<span class="sf-stamp sf-stamp-ok">On the map · ' + fmtKm(m.matches[0].distanceKm) + '</span>' +
        '<span class="sf-chip-soft">' + m.matches.length + ' of ' + m.checkedCount + ' mapped centres near ' + esc(m.area) + ' match</span>';
      mMatches = '<div class="sf-map-matches">' + m.matches.map(function (x) {
        return '<div class="sf-map-match"><span class="sf-map-dot" aria-hidden="true"></span><span>' + esc(x.name) + '</span><small>' + fmtKm(x.distanceKm) + ' away · ' + (x.hasContact ? 'phone/website listed' : 'no phone/website listed') + '</small></div>';
      }).join('') + '</div>';
    } else if (m.status === 'not_found') {
      mHead = '“' + esc(m.centre) + '”';
      mChips = '<span class="sf-stamp sf-stamp-warn">Not on the map nearby</span>' +
        '<span class="sf-chip-soft">Checked ' + m.checkedCount + ' OSM centres within ' + m.radiusKm + ' km of ' + esc(m.area) + '</span>' +
        '<span class="sf-chip-soft">Missing from a map is not proof of fraud — visit the address first</span>';
    } else if (m.status === 'no_area') {
      mHead = '“' + esc(m.centre) + '”';
      mChips = '<span class="sf-stamp sf-stamp-idle">Map area not loaded</span><span class="sf-chip-soft">Open Coaching Finder once so your local centres load, then re-scan</span>';
    } else if (m.status === 'too_short') {
      mHead = 'Centre name is too short';
      mChips = '<span class="sf-stamp sf-stamp-idle">Map check skipped</span>';
    } else {
      mHead = 'No centre name yet';
      mChips = '<span class="sf-stamp sf-stamp-idle">Map check waiting</span><span class="sf-chip-soft">Type a name or let the Reader find one in the message</span>';
    }

    return '<section class="sf-checks" aria-label="Automatic checks">' +
      '<div class="sf-check-card">' +
        '<span class="sf-check-kicker">Budget check</span>' +
        '<div class="sf-check-headline">' + bHead + '</div>' +
        bBar +
        '<div class="sf-check-chips">' + bChips + '</div>' +
      '</div>' +
      '<div class="sf-check-card">' +
        '<span class="sf-check-kicker">OpenStreetMap check</span>' +
        '<div class="sf-check-headline">' + mHead + '</div>' +
        '<div class="sf-check-chips">' + mChips + '</div>' +
        mMatches +
      '</div>' +
    '</section>';
  }
  function fmtKm(v) { v = Number(v) || 0; return v < 1 ? Math.round(v * 1000) + ' m' : v.toFixed(1) + ' km'; }

  function collectHighlights(raw) {
    var list = [];
    var signals = S.verdict ? (S.verdict.signals || []) : S.liveSignals;
    signals.forEach(function (s) {
      if (s.basis === 'message' && s.quoteStart >= 0 && s.quoteEnd > s.quoteStart) {
        list.push({ start: s.quoteStart, end: s.quoteEnd, cls: s.severity, weight: s.severity === 'high' ? 3 : s.severity === 'medium' ? 2 : 1, title: 'Flagged (' + s.severity + '): ' + s.title });
      }
    });
    if (S.reader && S.reader.claims) {
      S.reader.claims.forEach(function (c) {
        if (c.quoteStart >= 0 && c.quoteEnd > c.quoteStart) list.push({ start: c.quoteStart, end: c.quoteEnd, cls: 'claim', weight: 0, title: 'Read as ' + (CLAIM_KIND_LABEL[c.kind] || 'claim') + ': ' + c.label });
      });
    }
    list = list.filter(function (x) { return x.start >= 0 && x.end <= raw.length; });
    list.sort(function (a, b) { return b.weight - a.weight || (b.end - b.start) - (a.end - a.start); });
    var chosen = [];
    list.forEach(function (x) {
      var clash = false;
      for (var i = 0; i < chosen.length; i++) { if (x.start < chosen[i].end && x.end > chosen[i].start) { clash = true; break; } }
      if (!clash) chosen.push(x);
    });
    chosen.sort(function (a, b) { return a.start - b.start; });
    return chosen;
  }

  function buildMarkedHtml(raw) {
    if (!raw) return '';
    var marks = collectHighlights(raw);
    var out = '', pos = 0;
    marks.forEach(function (m) {
      if (m.start < pos) return;
      out += esc(raw.slice(pos, m.start));
      out += '<mark class="sf-mark sf-mark-' + esc(m.cls) + '" title="' + esc(m.title) + '">' + esc(raw.slice(m.start, m.end)) + '</mark>';
      pos = m.end;
    });
    out += esc(raw.slice(pos));
    return out;
  }

  function buildEvidenceHtml() {
    var raw = (S.verdict && S.verdict.offerEcho) ? S.verdict.offerEcho : (S.offer || '').slice(0, 3000);
    var signals = S.verdict ? (S.verdict.signals || []) : S.liveSignals;
    var hasMessage = !!raw.trim();
    if (!signals.length && !hasMessage) return '';

    var cards = signals.map(function (s) {
      var lens = LENS_META[s.lens] || { label: (s.lens || 'Lens'), icon: '' };
      var sev = s.severity || 'medium';
      var quoteHtml = (s.quote && s.quoteVerified !== false && s.basis !== 'context')
        ? '<div class="sf-signal-quote">' + esc(s.quote) + '</div>'
        : '<div class="sf-signal-quote is-context">From your notes, fee or map check</div>';
      return '<article class="sf-signal sf-sev-' + esc(sev) + '" data-signal="' + esc(s.id || '') + '">' +
        '<div class="sf-signal-top">' +
          '<span class="sf-sev-tag">' + (sev === 'high' ? 'High' : sev === 'medium' ? 'Medium' : 'Low') + '</span>' +
          '<span class="sf-lens-tag">' + lens.icon + esc(lens.label) + '</span>' +
        '</div>' +
        '<h5 class="sf-signal-title">' + esc(s.title) + '</h5>' +
        quoteHtml +
        '<p class="sf-signal-why">' + esc(s.why) + '</p>' +
      '</article>';
    }).join('');

    var pendingCards = '';
    if (!S.verdict && S.scanning) {
      var pendingCount = Math.max(1, 3 - signals.length);
      pendingCards = new Array(pendingCount + 1).join('<div class="sf-skel sf-skel-card" aria-hidden="true"></div>');
    }

    // reassuring notes found by the lenses
    var greens = [];
    var lensSrc = S.verdict ? (S.verdict.lenses || []) : Object.keys(S.lenses).map(function (k) { return S.lenses[k]; });
    lensSrc.forEach(function (l) { ((l && l.greenFlags) || []).forEach(function (g) { if (greens.indexOf(g) === -1) greens.push(g); }); });
    var greenRow = greens.length
      ? '<div class="sf-green-row"><span class="sf-green-label">Reassuring notes</span>' + greens.slice(0, 5).map(function (g) { return '<span class="sf-green-chip">' + esc(g) + '</span>'; }).join('') + '</div>'
      : '';

    var countTxt = S.verdict
      ? words(signals.length, 'signal') + ' found'
      : (S.scanning ? 'Lenses reporting…' : words(signals.length, 'signal') + ' found');

    var messageHtml = hasMessage
      ? '<div class="sf-message-note">' +
          '<span class="sf-message-tape" aria-hidden="true"></span>' +
          '<div class="sf-message-label">Your message · AI-marked</div>' +
          '<p class="sf-message-text">' + buildMarkedHtml(raw) + '</p>' +
          '<div class="sf-legend">' +
            '<span class="sf-legend-item sf-l-high">High</span>' +
            '<span class="sf-legend-item sf-l-medium">Medium</span>' +
            '<span class="sf-legend-item sf-l-low">Low</span>' +
            '<span class="sf-legend-item sf-l-claim">Read as</span>' +
          '</div>' +
        '</div>'
      : '';

    return '<section class="sf-section" aria-label="Evidence board">' +
      '<div class="sf-section-head"><h4 class="sf-section-title">Evidence board</h4><span class="sf-section-count">' + esc(countTxt) + '</span></div>' +
      '<div class="sf-evidence-grid">' +
        (messageHtml || '') +
        '<div class="sf-signal-list">' + (cards || pendingCards || '<div class="sf-chip-soft">No separate warning signs were found by the lenses.</div>') + '</div>' +
      '</div>' +
      greenRow +
    '</section>';
  }

  function buildAnatomyHtml(reader) {
    if (!reader) return '';
    var claims = Array.isArray(reader.claims) ? reader.claims : [];
    var fees = Array.isArray(reader.fees) ? reader.fees : [];
    var chips = Array.isArray(reader.signals) ? reader.signals : [];
    if (!claims.length && !fees.length && !chips.length) return '';
    var feeRow = fees.map(function (f) {
      var amt = f.amount != null ? fmtINR(f.amount) + ' <small style="font:600 .7rem var(--sans);color:var(--sf-muted)">/ ' + esc(f.period || 'unknown') + '</small>' : 'Fee mentioned';
      return '<span class="sf-fee-found"><span class="sf-fee-found-tag">' + amt + '</span><span>found in message:</span><q>' + esc(f.quote) + '</q></span>';
    }).join('');
    var claimTiles = claims.map(function (c) {
      return '<div class="sf-claim" data-kind="' + esc(c.kind || 'other') + '">' +
        '<span class="sf-claim-kind">' + esc(CLAIM_KIND_LABEL[c.kind] || 'Other') + '</span>' +
        '<span class="sf-claim-label">' + esc(c.label) + '</span>' +
        '<span class="sf-claim-quote">“' + esc(c.quote) + '”</span>' +
      '</div>';
    }).join('');
    var chipRow = chips.length
      ? '<div class="sf-check-chips">' + chips.map(function (c) { return '<span class="sf-chip-soft">' + esc(c) + '</span>'; }).join('') + '</div>'
      : '';
    var typeLabel = MESSAGE_TYPE_LABEL[reader.messageType] || 'Message';
    var countTxt = words(claims.length, 'claim') + (fees.length ? ' · ' + words(fees.length, 'fee mention') : '');
    return '<section class="sf-section" aria-label="Offer anatomy">' +
      '<div class="sf-section-head">' +
        '<h4 class="sf-section-title">Offer anatomy</h4>' +
        '<span class="sf-section-count">' + esc(typeLabel) + ' · ' + esc(countTxt) + '</span>' +
      '</div>' +
      (feeRow ? '<div class="sf-fee-found-row" style="display:flex;flex-wrap:wrap;gap:10px">' + feeRow + '</div>' : '') +
      (claimTiles ? '<div class="sf-claim-grid">' + claimTiles + '</div>' : '') +
      chipRow +
    '</section>';
  }

  function buildAdviceHtml(v) {
    var qs = Array.isArray(v.questions) ? v.questions : [];
    var steps = Array.isArray(v.nextSteps) ? v.nextSteps : [];
    var qHtml = qs.map(function (q, i) {
      return '<li class="sf-q-strip">' +
        '<span class="sf-q-num" aria-hidden="true">' + (i + 1) + '</span>' +
        '<span class="sf-q-text">' + esc(q) + '</span>' +
        '<button type="button" class="sf-q-copy" data-copy-q="' + i + '" aria-label="Copy question ' + (i + 1) + '">Copy</button>' +
      '</li>';
    }).join('');
    var sHtml = steps.map(function (st) {
      return '<li class="sf-step">' +
        '<span class="sf-step-check" aria-hidden="true">✓</span>' +
        '<span class="sf-step-body"><span class="sf-step-title">' + esc(st.title || '') + '</span>' +
        (st.detail ? '<span class="sf-step-detail">' + esc(st.detail) + '</span>' : '') + '</span>' +
      '</li>';
    }).join('');
    return '<div class="sf-advice-grid">' +
      '<section class="sf-section" aria-label="Questions to ask the centre">' +
        '<div class="sf-section-head"><h4 class="sf-section-title">Ask before you pay</h4>' +
          '<button type="button" class="sf-press-btn sf-btn-sm" id="sf-copy-all">Copy all</button></div>' +
        '<ol class="sf-q-list">' + qHtml + '</ol>' +
      '</section>' +
      '<section class="sf-section" aria-label="Safer path">' +
        '<div class="sf-section-head"><h4 class="sf-section-title">Safer path</h4></div>' +
        '<ol class="sf-step-list">' + sHtml + '</ol>' +
        '<div class="sf-paid-note">' +
          '<span class="sf-paid-title">Already paid on a false promise?</span>' +
          '<span class="sf-paid-text">Call <strong>1930</strong> or file at <strong>cybercrime.gov.in</strong>. Keep the receipt, chats and the fee ad.</span>' +
        '</div>' +
      '</section>' +
    '</div>';
  }

  /* ---------- copy helpers ---------- */
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error('copy failed'));
      } catch (e) { reject(e); }
    });
  }
  function flashCopied(btn, txt) {
    if (!btn) return;
    var old = btn.getAttribute('data-old') || btn.textContent;
    btn.setAttribute('data-old', old);
    btn.textContent = txt || 'Copied';
    btn.classList.add('is-copied');
    setTimeout(function () { btn.textContent = old; btn.classList.remove('is-copied'); }, 1400);
  }
  function copyQuestion(btn) {
    var i = parseInt(btn.getAttribute('data-copy-q'), 10);
    var q = S.verdict && S.verdict.questions ? S.verdict.questions[i] : '';
    if (!q) return;
    copyText(q).then(function () { flashCopied(btn, 'Copied'); }, function () { flashCopied(btn, 'Copy failed'); });
  }
  function copyAllQuestions(btn) {
    var qs = (S.verdict && S.verdict.questions) || [];
    if (!qs.length) return;
    var text = 'Questions to ask the coaching centre before paying:\n' + qs.map(function (q, i) { return (i + 1) + '. ' + q; }).join('\n');
    copyText(text).then(function () { flashCopied(btn, 'All copied'); }, function () { flashCopied(btn, 'Copy failed'); });
  }

  /* ---------- shown when Studio routes to #scam ---------- */
  function enter() {
    if (!S.built) init();
    if (!S.built) return;
    updateFeeVerdict();
    if (!S.status && !S.statusLoading) loadStatus();
    if (S.auto && !S.scanning) {
      var p = buildPayload();
      if (hasMinimum(p) && sigOf(p) !== S.lastSig) {
        clearTimeout(S.autoTimer);
        S.autoTimer = setTimeout(function () {
          var q = buildPayload();
          if (hasMinimum(q) && sigOf(q) !== S.lastSig) runScan('auto');
        }, 350);
      }
    }
  }

  init();
  window.FeeFitScam = { enter: enter };
})();
