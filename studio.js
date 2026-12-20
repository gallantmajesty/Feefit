'use strict';
(function () {
  // Precise location lookup goes through our own server (Nominatim proxy with
  // the required app name). Open-Meteo stays as a fallback search.
  var GEOCODING_URL = '/api/geo/search';
  var OPEN_METEO_GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
  var NOMINATIM_REVERSE_URL = '/api/geo/reverse';
  var BIGDATACLOUD_REVERSE_URL = 'https://api.bigdatacloud.net/data/reverse-geocode-client';

  var LS_BUDGET = 'feefit_budget_v1';
  var LS_WHY = 'feefit_why_v1';
  var LS_PF_TICKS = 'feefit_form_ticks_v1';
  var LS_PLACE = 'feefit_place_v1';
  var LS_ENQUIRY = 'feefit_enquiry_v1';

  function $(id) { return document.getElementById(id); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function fmtINR(v) { return '₹' + Math.round(v).toLocaleString('en-IN'); }
  function fmtIndian(v) { return Math.round(v).toLocaleString('en-IN'); }
  function loadJSON(key, fb) { try { var v = JSON.parse(localStorage.getItem(key)); return v === null || v === undefined ? fb : v; } catch (e) { return fb; } }
  function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }

  /* ---------- state ---------- */
  var savedBudget = parseFloat(loadJSON(LS_BUDGET, 3300));
  var state = {
    place: loadJSON(LS_PLACE, null),     // { name, lat, lon, source? }
    centres: [],
    budget: isNum(savedBudget) && savedBudget >= 0 ? Math.round(savedBudget) : 3300,
    period: 'monthly',
    radiusKm: 5
  };

  /* ---------- router ---------- */
  function showView(v) {
    var home = v === 'home';
    var form = v === 'dashboard';
    var research = v === 'research';
    var result = v === 'result';
    var scam = v === 'scam';
    var homePanel = $('view-home'), dashPanel = $('view-dashboard');
    var researchPanel = $('view-research');
    var resultPanel = $('view-result');
    var scamPanel = document.querySelector('[data-view-panel="scam"]');

    document.body.classList.toggle('choose-mode', home);
    document.body.classList.toggle('form-mode', form || research || result);

    var paperBack = $('paper-back');
    if (paperBack) {
      paperBack.setAttribute('href', home ? '/' : result ? '#research' : research ? '#dashboard' : '#home');
      paperBack.setAttribute('aria-label', home ? 'Back to FeeFit home' : result ? 'Back to research desk' : research ? 'Back to enquiry form' : 'Back to choose a tool');
    }

    if (homePanel) homePanel.hidden = !home;
    if (dashPanel) dashPanel.hidden = !form;
    if (researchPanel) researchPanel.hidden = !research;
    if (resultPanel) resultPanel.hidden = !result;
    if (scamPanel) scamPanel.hidden = !scam;

    if (form) { pfSetStampBusy(false); refreshFormUI(); }
    if (research && window.FeeFitResearchDesk) window.FeeFitResearchDesk.enter();
    if (result && window.FeeFitResearchDesk && window.FeeFitResearchDesk.renderResult) window.FeeFitResearchDesk.renderResult();
    if (scam && window.FeeFitScam) window.FeeFitScam.enter();

    if (scam) {
      var s = document.querySelector('[data-view-panel="scam"]');
      if (s) s.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function bindChoose(id, view) {
    var b = $(id);
    if (b) b.addEventListener('click', function () {
      if (location.hash === '#' + view) route();
      else location.hash = view;
    });
  }
  bindChoose('choose-coaching', 'dashboard');
  var scamTile = $('choose-scam');
  if (scamTile) {
    scamTile.addEventListener('click', function (e) { e.preventDefault(); });
  }

  var loaderTimer = 0;
  function route() {
    var h = (location.hash || '#home').replace('#', '');
    if (!h) h = 'home';
    var view = ['home', 'dashboard', 'research', 'result', 'scam'].indexOf(h) > -1 ? h : (h === 'results' || h === 'plan' || h === 'coach' ? 'research' : 'home');
    var loader = $('page-loader');
    if (!loader) { showView(view); return; }
    var started = performance.now();
    loader.classList.add('is-on');
    clearTimeout(loaderTimer);
    var swapped = false;
    function finish() {
      var wait = Math.max(0, 260 - (performance.now() - started));
      clearTimeout(loaderTimer);
      loaderTimer = setTimeout(function () { loader.classList.remove('is-on'); }, wait);
    }
    function swap() {
      if (swapped) return;
      swapped = true;
      showView(view);
      finish();
    }
    requestAnimationFrame(function () { requestAnimationFrame(swap); });
    setTimeout(swap, 200);
  }
  window.addEventListener('hashchange', route);

  /* ---------- helpers ---------- */
  function setStatus(msg) {
    var el = $('dash-status');
    if (el) el.textContent = msg || '';
  }
  function setCacheNote(msg) {
    var cn = $('cache-note');
    if (cn) cn.textContent = msg || '';
  }
  function setLocateMsg(msg) {
    var el = $('locate-msg');
    if (el) el.textContent = msg || '';
  }

  /* ---------- manual geocoding + real automatic reverse geocoding ---------- */
  var suggBox = $('place-suggestions');
  var geoCtrl = null;
  var debounce = null;

  function geocode(query) {
    if (geoCtrl) try { geoCtrl.abort(); } catch (e) { /* ignore */ }
    geoCtrl = new AbortController();
    var signal = geoCtrl.signal;
    // 1) Server proxy: finds areas, streets, landmarks and pin codes (precise).
    return fetch(GEOCODING_URL + '?q=' + encodeURIComponent(query), { signal: signal })
      .then(function (r) { if (!r.ok) throw new Error('search failed'); return r.json(); })
      .then(function (d) {
        var list = (d.results || []).map(function (x) {
          return { name: x.name, lat: x.lat, lon: x.lon, source: 'search' };
        });
        if (list.length) return list;
        throw new Error('no exact match');
      })
      .catch(function (err) {
        if (err && err.name === 'AbortError') throw err;
        // 2) Fallback: city-level lookup.
        var url = OPEN_METEO_GEO_URL + '?name=' + encodeURIComponent(query) + '&count=6&language=en&format=json';
        return fetch(url)
          .then(function (r) { if (!r.ok) throw new Error('search failed'); return r.json(); })
          .then(function (d) {
            return (d.results || []).map(function (x) {
              var label = [x.name, x.admin1, x.country].filter(Boolean).join(', ');
              return { name: label, lat: x.latitude, lon: x.longitude, source: 'search' };
            });
          });
      });
  }

  function reverseGeocode(lat, lon) {
    // Primary: server proxy to OpenStreetMap (road + area + city + pin code).
    var nomUrl = NOMINATIM_REVERSE_URL + '?lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lon);
    return fetch(nomUrl, { headers: { 'Accept': 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('reverse ' + r.status);
        return r.json();
      })
      .then(function (d) {
        if (d && d.label) return { label: d.label, postcode: d.postcode || '' };
        throw new Error('empty reverse');
      })
      .catch(function () {
        // Fallback: BigDataCloud client reverse geocode (keyless, CORS-friendly)
        var bdcUrl = BIGDATACLOUD_REVERSE_URL + '?latitude=' + encodeURIComponent(lat) + '&longitude=' + encodeURIComponent(lon) + '&localityLanguage=en';
        return fetch(bdcUrl)
          .then(function (r) { if (!r.ok) throw new Error('bdc ' + r.status); return r.json(); })
          .then(function (d) {
            var parts = [d.locality, d.city, d.principalSubdivision].filter(Boolean).filter(function (v, i, arr) { return arr.indexOf(v) === i; });
            if (parts.length) return { label: parts.join(', '), postcode: d.postcode || '' };
            throw new Error('empty bdc');
          });
      });
  }

  function detailValue() {
    var el = $('place-detail');
    return el ? el.value.trim() : '';
  }

  function applyPlace(place, note) {
    // Keep the exact-spot detail only when the same place is re-applied.
    var prevName = state.place && state.place.name;
    var samePlace = !!(place && prevName && prevName === place.name);
    var detailEl = $('place-detail');
    if (detailEl && !samePlace) detailEl.value = '';
    var detail = samePlace ? detailValue() : (place && place.detail) || '';
    state.place = place ? Object.assign({}, place, { detail: detail, spot: place.spot || [] }) : null;
    saveJSON(LS_PLACE, state.place);
    var inp = $('place-input');
    if (inp) inp.value = place ? place.name : '';
    if (suggBox) suggBox.hidden = true;
    pfClearFieldError('place-input', 'pf-field-city');
    setLocateMsg('');
    setCacheNote(note || '');
    refreshFormUI();
  }

  function showSuggestions(list) {
    if (!suggBox) return;
    suggBox.innerHTML = '';
    if (!list.length) {
      suggBox.innerHTML = '<div class="suggestion-empty">No matching place found. Try another spelling.</div>';
      suggBox.hidden = false;
      return;
    }
    list.forEach(function (p) {
      var d = document.createElement('div');
      d.className = 'suggestion';
      d.setAttribute('role', 'option');
      var a = document.createElement('span');
      a.textContent = p.name;
      var b = document.createElement('small');
      b.textContent = Math.abs(p.lat).toFixed(2) + '°' + (p.lat >= 0 ? 'N' : 'S') + ', ' + Math.abs(p.lon).toFixed(2) + '°' + (p.lon >= 0 ? 'E' : 'W');
      d.appendChild(a); d.appendChild(b);
      d.addEventListener('click', function () {
        applyPlace(p, 'Selected manually · ' + p.name);
      });
      suggBox.appendChild(d);
    });
    suggBox.hidden = false;
  }

  function runPlaceSearch() {
    var inp = $('place-input');
    var q = inp ? inp.value.trim() : '';
    if (q.length < 2) {
      setLocateMsg('Type at least 2 letters of your area or city, or tap Auto-detect.');
      return;
    }
    if (suggBox) suggBox.hidden = true;
    setLocateMsg('Searching “' + q + '”…');
    geocode(q).then(function (list) {
      setLocateMsg('');
      if (!list.length) {
        setLocateMsg('No place found for “' + q + '”. Try a nearby area or city name.');
        return;
      }
      if (list.length === 1) {
        applyPlace(list[0], 'Found · ' + list[0].name);
      } else {
        setLocateMsg('Pick the right match:');
        showSuggestions(list);
      }
    }).catch(function () {
      setLocateMsg('Search unavailable right now. Check your connection and try again.');
    });
  }

  var placeInputEl = $('place-input');
  if (placeInputEl) {
    placeInputEl.addEventListener('input', function () {
      clearTimeout(debounce);
      var q = this.value.trim();
      if (q.length > 0) {
        pfClearFieldError('place-input', 'pf-field-city');
        // Keep manual text in state so form submits even if user types directly without clicking Search
        if (!state.place || state.place.name !== q) {
          state.place = { name: q, lat: null, lon: null, source: 'manual', detail: detailValue() };
          saveJSON(LS_PLACE, state.place);
        }
        setCacheNote('');
      } else {
        state.place = null;
        saveJSON(LS_PLACE, null);
      }
      refreshFormUI();
      if (q.length < 2) { if (suggBox) suggBox.hidden = true; return; }
      debounce = setTimeout(function () {
        geocode(q).then(showSuggestions).catch(function () { showSuggestions([]); });
      }, 320);
    });
    placeInputEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); runPlaceSearch(); }
      if (e.key === 'Escape' && suggBox) suggBox.hidden = true;
    });
  }

  // Exact spot: house / landmark / street / pin code. Goes to the AI as the
  // precise location so nearby centres rank higher.
  var placeDetailEl = $('place-detail');
  if (placeDetailEl) {
    placeDetailEl.value = (state.place && state.place.detail) || '';
    placeDetailEl.addEventListener('input', function () {
      var d = this.value.trim();
      if (state.place) {
        state.place.detail = d;
        saveJSON(LS_PLACE, state.place);
      } else if ($('place-input') && $('place-input').value.trim()) {
        state.place = { name: $('place-input').value.trim(), lat: null, lon: null, source: 'manual', detail: d };
        saveJSON(LS_PLACE, state.place);
      }
    });
  }

  if ($('place-search-btn')) $('place-search-btn').addEventListener('click', runPlaceSearch);
  document.addEventListener('click', function (e) {
    if (suggBox && (!e.target.closest || (!e.target.closest('#place-input') && !e.target.closest('#place-suggestions')))) {
      suggBox.hidden = true;
    }
  });

  // REAL automatic address detection: geolocation + reverse-geocode fallback chain
  var locateBtn = $('locate-btn');
  if (locateBtn) {
    locateBtn.addEventListener('click', function () {
      if (!navigator.geolocation) {
        setLocateMsg('Auto-detect is not supported in this browser. Please type your area manually.');
        return;
      }
      if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
        setLocateMsg('Auto-detect requires HTTPS or localhost. Please type your area manually.');
        return;
      }
      locateBtn.disabled = true;
      locateBtn.textContent = 'Locating…';
      setLocateMsg('Asking browser for your location…');

      navigator.geolocation.getCurrentPosition(function (pos) {
        var lat = pos.coords.latitude;
        var lon = pos.coords.longitude;
        setLocateMsg('Looking up your street & area…');
        reverseGeocode(lat, lon).then(function (res) {
          var address = res.label;
          var spot = [];
          if (res.postcode) spot.push(res.postcode);
          locateBtn.disabled = false;
          locateBtn.textContent = 'Auto-detect';
          applyPlace({ name: address, lat: lat, lon: lon, source: 'auto', spot: spot }, 'Auto-detected · accurate to ~' + Math.round(pos.coords.accuracy || 0) + ' m');
          setStatus('Detected location: ' + address);
        }).catch(function () {
          var fallback = lat.toFixed(4) + ', ' + lon.toFixed(4);
          locateBtn.disabled = false;
          locateBtn.textContent = 'Auto-detect';
          applyPlace({ name: fallback, lat: lat, lon: lon, source: 'auto' }, 'Coordinates detected (address lookup busy) — you can edit the name.');
        });
      }, function (err) {
        locateBtn.disabled = false;
        locateBtn.textContent = 'Auto-detect';
        if (err && err.code === 1) {
          setLocateMsg('Location permission blocked. Allow location in your browser address bar, or type manually.');
        } else if (err && err.code === 3) {
          setLocateMsg('Location timed out. Turn on device location or type your area manually.');
        } else {
          setLocateMsg('Could not get your location automatically. Please type your area manually.');
        }
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    });
  }

  /* ---------- budget controls ---------- */
  function syncBudgetDisplay() {
    var monthly = state.budget;
    var bEl = $('budget-input');
    if (bEl) bEl.value = monthly > 0 ? fmtIndian(state.period === 'yearly' ? monthly * 12 : monthly) : '';
    var suf = $('period-suffix');
    if (suf) suf.textContent = state.period === 'yearly' ? '/ year' : '/ month';
    var eq = $('budget-equivalent');
    if (eq) {
      eq.textContent = monthly > 0
        ? (state.period === 'yearly' ? '= ' + fmtINR(monthly) + ' a month' : '= ' + fmtINR(monthly * 12) + ' a year')
        : 'Enter your budget amount';
    }
    var mBtn = $('period-monthly'), yBtn = $('period-yearly');
    if (mBtn) { mBtn.classList.toggle('is-active', state.period === 'monthly'); mBtn.setAttribute('aria-pressed', state.period === 'monthly' ? 'true' : 'false'); }
    if (yBtn) { yBtn.classList.toggle('is-active', state.period === 'yearly'); yBtn.setAttribute('aria-pressed', state.period === 'yearly' ? 'true' : 'false'); }
    refreshFormUI();
  }
  function onBudgetCommit() {
    var bEl = $('budget-input');
    var v = parseFloat(String(bEl ? bEl.value : '').replace(/,/g, ''));
    if (!isNum(v) || v < 0) v = 0;
    state.budget = state.period === 'yearly' ? Math.round(v / 12) : Math.round(v);
    saveJSON(LS_BUDGET, state.budget);
    syncBudgetDisplay();
  }
  if ($('period-monthly')) $('period-monthly').addEventListener('click', function () { state.period = 'monthly'; syncBudgetDisplay(); });
  if ($('period-yearly')) $('period-yearly').addEventListener('click', function () { state.period = 'yearly'; syncBudgetDisplay(); });
  if ($('budget-input')) {
    $('budget-input').addEventListener('change', onBudgetCommit);
    $('budget-input').addEventListener('input', function () {
      var raw = parseFloat(String(this.value).replace(/,/g, ''));
      if (!isNum(raw) || raw < 0) raw = 0;
      state.budget = state.period === 'yearly' ? Math.round(raw / 12) : Math.round(raw);
      saveJSON(LS_BUDGET, state.budget);
      var eq = $('budget-equivalent');
      if (eq) {
        eq.textContent = state.budget > 0
          ? (state.period === 'yearly' ? '= ' + fmtINR(state.budget) + ' a month' : '= ' + fmtINR(state.budget * 12) + ' a year')
          : 'Enter your budget amount';
      }
      if (state.budget > 0) pfClearFieldError('budget-input', 'pf-field-budget');
      refreshFormUI();
    });
    $('budget-input').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); this.blur(); } });
  }

  /* ---------- why field ---------- */
  function whyValue() {
    var el = $('why-input');
    return el ? el.value.trim() : '';
  }
  var whyInputEl = $('why-input');
  if (whyInputEl) {
    whyInputEl.addEventListener('input', function () {
      saveJSON(LS_WHY, this.value.trim());
      if (this.value.trim().length > 0) pfClearFieldError('why-input', 'pf-field-why');
      pfUpdateWhyCount();
      refreshFormUI();
    });
  }

  /* ---------- required validation helpers (ARIA synced) ---------- */
  function pfLinkError(inputId, errorId, shown) {
    var inp = $(inputId), err = $(errorId);
    if (err) err.hidden = !shown;
    if (!inp) return;
    inp.setAttribute('aria-invalid', shown ? 'true' : 'false');
    var ids = (inp.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (id) { return id && id !== errorId; });
    if (shown) ids.push(errorId);
    if (ids.length) inp.setAttribute('aria-describedby', ids.join(' '));
    else inp.removeAttribute('aria-describedby');
  }
  function pfSetFieldError(inputId, fieldId, shown) {
    var field = $(fieldId), inp = $(inputId);
    var errId = inp ? inp.getAttribute('data-error') : '';
    if (field) field.classList.toggle('is-missing', !!shown);
    if (errId) pfLinkError(inputId, errId, !!shown);
  }
  function pfClearFieldError(inputId, fieldId) {
    pfSetFieldError(inputId, fieldId, false);
  }

  /* ---------- form UI state ---------- */
  var pfTicks = Object.assign({ cls: [], exams: [], subjects: [], classText: '', subjectsText: '' }, loadJSON(LS_PF_TICKS, {}));
  var pfClassBoxes = [], pfExamBoxes = [], pfSubjectBoxes = [];

  function pfSetStampBusy(on) {
    var btn = $('goto-results-btn'), txt = $('pf-stamp-text');
    var busy = !!on;
    if (!btn) return;
    btn.classList.toggle('is-busy', busy);
    if (busy) btn.setAttribute('data-busy', '1'); else btn.removeAttribute('data-busy');
    if (!busy) btn.classList.remove('is-slam');
    if (txt) txt.textContent = busy ? 'Saving…' : 'Find Centres';
  }
  function pfComposeClassText() {
    var parts = [];
    if (pfTicks.cls.length) parts.push('Class ' + pfTicks.cls.join(', '));
    pfTicks.exams.forEach(function (e) { parts.push(e); });
    return parts.join(', ');
  }
  function pfComposeSubjectsText() {
    return pfTicks.subjects.join(', ');
  }
  function pfSyncClassChecksFromText(txt) {
    var cm = String(txt || '').match(/\b(?:class|std|grade)?\s*(6|7|8|9|10|11|12)\b/i);
    pfTicks.cls = cm ? [cm[1]] : [];
    pfClassBoxes.forEach(function (b) { b.checked = pfTicks.cls.indexOf(b.getAttribute('data-pf-class')) > -1; });
    var exams = [];
    [['JEE', /\bjee\b/i], ['NEET', /\bneet\b/i], ['Boards', /\bboards?\b/i]].forEach(function (p) {
      if (p[1].test(txt)) exams.push(p[0]);
    });
    pfTicks.exams = exams;
    pfExamBoxes.forEach(function (b) { b.checked = exams.indexOf(b.getAttribute('data-pf-exam')) > -1; });
  }
  function pfSyncSubjectChecksFromText(txt) {
    var found = [];
    [['Maths', /\bmaths?\b|\bmathematics\b/i], ['Science', /\bscience\b/i], ['English', /\benglish\b/i], ['Social Science', /\bsocial\s*science\b|\bsst\b/i],
     ['Hindi', /\bhindi\b/i], ['Physics', /\bphysics\b/i], ['Chemistry', /\bchemistry\b/i], ['Biology', /\bbiology\b/i]].forEach(function (p) {
      if (p[1].test(txt)) found.push(p[0]);
    });
    pfTicks.subjects = found;
    pfSubjectBoxes.forEach(function (b) { b.checked = found.indexOf(b.getAttribute('data-pf-subject')) > -1; });
  }
  function pfUpdateWhyCount() {
    var whyEl = $('why-input'), cnt = $('pf-why-count');
    if (whyEl && cnt) cnt.textContent = whyEl.value.length + ' / ' + (whyEl.maxLength || 180);
  }
  function refreshFormUI() {
    var classTxt = $('class-input') ? $('class-input').value.trim() : '';
    var placeTxt = $('place-input') ? $('place-input').value.trim() : '';
    var subjTxt = $('subjects-input') ? $('subjects-input').value.trim() : '';
    var whyTxt = whyValue();
    var hasBudget = isNum(state.budget) && state.budget > 0;

    [['pf-field-class', classTxt.length > 0],
     ['pf-field-city', placeTxt.length > 0],
     ['pf-field-budget', hasBudget],
     ['pf-field-subjects', subjTxt.length > 0],
     ['pf-field-why', whyTxt.length > 0]].forEach(function (p) {
      var el = $(p[0]); if (el) el.classList.toggle('is-done', !!p[1]);
    });
    pfUpdateWhyCount();

    var sn = $('pf-stamp-note');
    if (sn) {
      var budgetLabel = hasBudget ? 'up to ' + fmtINR(Math.round(state.budget)) + '/mo' : 'enter budget';
      sn.textContent = placeTxt ? placeTxt + ' · ' + budgetLabel : budgetLabel;
    }
  }

  function handleFormSubmit() {
    var classEl = $('class-input');
    var placeEl = $('place-input');
    var budgetEl = $('budget-input');
    var subjEl = $('subjects-input');
    var whyEl = $('why-input');
    var checks = [
      { id: 'class-input', field: 'pf-field-class', ok: !!(classEl && classEl.value.trim().length > 0) },
      { id: 'place-input', field: 'pf-field-city', ok: !!(placeEl && placeEl.value.trim().length > 0) },
      { id: 'budget-input', field: 'pf-field-budget', ok: isNum(state.budget) && state.budget > 0 },
      { id: 'subjects-input', field: 'pf-field-subjects', ok: !!(subjEl && subjEl.value.trim().length > 0) },
      { id: 'why-input', field: 'pf-field-why', ok: !!(whyEl && whyEl.value.trim().length > 0) }
    ];

    var firstBad = null;
    checks.forEach(function (c) {
      pfSetFieldError(c.id, c.field, !c.ok);
      if (!c.ok && !firstBad) firstBad = c;
    });

    if (firstBad) {
      var badInput = $(firstBad.id);
      if (badInput) {
        badInput.focus();
        var badField = $(firstBad.field);
        var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (badField && badField.scrollIntoView) badField.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
      }
      return;
    }

    var enquiry = {
      classExam: classEl.value.trim(),
      place: Object.assign({ name: placeEl.value.trim(), lat: null, lon: null, source: 'manual' }, state.place || {}, { name: placeEl.value.trim(), detail: detailValue() }),
      budgetMonthly: Math.round(state.budget),
      period: state.period,
      subjects: subjEl.value.trim(),
      notes: whyEl.value.trim(),
      submittedAt: new Date().toISOString()
    };
    saveJSON(LS_ENQUIRY, enquiry);

    // Trigger 3D Three.js wooden stamp slamming onto bottom-right, then open the Live Research Desk cleanly (no double fetch!)
    var imprint = $('pf-logo-stamp');
    function goResearch() {
      setTimeout(function () {
        if (window.FeeFitResearchDesk && window.FeeFitResearchDesk.markFresh) {
          window.FeeFitResearchDesk.markFresh();
        }
        if (location.hash === '#research') route();
        else location.hash = 'research';
      }, 300);
    }
    if (window.FeeFitStamp3D && window.FeeFitStamp3D.play) {
      window.FeeFitStamp3D.play({
        sheet: $('pf-form'),
        imprint: imprint,
        onDone: goResearch
      });
    } else {
      if (imprint) { imprint.hidden = false; imprint.classList.add('is-stamped'); }
      goResearch();
    }
    setStatus('Enquiry stamped.');
  }

  var pfFormEl = $('pf-form');
  if (pfFormEl) {
    pfFormEl.addEventListener('submit', function (e) {
      e.preventDefault();
      handleFormSubmit();
    });
  }

  /* ---------- init ---------- */
  function initFormUI() {
    var dateEl = $('pf-date');
    if (dateEl) dateEl.textContent = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();

    ['class-input', 'place-input', 'budget-input', 'subjects-input', 'why-input'].forEach(function (id) {
      var el = $(id);
      if (el) el.setAttribute('aria-invalid', 'false');
    });

    var classEl = $('class-input');
    var subjEl = $('subjects-input');
    pfClassBoxes = Array.prototype.slice.call(document.querySelectorAll('[data-pf-class]'));
    pfExamBoxes = Array.prototype.slice.call(document.querySelectorAll('[data-pf-exam]'));
    pfSubjectBoxes = Array.prototype.slice.call(document.querySelectorAll('[data-pf-subject]'));

    if (classEl) classEl.value = pfTicks.classText || pfComposeClassText();
    if (subjEl) subjEl.value = pfTicks.subjectsText || pfComposeSubjectsText();
    if (placeInputEl && state.place && state.place.name) placeInputEl.value = state.place.name;
    if (whyInputEl) whyInputEl.value = loadJSON(LS_WHY, '') || '';

    pfClassBoxes.forEach(function (box) {
      box.checked = pfTicks.cls.indexOf(box.getAttribute('data-pf-class')) > -1;
      box.addEventListener('change', function () {
        var v = box.getAttribute('data-pf-class');
        if (box.checked) {
          pfClassBoxes.forEach(function (o) { if (o !== box) o.checked = false; });
          pfTicks.cls = [v];
        } else if (pfTicks.cls.indexOf(v) > -1) {
          pfTicks.cls = [];
        }
        pfTicks.classText = pfComposeClassText();
        if (classEl) classEl.value = pfTicks.classText;
        if (pfTicks.classText) pfClearFieldError('class-input', 'pf-field-class');
        saveJSON(LS_PF_TICKS, pfTicks);
        refreshFormUI();
      });
    });
    pfExamBoxes.forEach(function (box) {
      box.checked = pfTicks.exams.indexOf(box.getAttribute('data-pf-exam')) > -1;
      box.addEventListener('change', function () {
        pfTicks.exams = pfExamBoxes.filter(function (o) { return o.checked; }).map(function (o) { return o.getAttribute('data-pf-exam'); });
        pfTicks.classText = pfComposeClassText();
        if (classEl) classEl.value = pfTicks.classText;
        if (pfTicks.classText) pfClearFieldError('class-input', 'pf-field-class');
        saveJSON(LS_PF_TICKS, pfTicks);
        refreshFormUI();
      });
    });
    pfSubjectBoxes.forEach(function (box) {
      box.checked = pfTicks.subjects.indexOf(box.getAttribute('data-pf-subject')) > -1;
      box.addEventListener('change', function () {
        pfTicks.subjects = pfSubjectBoxes.filter(function (o) { return o.checked; }).map(function (o) { return o.getAttribute('data-pf-subject'); });
        pfTicks.subjectsText = pfComposeSubjectsText();
        if (subjEl) subjEl.value = pfTicks.subjectsText;
        if (pfTicks.subjectsText) pfClearFieldError('subjects-input', 'pf-field-subjects');
        saveJSON(LS_PF_TICKS, pfTicks);
        refreshFormUI();
      });
    });

    if (classEl) classEl.addEventListener('input', function () {
      pfTicks.classText = this.value;
      pfSyncClassChecksFromText(this.value);
      if (this.value.trim().length > 0) pfClearFieldError('class-input', 'pf-field-class');
      saveJSON(LS_PF_TICKS, pfTicks);
      refreshFormUI();
    });
    if (subjEl) subjEl.addEventListener('input', function () {
      pfTicks.subjectsText = this.value;
      pfSyncSubjectChecksFromText(this.value);
      if (this.value.trim().length > 0) pfClearFieldError('subjects-input', 'pf-field-subjects');
      saveJSON(LS_PF_TICKS, pfTicks);
      refreshFormUI();
    });

    syncBudgetDisplay();
  }

  initFormUI();

  // read-only bridge for Scam Finder
  window.FeeFitContext = {
    getBudget: function () { return state.budget; },
    getWhy: function () { return whyValue(); },
    getArea: function () {
      return {
        place: state.place ? state.place.name : '',
        radiusKm: state.radiusKm,
        centres: []
      };
    }
  };

  route();
})();
