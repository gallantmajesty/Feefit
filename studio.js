'use strict';
(function () {
  var GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
  var OVERPASS_URLS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.nchc.org.tw/api/interpreter',
    'https://overpass.osm.ch/api/interpreter'
  ];
  var LS_FEES = 'feefit_fees_v1', LS_SHORTLIST = 'feefit_shortlist_v1',
      LS_BUDGET = 'feefit_budget_v1', LS_CACHE = 'feefit_cache_v1', LS_PLAN = 'feefit_plan_v1',
      LS_AI = 'feefit_ai_v1', LS_WHY = 'feefit_why_v1';

  function $(id) { return document.getElementById(id); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function fmtINR(v) { return '₹' + Math.round(v).toLocaleString('en-IN'); }
  function fmtIndian(v) { return Math.round(v).toLocaleString('en-IN'); }
  function fmtKm(v) { return v < 1 ? Math.round(v * 1000) + ' m' : v.toFixed(1) + ' km'; }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function haversineKm(aLat, aLon, bLat, bLon) {
    var R = 6371, d = Math.PI / 180;
    var h = Math.sin((bLat - aLat) * d / 2) * Math.sin((bLat - aLat) * d / 2) +
      Math.cos(aLat * d) * Math.cos(bLat * d) * Math.sin((bLon - aLon) * d / 2) * Math.sin((bLon - aLon) * d / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function loadJSON(key, fb) { try { var v = JSON.parse(localStorage.getItem(key)); return v === null || v === undefined ? fb : v; } catch (e) { return fb; } }
  function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }

  /* ---------- state ---------- */
  var fees = loadJSON(LS_FEES, {});                 // centreId -> monthly fee (student-entered)
  var shortlist = loadJSON(LS_SHORTLIST, []);       // [centre snapshots]
  var planOpts = Object.assign({ trips: 12, perKm: 8, goal: 0 }, loadJSON(LS_PLAN, {}));
  var cache = loadJSON(LS_CACHE, {});               // cacheKey -> {place, centres, at, source}
  var state = {
    place: null,            // {id?, name, lat, lon}
    centres: [],            // current results (with distanceKm from place)
    budget: parseFloat(loadJSON(LS_BUDGET, 3300)) || 0,
    period: 'monthly', filterText: '', userInitiated: false,
    radiusKm: 5, sort: 'distance', source: ''
  };
  var EXCLUDE_AMENITY = ['college', 'university', 'hospital', 'clinic', 'kindergarten', 'community_centre', 'library'];
  var EXCLUDE_SHOP = ['supermarket', 'beauty', 'computer', 'clothes', 'convenience', 'kiosk'];
  var KEEP_AMENITY = ['coaching', 'tutoring', 'language_school', 'training', 'school'];
  var NAME_RE = /coaching|tuition|classes|academy|institute|pathshala/i;

  function cleanCentre(el, pLat, pLon) {
    var t = el.tags || {};
    var name = (t.name || '').trim();
    if (!name) return null;
    if (EXCLUDE_AMENITY.indexOf(t.amenity) > -1 || EXCLUDE_SHOP.indexOf(t.shop) > -1) return null;
    if (KEEP_AMENITY.indexOf(t.amenity) === -1 && !NAME_RE.test(name)) return null;
    var lat = el.type === 'way' ? (el.center && el.center.lat) : el.lat;
    var lon = el.type === 'way' ? (el.center && el.center.lon) : el.lon;
    if (!isNum(lat) || !isNum(lon)) return null;
    var addr = [t['addr:suburb'], t['addr:street'], t.address].filter(Boolean).join(', ');
    return {
      id: el.type + '/' + el.id, name: name, lat: lat, lon: lon,
      distanceKm: Math.round(haversineKm(pLat, pLon, lat, lon) * 10) / 10,
      amenity: t.amenity || t.shop || '',
      phone: t.phone || t['contact:phone'] || '',
      website: t.website || t['contact:website'] || '',
      address: addr
    };
  }
  function dedupeSort(list) {
    var seen = {}, out = [];
    list.forEach(function (c) {
      var k = c.name.toLowerCase() + '@' + c.lat.toFixed(3) + ',' + c.lon.toFixed(3);
      if (!seen[k]) { seen[k] = 1; out.push(c); }
    });
    return out;
  }

  /* ---------- router ---------- */
  function syncToolTabs(v) {
    var scam = v === 'scam';
    var sb = $('mode-school-btn'), scb = $('mode-scam-btn');
    if (sb) { sb.classList.toggle('is-active', !scam); sb.setAttribute('aria-selected', !scam ? 'true' : 'false'); }
    if (scb) { scb.classList.toggle('is-active', scam); scb.setAttribute('aria-selected', scam ? 'true' : 'false'); }
    var h1 = $('dash-title');
    if (h1) h1.textContent = scam ? 'Check a coaching offer before you pay.' : 'Coaching near you, within your budget.';
  }
  function showView(v) {
    // #home = chooser (two image tiles); #dashboard = finder form (place + budget + what for);
    // #results = finder page 2 (map + centres + your month + AI helper);
    // #scam = Scam Finder; #plan = results scrolled to "your month".
    var home = v === 'home';
    var form = v === 'dashboard';
    var scam = v === 'scam';
    var resultsPage = v === 'results' || v === 'plan' || v === 'coach' || v === 'method';
    var homePanel = $('view-home'), dashPanel = $('view-dashboard');
    document.body.classList.toggle('choose-mode', home);
    var paperBack = $('paper-back');
    if (paperBack) {
      var backHref = home ? '/' : (form || scam) ? '#home' : '#dashboard';
      paperBack.setAttribute('href', backHref);
      paperBack.setAttribute('aria-label', home ? 'Back to FeeFit home' : (form || scam) ? 'Back to choose a tool' : 'Back to place and budget');
    }
    if (homePanel) homePanel.hidden = !home;
    if (dashPanel) dashPanel.hidden = !(form || resultsPage);
    var fg = $('first-grid'), rc = $('results-card'), whyCard = document.querySelector('.why-card');
    if (fg) fg.hidden = !form;
    if (whyCard) whyCard.hidden = !form;
    if (form) { pfSetStampBusy(false); refreshFormUI(); }
    if (rc) rc.hidden = !resultsPage;
    var planPanel = document.querySelector('[data-view-panel="plan"]');
    if (planPanel) planPanel.hidden = !resultsPage;
    var methodPanel = document.querySelector('[data-view-panel="method"]');
    if (methodPanel) methodPanel.hidden = v !== 'method';
    var scamPanel = document.querySelector('[data-view-panel="scam"]');
    if (scamPanel) scamPanel.hidden = !scam;
    syncToolTabs(v);
    if (v === 'plan') renderPlan();
    if (v === 'coach') renderCoachContext();
    if (v === 'scam' && window.FeeFitScam) window.FeeFitScam.enter();
    if (v === 'plan' || v === 'coach') {
      var t = document.querySelector('[data-view-panel="plan"]');
      if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (v === 'method') {
      var m = document.querySelector('[data-view-panel="method"]');
      if (m) m.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (v === 'scam') {
      var s = document.querySelector('[data-view-panel="scam"]');
      if (s) s.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if (resultsPage && studioMap) setTimeout(function () { studioMap.invalidateSize(); }, 80);
  }
  function goResultsPage() {
    if (location.hash === '#results') route();
    else location.hash = 'results';
  }
  document.querySelectorAll('.studio-tab').forEach(function (t) {
    t.addEventListener('click', function () { location.hash = t.getAttribute('data-view'); });
  });
  document.querySelectorAll('[data-goto]').forEach(function (b) {
    b.addEventListener('click', function () { location.hash = b.getAttribute('data-goto'); });
  });
  var backBtn = $('back-to-home');
  if (backBtn) backBtn.addEventListener('click', function () { location.hash = 'dashboard'; });
  var gotoBtn = $('goto-results-btn');
  if (gotoBtn) gotoBtn.addEventListener('click', function () {
    if (gotoBtn.getAttribute('data-busy') === '1') return;
    if (state.place) {
      if (pfSubmitSlam()) return;
      goResultsPage();
    } else {
      setStatus('Pick a place first — type your area or tap a city chip.');
      $('place-input').focus();
      pfMarkMissing();
    }
  });
  function bindChoose(id, view) {
    var b = $(id);
    if (b) b.addEventListener('click', function () {
      if (location.hash === '#' + view) route();
      else location.hash = view;
    });
  }
  bindChoose('choose-coaching', 'dashboard');
  bindChoose('choose-scam', 'scam');
  var loaderTimer = 0;
  function route() {
    var h = (location.hash || '#home').replace('#', '');
    if (h === 'coach') h = 'plan';
    if (!h) h = 'home';
    var view = ['home', 'dashboard', 'results', 'plan', 'method', 'scam'].indexOf(h) > -1 ? h : 'home';
    var loader = document.getElementById('page-loader');
    if (!loader) { showView(view); return; }
    // Quick loader: spinner at the centre, transparent backdrop, shown while the next page is set up.
    var started = performance.now();
    loader.classList.add('is-on');
    clearTimeout(loaderTimer);
    var swapped = false;
    function finish() {
      var wait = Math.max(0, 280 - (performance.now() - started));
      clearTimeout(loaderTimer);
      loaderTimer = setTimeout(function () { loader.classList.remove('is-on'); }, wait);
    }
    function swap() {
      if (swapped) return;
      swapped = true;
      showView(view);
      if (view === 'home') {
        var imgs = Array.prototype.slice.call(document.querySelectorAll('#view-home .choose-tile img'));
        var pending = imgs.filter(function (im) { return !im.complete || !im.naturalWidth; });
        if (pending.length) {
          var left = pending.length;
          var onDone = function () { if (--left <= 0) finish(); };
          pending.forEach(function (im) {
            im.addEventListener('load', onDone, { once: true });
            im.addEventListener('error', onDone, { once: true });
          });
          clearTimeout(loaderTimer);
          loaderTimer = setTimeout(finish, 1500); // never hold the loader longer than this
          return;
        }
      }
      finish();
    }
    requestAnimationFrame(function () { requestAnimationFrame(swap); });
  }
  window.addEventListener('hashchange', route);

  /* ---------- status / errors ---------- */
  function setStatus(t) { $('dash-status').textContent = t || ''; }
  function showError(html) { var b = $('result-error'); b.innerHTML = html; b.hidden = false; }
  function hideError() { $('result-error').hidden = true; }
  function updateShortlistPill() {
    var pill = $('shortlist-pill');
    if (pill) pill.textContent = shortlist.length + (shortlist.length === 1 ? ' shortlisted' : ' shortlisted');
  }

  /* ---------- live map (Leaflet + OSM tiles, numbered centre pins) ---------- */
  var studioMap = null, markerLayer = null, mapMarkers = {};
  function ensureMap() {
    if (studioMap || typeof L === 'undefined') return;
    studioMap = L.map('result-map').setView([19.076, 72.8777], 12);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>'
    }).addTo(studioMap);
    markerLayer = L.layerGroup().addTo(studioMap);
  }
  function pinIcon(label, cls) {
    return L.divIcon({ className: '', html: '<div class="pin-num ' + (cls || '') + '">' + label + '</div>', iconSize: [26, 26], iconAnchor: [13, 13] });
  }
  function highlightCard(id) {
    document.querySelectorAll('.centre-card.is-highlight').forEach(function (c) { c.classList.remove('is-highlight'); });
    var card = document.querySelector('.centre-card[data-centre-id="' + id + '"]');
    if (card) {
      card.classList.add('is-highlight');
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(function () { card.classList.remove('is-highlight'); }, 1800);
    }
  }
  function focusCentre(id) {
    var m = mapMarkers[id];
    if (studioMap && m && m.getLatLng) {
      var ll = m.getLatLng();
      studioMap.flyTo(ll, Math.max(studioMap.getZoom(), 14));
      setTimeout(function () { m.openPopup(); }, 450);
    }
    highlightCard(id);
  }
  function syncMapMarkers(centres) {
    if (!studioMap || !markerLayer || !state.place) return;
    markerLayer.clearLayers();
    mapMarkers = {};
    L.marker([state.place.lat, state.place.lon], { icon: pinIcon('YOU', 'is-you') })
      .bindPopup('<strong>You searched here</strong><br>' + esc(state.place.name))
      .addTo(markerLayer);
    (centres || []).forEach(function (c, i) {
      var v = verdictFor(c);
      var feeTxt = isNum(fees[c.id]) ? fmtINR(fees[c.id]) + '/month — ' + v.text : 'Add fee to compare';
      var html = '<strong>' + (i + 1) + '. ' + esc(c.name) + '</strong><br>' + fmtKm(c.distanceKm) + ' away<br>' + esc(feeTxt) +
        '<br><a href="https://www.google.com/maps/search/?api=1&amp;query=' + c.lat + ',' + c.lon + '" target="_blank" rel="noopener noreferrer">Directions ↗</a>';
      var mk = L.marker([c.lat, c.lon], { icon: pinIcon(String(i + 1)) }).bindPopup(html);
      mk.on('click', function () { highlightCard(c.id); });
      mk.addTo(markerLayer);
      mapMarkers[c.id] = mk;
    });
  }
  function updateMap(place, radiusKm) {
    var el = $('result-map');
    if (!place || !el) return;
    ensureMap();
    if (!studioMap) {
      el.innerHTML = '<div class="map-fallback">Live map could not load (needs internet for map tiles) — the ranked list still works.</div>';
      return;
    }
    var zoom = radiusKm <= 3 ? 13 : radiusKm <= 5 ? 12 : radiusKm <= 10 ? 11 : 10;
    studioMap.setView([place.lat, place.lon], zoom);
    setTimeout(function () { studioMap.invalidateSize(); }, 60);
    syncMapMarkers(sortedCentres());
  }

  /* ---------- results rendering ---------- */
  function verdictFor(centre) {
    var fee = fees[centre.id];
    if (!isNum(fee)) return { cls: '', text: 'Add fee to compare' };
    if (fee <= state.budget) return { cls: 'is-within', text: 'Within budget' };
    return { cls: 'is-over', text: fmtINR(fee - state.budget) + ' over' };
  }
  function sortedCentres() {
    var list = state.centres.slice();
    if (state.sort === 'fee' || state.sort === 'fee-asc') {
      list.sort(function (a, b) {
        var fa = isNum(fees[a.id]) ? fees[a.id] : Infinity;
        var fb = isNum(fees[b.id]) ? fees[b.id] : Infinity;
        return fa - fb || a.distanceKm - b.distanceKm;
      });
    } else if (state.sort === 'fee-desc') {
      list.sort(function (a, b) {
        var fa = isNum(fees[a.id]) ? fees[a.id] : -Infinity;
        var fb = isNum(fees[b.id]) ? fees[b.id] : -Infinity;
        return fb - fa || a.distanceKm - b.distanceKm;
      });
    } else if (state.sort === 'contact') {
      list.sort(function (a, b) {
        var ca = (a.phone || a.website) ? 0 : 1, cb = (b.phone || b.website) ? 0 : 1;
        return ca - cb || a.distanceKm - b.distanceKm;
      });
    } else {
      list.sort(function (a, b) { return a.distanceKm - b.distanceKm; });
    }
    return list;
  }
  function isShortlisted(id) { return shortlist.some(function (c) { return c.id === id; }); }
  function renderResults() {
    var list = $('results-list'), empty = $('results-empty');
    var centres = sortedCentres().filter(function (c) {
      return !state.filterText || c.name.toLowerCase().indexOf(state.filterText) > -1;
    });
    $('result-place-label').textContent = state.place ? state.place.name : '—';
    if (!state.place) {
      $('result-count').textContent = 'No place searched yet';
      $('ai-summary-btn').hidden = true;
      $('result-source').textContent = '';
      list.innerHTML = ''; empty.hidden = true;
      return;
    }
    $('result-count').textContent = centres.length
      ? centres.length + (centres.length === 1 ? ' centre' : ' centres') + ' within ' + state.radiusKm + ' km of ' + state.place.name
      : 'No mapped centres found';
    $('result-source').textContent = state.source || '';
    $('ai-summary-btn').hidden = !centres.length;
    if (!centres.length) { list.innerHTML = ''; empty.hidden = false; return; }
    empty.hidden = true;
    list.innerHTML = centres.map(function (c, idx) {
      var v = verdictFor(c);
      var feeVal = isNum(fees[c.id]) ? fees[c.id] : '';
      var links = [];
      if (c.phone) links.push('<a href="tel:' + esc(c.phone.replace(/\s/g, '')) + '">Call ' + esc(c.phone) + '</a>');
      if (c.website) links.push('<a href="' + esc(c.website.indexOf('http') === 0 ? c.website : 'https://' + c.website) + '" target="_blank" rel="noopener noreferrer">Website ↗</a>');
      links.push('<a href="https://www.google.com/maps/search/?api=1&amp;query=' + c.lat + ',' + c.lon + '" target="_blank" rel="noopener noreferrer">Directions ↗</a>');
      return '<article class="centre-card" data-centre-id="' + esc(c.id) + '">' +
        '<div class="centre-top"><div class="centre-name"><span class="centre-num" aria-hidden="true">' + (idx + 1) + '</span><div><h3>' + esc(c.name) + '</h3>' +
        '<p class="centre-meta">' + esc(c.address || c.amenity || 'Coaching centre on OpenStreetMap') + '</p></div></div>' +
        '<span class="centre-dist">' + fmtKm(c.distanceKm) + '</span></div>' +
        '<div class="centre-links">' + links.join('') + '</div>' +
        '<div class="centre-fee-row">' +
        '<label class="sr-only" for="fee-' + esc(c.id.replace(/[^a-z0-9]/gi, '')) + '">Monthly fee you found for ' + esc(c.name) + ' in rupees</label>' +
        '<span class="fee-input-wrap"><span aria-hidden="true">₹</span><input type="number" min="0" step="50" inputmode="numeric" placeholder="Fee / month" value="' + (feeVal === '' ? '' : feeVal) + '" data-fee-input="' + esc(c.id) + '"></span>' +
        '<span class="verdict ' + v.cls + '" data-verdict>' + esc(v.text) + '</span>' +
        '<button class="row-btn' + (isShortlisted(c.id) ? ' is-shortlisted' : '') + '" type="button" data-toggle-shortlist="' + esc(c.id) + '" aria-pressed="' + (isShortlisted(c.id) ? 'true' : 'false') + '">' + (isShortlisted(c.id) ? 'Shortlisted' : 'Shortlist') + '</button>' +
        '</div>' +
        '</article>';
    }).join('');
    list.querySelectorAll('[data-fee-input]').forEach(function (input) {
      input.addEventListener('change', function () {
        var id = input.getAttribute('data-fee-input');
        var v = parseFloat(input.value);
        if (isNum(v) && v >= 0) fees[id] = Math.round(v); else delete fees[id];
        saveJSON(LS_FEES, fees);
        updateShortlistSnapshots();
        renderPlan();
        if (state.sort === 'fee-asc' || state.sort === 'fee-desc') { renderResults(); return; }
        var card = input.closest('.centre-card');
        var vd = card.querySelector('[data-verdict]');
        var centre = state.centres.filter(function (c) { return c.id === id; })[0];
        if (centre && vd) { var nv = verdictFor(centre); vd.className = 'verdict ' + nv.cls; vd.textContent = nv.text; }
        syncMapMarkers(centres);
      });
    });
    list.querySelectorAll('[data-toggle-shortlist]').forEach(function (btn) {
      btn.addEventListener('click', function () { toggleShortlist(btn.getAttribute('data-toggle-shortlist')); });
    });
    list.querySelectorAll('.centre-card').forEach(function (card) {
      card.addEventListener('click', function (e) {
        if (e.target.closest('input,button,a')) return;
        focusCentre(card.getAttribute('data-centre-id'));
      });
    });
    syncMapMarkers(centres);
  }
  function toggleShortlist(id) {
    if (isShortlisted(id)) {
      shortlist = shortlist.filter(function (c) { return c.id !== id; });
    } else {
      var c = state.centres.filter(function (x) { return x.id === id; })[0];
      if (c) shortlist.push(JSON.parse(JSON.stringify(c)));
    }
    saveJSON(LS_SHORTLIST, shortlist);
    updateShortlistPill();
    renderResults();
    renderPlan();
  }
  function updateShortlistSnapshots() {
    // keep saved snapshots' distances fresh if the centre is in current results
    shortlist = shortlist.map(function (s) {
      var live = state.centres.filter(function (c) { return c.id === s.id; })[0];
      return live ? JSON.parse(JSON.stringify(live)) : s;
    });
    saveJSON(LS_SHORTLIST, shortlist);
  }

  /* ---------- place loading: demo, cache, live Overpass ---------- */
  function applyResults(place, centres, sourceLabel) {
    state.place = place;
    state.centres = centres.filter(function (c) { return c.distanceKm <= state.radiusKm; });
    state.source = sourceLabel;
    document.querySelectorAll('[data-demo-place]').forEach(function (b) {
      b.classList.toggle('is-active', place && place.demoId === b.getAttribute('data-demo-place'));
    });
    $('place-input').value = place ? place.name : '';
    refreshFormUI();
    updateMap(place, state.radiusKm);
    hideError();
    renderResults();
    renderPlan();
    scheduleAiAnalysis();
    var navigate = state.userInitiated;
    state.userInitiated = false;
    if (navigate) goResultsPage();
  }
  function loadDemoPlace(id) {
    var demo = window.FEETFIT_DEMO;
    if (!demo || !demo.cities || !demo.cities[id]) {
      showError('<p><strong>Offline demo data unavailable.</strong> demo-centres.js was not found. Search a place above for live results.</p>');
      return;
    }
    var city = demo.cities[id];
    var place = { demoId: id, name: city.name, lat: city.lat, lon: city.lon };
    var centres = city.centres.map(function (c) {
      var copy = JSON.parse(JSON.stringify(c));
      copy.distanceKm = Math.round(haversineKm(city.lat, city.lon, c.lat, c.lon) * 10) / 10;
      return copy;
    });
    setStatus('Showing the saved snapshot for ' + city.name + ' (works offline). ' + centres.length + ' mapped centres within 10 km — your radius filter applies on top.');
    applyResults(place, centres, 'Saved snapshot · OpenStreetMap ' + fmtDateOf(city.fetchedAt));
  }
  function fmtDateOf(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : '· ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function cacheKeyFor(place) { return place.lat.toFixed(3) + ',' + place.lon.toFixed(3) + '@' + state.radiusKm; }
  function buildOverpassQuery(place) {
    var r = Math.round(state.radiusKm * 1000);
    return '[out:json][timeout:45];\n(\n' +
      'node["amenity"~"coaching|tutoring|language_school|training"](around:' + r + ',' + place.lat + ',' + place.lon + ');\n' +
      'way["amenity"~"coaching|tutoring|language_school|training"](around:' + r + ',' + place.lat + ',' + place.lon + ');\n' +
      'node["name"~"[Cc]oaching|[Tt]uition|[Cc]lasses|[Aa]cademy|[Ii]nstitute"](around:' + r + ',' + place.lat + ',' + place.lon + ');\n' +
      ');\nout center tags 80;';
  }
  function overpassFetch(place, urlIndex) {
    var url = OVERPASS_URLS[Math.min(urlIndex || 0, OVERPASS_URLS.length - 1)];
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 50000);
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'data=' + encodeURIComponent(buildOverpassQuery(place)),
      signal: ctrl.signal
    }).then(function (resp) {
      clearTimeout(timer);
      if (resp.status === 502 || resp.status === 504 || resp.status === 429) {
        if (urlIndex + 1 < OVERPASS_URLS.length) return overpassFetch(place, urlIndex + 1);
        var e = new Error('busy'); e.busy = true; throw e;
      }
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    }, function (e) {
      clearTimeout(timer);
      if (urlIndex + 1 < OVERPASS_URLS.length) return overpassFetch(place, urlIndex + 1);
      throw e;
    });
  }
  var NOMINATIM_EXCLUDE = ['sports_centre', 'recreation_ground', 'pitch', 'railway', 'college', 'bridleway', 'stadium', 'station'];
  function nominatimLiveSearch(place) {
    // Live fallback source: Nominatim term searches (1 req/s policy).
    var terms = ['coaching', 'tuition', 'academy', 'classes'];
    var d = (state.radiusKm / 111) * 1.3;
    var viewbox = (place.lon - d) + ',' + (place.lat + d) + ',' + (place.lon + d) + ',' + (place.lat - d);
    var seen = {}, all = [];
    function oneTerm(i) {
      if (i >= terms.length) return Promise.resolve(all);
      var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=40&addressdetails=1&viewbox=' +
        encodeURIComponent(viewbox) + '&bounded=1&q=' + encodeURIComponent(terms[i]);
      return fetch(url, { signal: AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (rows) {
        (rows || []).forEach(function (r) {
          var nm = (r.display_name || '').split(',')[0].trim();
          if (!nm || NOMINATIM_EXCLUDE.indexOf(r.type) > -1 || !NAME_RE.test(nm)) return;
          var lat = parseFloat(r.lat), lon = parseFloat(r.lon);
          if (!isNum(lat) || !isNum(lon)) return;
          var dist = Math.round(haversineKm(place.lat, place.lon, lat, lon) * 10) / 10;
          if (dist > state.radiusKm) return;
          var k = nm.toLowerCase() + '@' + lat.toFixed(3) + ',' + lon.toFixed(3);
          if (seen[k]) return; seen[k] = 1;
          all.push({
            id: 'nominatim/' + r.osm_type + '/' + r.osm_id, name: nm, lat: lat, lon: lon,
            distanceKm: dist, amenity: r.type || '', phone: '', website: '',
            address: (r.address && (r.address.suburb || r.address.neighbourhood)) || ''
          });
        });
        return waitMs(1100).then(function () { return oneTerm(i + 1); });
      });
    }
    return oneTerm(0).then(function (list) {
      list.sort(function (a, b) { return a.distanceKm - b.distanceKm; });
      return list.slice(0, 40);
    });
  }
  function waitMs(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function loadLivePlace(place, demoFallbackId) {
    // Live-first chain: browser cache -> Overpass (mirrors) -> Nominatim live
    // -> bundled snapshot (only when a demo city matches). Previous results
    // stay visible until new ones are ready.
    var key = cacheKeyFor(place);
    if (cache[key]) {
      var hit = cache[key];
      setStatus('Showing centres for ' + place.name + ' from this browser’s cache (saved ' + fmtDateOf(hit.at) + ').');
      applyResults(hit.place, hit.centres, 'Cached · OpenStreetMap');
      return;
    }
    hideError();
    setStatus('Live: asking OpenStreetMap for coaching centres near ' + place.name + ' (within ' + state.radiusKm + ' km)…');
    function finish(centres, sourceLabel) {
      var cleanPlace = { name: place.name, lat: place.lat, lon: place.lon };
      cache[key] = { place: cleanPlace, centres: centres, at: new Date().toISOString() };
      saveJSON(LS_CACHE, cache);
      if (!centres.length) {
        setStatus('No coaching centres are mapped within ' + state.radiusKm + ' km of ' + place.name + ' on OpenStreetMap. Try a wider radius or a nearby area — FeeFit will not invent places.');
      } else {
        setStatus(centres.length + ' live mapped centres found near ' + place.name + '. Add the fee you were quoted to see budget verdicts.');
      }
      applyResults(cleanPlace, centres, sourceLabel);
    }
    overpassFetch(place, 0).then(function (json) {
      var centres = dedupeSort((json.elements || []).map(function (el) { return cleanCentre(el, place.lat, place.lon); }).filter(Boolean))
        .filter(function (c) { return c.distanceKm <= state.radiusKm; });
      finish(centres, 'Live · OpenStreetMap (Overpass)');
    }).catch(function () {
      setStatus('Map service busy — trying OpenStreetMap search (Nominatim) live…');
      return nominatimLiveSearch(place).then(function (centres) {
        finish(centres, 'Live · OpenStreetMap (Nominatim)');
      }).catch(function () {
        if (demoFallbackId) {
          setStatus('Live services unreachable right now — showing the saved snapshot for this demo city instead of a blank screen.');
          loadDemoPlace(demoFallbackId);
          return;
        }
        showError('<p><strong>Live map services are unreachable right now.</strong> Both OpenStreetMap endpoints failed. Check your connection and search again — demo cities on the left still work offline.</p>');
        setStatus('');
      });
    });
  }

  /* geocoding */
  function geocode(q) {
    var url = GEOCODING_URL + '?name=' + encodeURIComponent(q) + '&count=6&language=en&format=json';
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, 30000);
    return fetch(url, { signal: ctrl.signal }).then(function (r) {
      clearTimeout(t);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }, function (e) { clearTimeout(t); throw e; }).then(function (j) {
      return ((j && j.results) || []).filter(function (r) { return isNum(r.latitude) && isNum(r.longitude); }).slice(0, 6)
        .map(function (r) { return { name: [r.name, r.admin1].filter(Boolean).join(', '), lat: r.latitude, lon: r.lon, lon2: r.longitude, lonVal: r.longitude, label: [r.name, r.admin1, r.country].filter(Boolean).join(', ') }; })
        .map(function (r) { return { name: r.name, lat: r.lat, lon: r.lonVal, label: r.label }; });
    });
  }
  var suggBox = $('place-suggestions');
  function showSuggestions(list) {
    suggBox.innerHTML = '';
    if (!list.length) { suggBox.innerHTML = '<div class="suggestion-empty">No place found. Try another spelling or a nearby town.</div>'; }
    else list.forEach(function (p) {
      var d = document.createElement('div');
      d.className = 'suggestion'; d.setAttribute('role', 'option');
      var a = document.createElement('span'); a.textContent = p.label;
      var b = document.createElement('small');
      b.textContent = Math.abs(p.lat).toFixed(2) + '°' + (p.lat >= 0 ? 'N' : 'S') + ', ' + Math.abs(p.lon).toFixed(2) + '°' + (p.lon >= 0 ? 'E' : 'W');
      d.appendChild(a); d.appendChild(b);
      d.addEventListener('click', function () { suggBox.hidden = true; state.userInitiated = true; loadLivePlace(p); });
      suggBox.appendChild(d);
    });
    suggBox.hidden = false;
  }
  var debounce = null, geoCtrl = null;
  $('place-input').addEventListener('input', function () {
    clearTimeout(debounce);
    var q = this.value.trim();
    if (q.length < 2) { suggBox.hidden = true; return; }
    debounce = setTimeout(function () {
      geocode(q).then(function (list) { showSuggestions(list); })
        .catch(function () { showSuggestions([]); });
    }, 300);
  });
  $('place-input').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); runPlaceSearch(); }
    if (e.key === 'Escape') suggBox.hidden = true;
  });
  function runPlaceSearch() {
    var q = $('place-input').value.trim();
    if (q.length < 2) { setStatus('Type at least two letters of a place, or pick a demo city.'); return; }
    // exact demo city name -> offline snapshot
    var demo = window.FEETFIT_DEMO;
    if (demo && demo.cities) {
      var hit = Object.keys(demo.cities).filter(function (k) { return demo.cities[k].name.toLowerCase() === q.toLowerCase(); })[0];
      if (hit) { state.userInitiated = true; loadDemoPlace(hit); return; }
    }
    suggBox.hidden = true;
    setStatus('Locating “' + q + '”…');
    geocode(q).then(function (list) {
      if (!list.length) { setStatus('No place found for “' + q + '”. Try another spelling or a nearby town.'); return; }
      if (list.length === 1) { state.userInitiated = true; loadLivePlace(list[0]); }
      else { setStatus('Pick the right place:'); showSuggestions(list); }
    }).catch(function () {
      setStatus('Live search unavailable right now. Check your connection, or use a demo city (works offline).');
    });
  }
  $('place-search-btn').addEventListener('click', runPlaceSearch);
  document.addEventListener('click', function (e) {
    if (!e.target.closest || (!e.target.closest('#place-input') && !e.target.closest('#place-suggestions'))) suggBox.hidden = true;
  });
  document.querySelectorAll('[data-demo-place]').forEach(function (b) {
    b.addEventListener('click', function () { hideError(); state.userInitiated = true; loadDemoPlace(b.getAttribute('data-demo-place')); });
  });
  $('locate-btn').addEventListener('click', function () {
    var msg = $('locate-msg');
    if (!navigator.geolocation) { msg.textContent = 'Location is not available in this browser.'; return; }
    msg.textContent = 'Finding your location…';
    navigator.geolocation.getCurrentPosition(function (pos) {
      msg.textContent = '';
      state.userInitiated = true;
      loadLivePlace({ name: 'Your location', lat: pos.coords.latitude, lon: pos.coords.longitude });
    }, function () {
      msg.textContent = 'Location unavailable or denied. Search for a place instead.';
    }, { timeout: 15000 });
  });

  /* left-box controls */
  function syncBudgetDisplay() {
    var monthly = state.budget;
    $('budget-input').value = fmtIndian(state.period === 'yearly' ? monthly * 12 : monthly);
    $('budget-slider').value = Math.min(monthly, 30000);
    $('period-suffix').textContent = state.period === 'yearly' ? '/ year' : '/ month';
    $('budget-equivalent').textContent = state.period === 'yearly'
      ? '= ' + fmtINR(monthly) + ' a month'
      : '= ' + fmtINR(monthly * 12) + ' a year';
    var mBtn = $('period-monthly'), yBtn = $('period-yearly');
    mBtn.classList.toggle('is-active', state.period === 'monthly');
    yBtn.classList.toggle('is-active', state.period === 'yearly');
    mBtn.setAttribute('aria-pressed', state.period === 'monthly' ? 'true' : 'false');
    yBtn.setAttribute('aria-pressed', state.period === 'yearly' ? 'true' : 'false');
    refreshFormUI();
  }
  function onBudgetChange(from) {
    if (from === 'slider') {
      state.budget = Math.max(0, Math.round(parseFloat($('budget-slider').value) || 0));
    } else {
      var v = parseFloat(String($('budget-input').value).replace(/,/g, ''));
      if (!isNum(v) || v < 0) v = 0;
      state.budget = state.period === 'yearly' ? Math.round(v / 12) : Math.round(v);
    }
    saveJSON(LS_BUDGET, state.budget);
    syncBudgetDisplay();
    renderResults();
    renderPlan();
    scheduleAiAnalysis();
  }
  $('period-monthly').addEventListener('click', function () { state.period = 'monthly'; syncBudgetDisplay(); });
  $('period-yearly').addEventListener('click', function () { state.period = 'yearly'; syncBudgetDisplay(); });
  $('centre-filter').addEventListener('input', function () {
    state.filterText = this.value.trim().toLowerCase();
    renderResults();
  });
  $('budget-input').addEventListener('change', function () { onBudgetChange('input'); });
  $('budget-slider').addEventListener('input', function () { onBudgetChange('slider'); });
  $('radius-select').addEventListener('change', function () {
    state.radiusKm = parseFloat(this.value) || 5;
    if (state.place) {
      // re-filter from whatever we have: demo centres were fetched within 10 km;
      // live results are cached per radius, so refetch live places beyond cache.
      var demo = window.FEETFIT_DEMO;
      if (state.place.demoId && demo && demo.cities[state.place.demoId]) {
        var city = demo.cities[state.place.demoId];
        var centres = city.centres.map(function (c) {
          var copy = JSON.parse(JSON.stringify(c));
          copy.distanceKm = Math.round(haversineKm(city.lat, city.lon, c.lat, c.lon) * 10) / 10;
          return copy;
        });
        applyResults(state.place, centres, 'Saved snapshot · OpenStreetMap ' + fmtDateOf(city.fetchedAt));
      } else {
        loadLivePlace(state.place);
      }
    }
  });
  $('sort-select').addEventListener('change', function () { state.sort = this.value; renderResults(); });

  /* ---------- plan view ---------- */
  function travelEstimate(c) {
    return 2 * (c.distanceKm || 0) * (planOpts.trips || 0) * (planOpts.perKm || 0);
  }
  function renderPlan() {
    updateShortlistPill();
    var listEl = $('plan-list');
    if (!shortlist.length) {
      listEl.innerHTML = '<div class="empty-state">Nothing shortlisted yet.<br>On the Dashboard, tap <strong>Shortlist</strong> on centres worth considering — they collect here with your fees.</div>';
    } else {
      listEl.innerHTML = shortlist.map(function (c) {
        var fee = fees[c.id];
        return '<article class="plan-item"><div class="centre-top"><div><h3>' + esc(c.name) + '</h3>' +
          '<p class="centre-meta">' + fmtKm(c.distanceKm) + ' away' + (c.address ? ' · ' + esc(c.address) : '') + '</p></div>' +
          '<span class="centre-dist">' + (isNum(fee) ? fmtINR(fee) + '<small style="font-size:.75rem;color:var(--muted)"> /mo</small>' : '<span style="font-size:.9rem;color:var(--muted)">no fee typed yet</span>') + '</span></div>' +
          '<div class="centre-links">' +
          (isNum(fee) ? '<span>Travel est. ' + fmtINR(travelEstimate(c)) + '/mo</span>' : '<span>Add its fee on the Dashboard to count it here.</span>') +
          ' <button class="row-btn" type="button" data-remove-shortlist="' + esc(c.id) + '">Remove</button></div></article>';
      }).join('');
      listEl.querySelectorAll('[data-remove-shortlist]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.getAttribute('data-remove-shortlist');
          shortlist = shortlist.filter(function (c) { return c.id !== id; });
          saveJSON(LS_SHORTLIST, shortlist);
          updateShortlistPill(); renderPlan(); renderResults();
        });
      });
    }
    var feesTotal = shortlist.reduce(function (s, c) { return s + (isNum(fees[c.id]) ? fees[c.id] : 0); }, 0);
    var travelTotal = shortlist.reduce(function (s, c) { return s + travelEstimate(c); }, 0);
    var grand = feesTotal + travelTotal;
    $('plan-fees').textContent = fmtINR(feesTotal);
    $('plan-travel').textContent = fmtINR(travelTotal);
    $('plan-total').textContent = fmtINR(grand);
    $('plan-budget').textContent = fmtINR(state.budget);
    var verdict = $('plan-verdict');
    if (!shortlist.length) verdict.textContent = '—';
    else if (grand <= state.budget) { verdict.textContent = fmtINR(state.budget - grand) + ' under'; verdict.style.color = 'var(--green)'; }
    else { verdict.textContent = fmtINR(grand - state.budget) + ' over'; verdict.style.color = 'var(--red)'; }
    // goal
    var leftover = state.budget - grand;
    var goalEl = $('plan-goal');
    if (!planOpts.goal || planOpts.goal <= 0) goalEl.textContent = '';
    else if (leftover <= 0) goalEl.textContent = 'This plan is over budget, so there is nothing left to save toward ₹' + fmtInt(planOpts.goal) + ' yet. Trim a centre or travel first — then the goal gets a monthly amount.';
    else {
      var months = Math.ceil(planOpts.goal / leftover);
      goalEl.textContent = 'Saving ' + fmtINR(leftover) + '/month reaches ₹' + fmtInt(planOpts.goal) + ' in about ' + months + (months === 1 ? ' month.' : ' months.');
    }
  }
  function fmtInt(v) { return Math.round(v).toLocaleString('en-IN'); }
  $('trips-input').value = planOpts.trips;
  $('perkm-input').value = planOpts.perKm;
  $('goal-input').value = planOpts.goal || '';
  ['trips-input', 'perkm-input', 'goal-input'].forEach(function (id) {
    $(id).addEventListener('change', function () {
      planOpts.trips = Math.max(0, parseFloat($('trips-input').value) || 0);
      planOpts.perKm = Math.max(0, parseFloat($('perkm-input').value) || 0);
      planOpts.goal = Math.max(0, parseFloat($('goal-input').value) || 0);
      saveJSON(LS_PLAN, planOpts);
      renderPlan();
    });
  });
  $('clear-all').addEventListener('click', function () {
    fees = {}; shortlist = []; cache = {};
    saveJSON(LS_FEES, fees); saveJSON(LS_SHORTLIST, shortlist); saveJSON(LS_CACHE, cache);
    updateShortlistPill(); renderPlan(); renderResults();
    setStatus('Shortlist, fees and cached results deleted from this browser.');
  });

  /* ---------- AI coach (optional, user-triggered, numbers-only context) ---------- */
  var AI_URL = 'https://text.pollinations.ai/';
  function planContextText() {
    var lines = [];
    if (whyValue()) lines.push('Why the student wants coaching (their words): ' + whyValue());
    lines.push('Student monthly coaching budget: ' + fmtINR(state.budget));
    lines.push('Assumptions: ' + planOpts.trips + ' class days/month, travel estimate ' + fmtINR(planOpts.perKm) + ' per km one-way (round trip counted).');
    if (planOpts.goal > 0) lines.push('Savings goal: ' + fmtINR(planOpts.goal));
    if (!shortlist.length) { lines.push('Shortlist: empty.'); return lines.join('\n'); }
    lines.push('Shortlisted centres:');
    shortlist.forEach(function (c) {
      lines.push('- ' + c.name + ': ' + fmtKm(c.distanceKm) + ' away, fee ' + (isNum(fees[c.id]) ? fmtINR(fees[c.id]) + '/month (student-entered)' : 'not added yet') + ', travel estimate ' + fmtINR(travelEstimate(c)) + '/month');
    });
    var ft = shortlist.reduce(function (s, c) { return s + (isNum(fees[c.id]) ? fees[c.id] : 0); }, 0);
    var tt = shortlist.reduce(function (s, c) { return s + travelEstimate(c); }, 0);
    lines.push('Totals: fees ' + fmtINR(ft) + ', travel ' + fmtINR(tt) + ', month total ' + fmtINR(ft + tt) + '.');
    return lines.join('\n');
  }
  function deterministicAnswer(q) {
    var lower = (q || '').toLowerCase();
    var ft = shortlist.reduce(function (s, c) { return s + (isNum(fees[c.id]) ? fees[c.id] : 0); }, 0);
    var tt = shortlist.reduce(function (s, c) { return s + travelEstimate(c); }, 0);
    var grand = ft + tt;
    if (!shortlist.length) return 'Your shortlist is empty, so there is nothing to total yet. On the Dashboard, shortlist a centre and add the fee you were quoted — then ask me again and I will run the exact numbers.';
    if (lower.indexOf('afford') > -1 || lower.indexOf('over') > -1 || lower.indexOf('cut') > -1) {
      if (grand <= state.budget) return 'Yes — on your numbers. Fees ' + fmtINR(ft) + ' + travel ' + fmtINR(tt) + ' = ' + fmtINR(grand) + ', which is ' + fmtINR(state.budget - grand) + ' under your ' + fmtINR(state.budget) + ' budget. Centres without a fee added are not counted, so add any missing fee to be sure.';
      return 'Not quite. Fees ' + fmtINR(ft) + ' + travel ' + fmtINR(tt) + ' = ' + fmtINR(grand) + ', which is ' + fmtINR(grand - state.budget) + ' over your ' + fmtINR(state.budget) + ' budget. First cut to look at: the centre whose fee + travel is highest, or reduce class-days travel cost if your timetable allows. Add fees for any unpriced centre before deciding finally.';
    }
    if (lower.indexOf('cheapest') > -1 || lower.indexOf('cost') > -1) {
      var priced = shortlist.filter(function (c) { return isNum(fees[c.id]); });
      if (!priced.length) return 'No shortlisted centre has a fee added yet, so I cannot rank cost honestly. Add the fee you were quoted for each centre and I will compare fee + travel together.';
      priced.sort(function (a, b) { return (fees[a.id] + travelEstimate(a)) - (fees[b.id] + travelEstimate(b)); });
      var best = priced[0];
      return 'Cheapest overall is ' + best.name + ': fee ' + fmtINR(fees[best.id]) + ' + travel ' + fmtINR(travelEstimate(best)) + ' = ' + fmtINR(fees[best.id] + travelEstimate(best)) + '/month. Distance matters: a slightly higher fee closer home can win once travel is counted.';
    }
    if (lower.indexOf('goal') > -1 || lower.indexOf('save') > -1 || lower.indexOf('faster') > -1) {
      if (!planOpts.goal) return 'You have no savings goal set yet. Type one in the box above (for example an admission fee) and I will compute months-to-goal from what is actually left after fees and travel.';
      var left = state.budget - grand;
      if (left <= 0) return 'Your goal is ' + fmtINR(planOpts.goal) + ', but this plan is already ' + fmtINR(-left) + ' over budget, so there is no leftover to save with yet. Bring the month total under ' + fmtINR(state.budget) + ' first; then every rupee left over shortens the goal month by month.';
      return 'With ' + fmtINR(left) + '/month left after fees and travel, a ' + fmtINR(planOpts.goal) + ' goal takes about ' + Math.ceil(planOpts.goal / left) + ' months. Faster options, in order: pick a nearer centre (cuts travel every month), or raise the budget only if the money is real — never on paper.';
    }
    if (lower.indexOf('near') > -1 || lower.indexOf('distance') > -1 || lower.indexOf('closest') > -1) {
      var near = shortlist.slice().sort(function (a, b) { return a.distanceKm - b.distanceKm; })[0];
      return 'The closest shortlisted centre is ' + near.name + ' at ' + fmtKm(near.distanceKm) + '. Straight-line distance only — check the map for your actual route.';
    }
    return 'On your numbers: budget ' + fmtINR(state.budget) + ', fees ' + fmtINR(ft) + ', travel estimate ' + fmtINR(tt) + ', month total ' + fmtINR(grand) + '. ' +
      (grand <= state.budget ? 'That fits your budget with ' + fmtINR(state.budget - grand) + ' left.' : 'That is ' + fmtINR(grand - state.budget) + ' over your budget.') +
      ' Remember: centres without a fee you added are not counted in these totals.';
  }
  function showAiAnswer(text, sourceLabel) {
    var box = $('ai-answer');
    box.hidden = false;
    box.textContent = '';
    var p = document.createElement('span'); p.textContent = text;
    var s = document.createElement('span'); s.className = 'ai-source'; s.textContent = sourceLabel;
    box.appendChild(p); box.appendChild(s);
  }
  function askAI(question) {
    var q = (question || '').trim();
    if (!q) { setStatus('Type a question for the AI coach, or tap a suggestion.'); return; }
    var btn = $('ai-ask-btn');
    btn.disabled = true; btn.textContent = 'Thinking…';
    showAiAnswer('Thinking using only the numbers on this page…', 'FeeFit calculations');
    var prompt = 'You are FeeFit, a calm student budget coach. Use ONLY these student-provided numbers. ' +
      'Never invent fees, centres, ratings, discounts or results. If a fee is not listed, say it is not added yet. ' +
      'Answer in plain simple English, at most 90 words, concrete numbers, no hype.\n\nDATA:\n' + planContextText() + '\n\nQUESTION: ' + q;
    callAI(prompt).then(function (text) {
      btn.disabled = false; btn.textContent = 'Ask AI';
      showAiAnswer(text, 'AI reply · check the numbers above · fees are yours');
    }).catch(function () {
      btn.disabled = false; btn.textContent = 'Ask AI';
      showAiAnswer(deterministicAnswer(q), 'AI unreachable — answered by FeeFit calculations');
    });
  }
  document.querySelectorAll('[data-ai-question]').forEach(function (b) {
    b.addEventListener('click', function () { $('ai-question').value = b.getAttribute('data-ai-question'); askAI(b.getAttribute('data-ai-question')); });
  });
  $('ai-ask-btn').addEventListener('click', function () { askAI($('ai-question').value); });
  $('ai-question').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); askAI(this.value); } });

  /* ---------- AI Coach workspace + results summary ---------- */
  function resultsContextText() {
    var lines = [];
    lines.push('Place searched: ' + (state.place ? state.place.name : 'none yet') + ' · radius ' + state.radiusKm + ' km · budget ' + fmtINR(state.budget));
    if (whyValue()) lines.push('Why the student wants coaching (their words): ' + whyValue() + ' — recommend only centres/levels that fit this; a Class 10 student does not need Class 12 (JEE/NEET) advice unless they said so.');
    if (state.place && state.centres.length) {
      lines.push('Mapped centres (nearest first, up to 8):');
      sortedCentres().slice(0, 8).forEach(function (c) {
        lines.push('- ' + c.name + ': ' + fmtKm(c.distanceKm) + ', fee ' + (isNum(fees[c.id]) ? fmtINR(fees[c.id]) + '/month (student-entered)' : 'not added yet') + ', contact ' + ((c.phone || c.website) ? 'available on map listing' : 'not on map listing'));
      });
    } else lines.push('Mapped centres: none loaded yet.');
    return lines.join('\n');
  }
  function fullCoachContext() {
    return '=== CURRENT RESULTS ===\n' + resultsContextText() + '\n\n=== MY PLAN ===\n' + planContextText();
  }
  var aiSettings = Object.assign({ preset: 'pollinations', endpoint: '', model: '', key: '' }, loadJSON(LS_AI, {}));
  function trimAI(t) {
    t = (t || '').trim();
    if (!t) throw new Error('empty');
    return t.length > 1400 ? t.slice(0, 1400) + '…' : t;
  }
  function pollinationsCall(prompt) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 25000);
    return fetch(AI_URL + encodeURIComponent(prompt), { signal: ctrl.signal }).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }, function (e) { clearTimeout(timer); throw e; }).then(trimAI);
  }
  function callAI(prompt) {
    // Bring-your-own-key path (OpenAI-compatible). Key lives only in this
    // browser's localStorage; never in project files.
    if (aiSettings.key && aiSettings.endpoint) {
      var base = aiSettings.endpoint.replace(/\/+$/, '');
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 25000);
      return fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + aiSettings.key },
        body: JSON.stringify({ model: aiSettings.model || 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }] }),
        signal: ctrl.signal
      }).then(function (r) {
        clearTimeout(timer);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }, function (e) { clearTimeout(timer); throw e; }).then(function (j) {
        var t = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        return trimAI(t);
      }).catch(function () { return pollinationsCall(prompt); });
    }
    return pollinationsCall(prompt);
  }
  function saveAiSettings(silent) {
    aiSettings.preset = $('ai-preset').value;
    aiSettings.endpoint = $('ai-endpoint').value.trim();
    aiSettings.model = $('ai-model').value.trim();
    aiSettings.key = $('ai-key').value.trim();
    saveJSON(LS_AI, aiSettings);
    if (silent) return;
    var st = $('ai-provider-status');
    var label = $('ai-preset').options[$('ai-preset').selectedIndex].textContent.split(' — ')[0];
    if (aiSettings.key && aiSettings.endpoint) {
      st.textContent = 'Active provider: ' + label + (aiSettings.model ? ' · ' + aiSettings.model : '') + '. Key stays in this browser only.';
    } else {
      st.textContent = 'Active provider: Pollinations (free, no key). A pasted key is needed to use ' + label + '.';
    }
  }
  $('ai-preset').addEventListener('change', function () {
    var presets = {
      tokenharbor: { endpoint: 'https://tokenharbor.ai/v1', model: 'deepseek-v4.1-flash:free' },
      tokenrouter: { endpoint: 'https://api.tokenrouter.com/v1', model: 'deepseek/deepseek-v4.1-flash-1214-free' },
      groq: { endpoint: 'https://api.groq.com/openai/v1', model: 'qwen/qwen3.8-27b' },
      openrouter: { endpoint: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
      gemini: { endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-latest' }
    };
    if (presets[this.value]) {
      $('ai-endpoint').value = presets[this.value].endpoint;
      if (presets[this.value].model) $('ai-model').value = presets[this.value].model;
    }
    if (this.value === 'pollinations') { $('ai-endpoint').value = ''; $('ai-model').value = ''; $('ai-key').value = ''; }
    saveAiSettings();
  });
  ['ai-endpoint', 'ai-model', 'ai-key'].forEach(function (id) {
    $(id).addEventListener('change', saveAiSettings);
  });
  var AI_RULES = 'You are FeeFit AI, a calm student budget coach. Rules: use ONLY the numbers provided; never invent fees, centres, ratings, discounts, results or deadlines; if a fee is not listed say it is not added yet; plain simple English; at most 110 words unless a plan needs slightly more; concrete next step at the end. ';
  function deterministicSummary() {
    var cs = sortedCentres();
    if (!cs.length) return 'No centres are loaded yet, so there is nothing honest to summarise. Search a place on the left (demo cities work offline) and try again.';
    var nearest = cs[0];
    var withContact = cs.filter(function (c) { return c.phone || c.website; });
    var pricedWithin = cs.filter(function (c) { return isNum(fees[c.id]) && fees[c.id] <= state.budget; });
    var pricedOver = cs.filter(function (c) { return isNum(fees[c.id]) && fees[c.id] > state.budget; });
    var unpriced = cs.filter(function (c) { return !isNum(fees[c.id]); });
    var out = 'Nearest is ' + nearest.name + ' at ' + fmtKm(nearest.distanceKm) + '. ';
    if (pricedWithin.length) out += pricedWithin.length + ' centre(s) you priced fit your ' + fmtINR(state.budget) + ' budget. ';
    if (pricedOver.length) out += pricedOver.length + ' priced centre(s) are over your budget — check the red chips. ';
    if (withContact.length) out += withContact.length + ' centre(s) list phone/website on the map, so you can enquire for a real fee. ';
    if (unpriced.length) out += unpriced.length + ' centre(s) still need a fee from you before any verdict is possible.';
    else out += 'Every listed centre now has a fee from you.';
    return out;
  }
  function setAiSummaryBtn(label) {
    var b = $('ai-summary-btn');
    if (b) { b.disabled = label === 'AI is thinking…'; b.textContent = label; }
  }
  $('ai-summary-btn').addEventListener('click', function () {
    setAiSummaryBtn('AI is thinking…');
    var box = $('ai-summary');
    box.hidden = false;
    box.textContent = 'Summarising only the numbers on this page…';
    var prompt = AI_RULES + 'Summarise these search results for the student: nearest option, anything priced within/over budget, contact-ready centres, and what fee information is still missing.\n\nDATA:\n' + resultsContextText() + '\n\nBUDGET: ' + fmtINR(state.budget);
    callAI(prompt).then(function (text) {
      setAiSummaryBtn('AI: re-run analysis');
      box.textContent = '';
      var p = document.createElement('span'); p.textContent = text;
      var s = document.createElement('span'); s.className = 'ai-source'; s.textContent = 'AI summary · fees shown are the ones you added';
      box.appendChild(p); box.appendChild(s);
    }).catch(function () {
      setAiSummaryBtn('AI: re-run analysis');
      box.textContent = '';
      var p2 = document.createElement('span'); p2.textContent = deterministicSummary();
      var s2 = document.createElement('span'); s2.className = 'ai-source'; s2.textContent = 'AI unreachable — summarised by FeeFit calculations';
      box.appendChild(p2); box.appendChild(s2);
    });
  });
  function renderCoachContext() {
    $('coach-context-body').textContent = fullCoachContext();
  }
  $('coach-refresh').addEventListener('click', renderCoachContext);
  function addChatMsg(who, text, label) {
    var log = $('chat-log');
    var d = document.createElement('div');
    d.className = 'chat-msg ' + (who === 'user' ? 'chat-user' : 'chat-ai');
    var p = document.createElement('p'); p.textContent = text;
    var s = document.createElement('span'); s.className = 'chat-who'; s.textContent = label || who;
    d.appendChild(p); d.appendChild(s);
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }
  function sendChat(question) {
    var q = (question || '').trim();
    if (!q) return;
    addChatMsg('user', q, 'You');
    var think = addChatMsg('ai', 'Thinking with your numbers…', 'FeeFit AI');
    var btn = $('chat-send');
    btn.disabled = true; btn.textContent = 'Thinking…';
    renderCoachContext();
    var prompt = AI_RULES + 'Answer the student question using this context.\n\nCONTEXT:\n' + fullCoachContext() + '\n\nQUESTION: ' + q;
    callAI(prompt).then(function (text) {
      btn.disabled = false; btn.textContent = 'Ask AI';
      think.querySelector('p').textContent = text;
      think.querySelector('.chat-who').textContent = 'FeeFit AI · numbers from this page';
    }).catch(function () {
      btn.disabled = false; btn.textContent = 'Ask AI';
      think.querySelector('p').textContent = deterministicAnswer(q);
      think.querySelector('.chat-who').textContent = 'AI unreachable — FeeFit calculations';
    });
    $('chat-log').scrollTop = $('chat-log').scrollHeight;
  }
  document.querySelectorAll('[data-coach-question]').forEach(function (b) {
    b.addEventListener('click', function () { $('chat-input').value = b.getAttribute('data-coach-question'); sendChat(b.getAttribute('data-coach-question')); });
  });
  $('chat-send').addEventListener('click', function () { sendChat($('chat-input').value); $('chat-input').value = ''; });
  $('chat-input').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); sendChat(this.value); this.value = ''; }
  });

  /* ---------- automatic AI analysis of current results ---------- */
  var aiSchedTimer = null, aiSchedSig = '';
  function writeAiSummary(text, label) {
    var box = $('ai-summary');
    if (!box) return;
    box.hidden = false;
    box.textContent = '';
    var p = document.createElement('span'); p.textContent = text;
    var s = document.createElement('span'); s.className = 'ai-source'; s.textContent = label;
    box.appendChild(p); box.appendChild(s);
  }
  function runAiAnalysis() {
    var prompt = AI_RULES + 'Analyse these results for the student: which centres look best first and why (distance, priced within/over budget, contact available), what fee information is still missing, and one clear next step. Use only the data below.\n\nDATA:\n' + fullCoachContext();
    callAI(prompt).then(function (text) {
      writeAiSummary(text, 'AI analysis · based only on the numbers here');
    }).catch(function () {
      writeAiSummary(deterministicSummary(), 'AI unavailable — FeeFit calculation');
    });
  }
  function scheduleAiAnalysis() {
    if (!state.place || !state.centres.length) return;
    var sig = state.place.name + '|' + state.centres.length + '|' + state.budget + '|' + state.radiusKm + '|' + state.sort + '|' + whyValue();
    if (sig === aiSchedSig) return;
    aiSchedSig = sig;
    clearTimeout(aiSchedTimer);
    aiSchedTimer = setTimeout(runAiAnalysis, 1000);
  }

  /* ---------- why do you want coaching (student's words -> AI context) ---------- */
  function whyValue() {
    var el = $('why-input');
    return el ? el.value.trim() : '';
  }
  function saveWhy() {
    saveJSON(LS_WHY, whyValue());
    refreshFormUI();
    scheduleAiAnalysis();
  }
  $('why-input').addEventListener('change', saveWhy);
  $('why-input').addEventListener('input', function () { saveJSON(LS_WHY, this.value.trim()); });
  document.querySelectorAll('[data-why]').forEach(function (b) {
    b.addEventListener('click', function () {
      $('why-input').value = b.getAttribute('data-why');
      saveWhy();
      document.querySelectorAll('[data-why]').forEach(function (x) { x.classList.toggle('is-active', x === b); });
    });
  });

  /* ---------- enquiry form UI (paper skin: ticks, ruler marks, remarks, cache note, stamp) ---------- */
  var LS_PF_TICKS = 'feefit_form_ticks_v1';
  var pfTicks = loadJSON(LS_PF_TICKS, { cls: [], exams: [], subjects: [] });
  var pfClassBoxes = [], pfExamBoxes = [], pfSubjectBoxes = [];

  function pfSetStampBusy(on) {
    var btn = $('goto-results-btn'), txt = $('pf-stamp-text');
    var busy = !!on;
    if (!btn) return;
    btn.classList.toggle('is-busy', busy);
    if (busy) btn.setAttribute('data-busy', '1'); else btn.removeAttribute('data-busy');
    if (!busy) btn.classList.remove('is-slam');
    if (txt) txt.textContent = busy ? 'Searching...' : 'Find Centres';
  }
  function pfMarkMissing() {
    var field = $('pf-field-city');
    if (!field) return;
    field.classList.add('is-missing');
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (field.scrollIntoView) field.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
  }
  function pfSubmitSlam() {
    // stamp slams down (180ms) then the existing Find Centres action runs; reduced motion = instant.
    var btn = $('goto-results-btn');
    if (!btn) return false;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { pfSetStampBusy(true); return false; }
    var sheet = document.getElementById('pf-form');
    btn.classList.remove('is-slam'); void btn.offsetWidth;
    btn.classList.add('is-slam');
    if (sheet) { sheet.classList.remove('is-shaking'); void sheet.offsetWidth; sheet.classList.add('is-shaking'); }
    pfSetStampBusy(true);
    setTimeout(function () { goResultsPage(); }, 200);
    return true;
  }
  function refreshFormUI() {
    var root = document.getElementById('pf-form');
    if (!root) return;
    var txt = whyValue();
    var remarks = { classes: [], exams: [], subjects: [] };
    pfClassBoxes.forEach(function (b) { if (b.checked) remarks.classes.push(b.getAttribute('data-pf-class')); });
    if (!remarks.classes.length) { var cm = txt.match(/\bclass\s*(6|7|8|9|10|11|12)\b/i); if (cm) remarks.classes.push(cm[1]); }
    pfExamBoxes.forEach(function (b) { if (b.checked) remarks.exams.push(b.getAttribute('data-pf-exam')); });
    [['JEE', /\bjee\b/i], ['NEET', /\bneet\b/i], ['Boards', /\bboards?\b/i]].forEach(function (p) {
      if (p[1].test(txt) && remarks.exams.indexOf(p[0]) === -1) remarks.exams.push(p[0]);
    });
    pfSubjectBoxes.forEach(function (b) { if (b.checked) remarks.subjects.push(b.getAttribute('data-pf-subject')); });
    [['Maths', /\bmaths?\b|\bmathematics\b/i], ['Science', /\bscience\b/i], ['English', /\benglish\b/i], ['Social Science', /\bsocial\s*science\b/i],
     ['Hindi', /\bhindi\b/i], ['Physics', /\bphysics\b/i], ['Chemistry', /\bchemistry\b/i], ['Biology', /\bbiology\b/i]].forEach(function (p) {
      if (p[1].test(txt) && remarks.subjects.indexOf(p[0]) === -1) remarks.subjects.push(p[0]);
    });

    // remarks stamps in the right margin
    var box = $('pf-remarks');
    if (box) {
      var html = '';
      remarks.classes.forEach(function (c) { html += '<span class="pf-stamp">Class ' + esc(c) + '</span>'; });
      remarks.exams.forEach(function (e) { html += '<span class="pf-stamp pf-stamp-red">' + esc(e) + '</span>'; });
      remarks.subjects.forEach(function (s, i) { if (i) html += '<span class="pf-plus">+</span>'; html += '<span class="pf-stamp">' + esc(s) + '</span>'; });
      box.innerHTML = html || '<span class="pf-remarks-empty">nothing written yet</span>';
    }

    // green tick stamp on completed sections
    var hasClass = remarks.classes.length > 0 || remarks.exams.length > 0;
    var hasPlace = !!state.place;
    var hasBudget = isNum(state.budget) && state.budget > 0;
    var hasSubj = remarks.subjects.length > 0;
    var hasWhy = txt.length > 0 || hasClass || hasSubj;
    [['pf-field-class', hasClass], ['pf-field-city', hasPlace], ['pf-field-budget', hasBudget], ['pf-field-subjects', hasSubj], ['pf-field-why', hasWhy]].forEach(function (p) {
      var el = $(p[0]); if (el) el.classList.toggle('is-done', !!p[1]);
    });
    var cityField = $('pf-field-city');
    if (cityField && state.place) cityField.classList.remove('is-missing');

    // red pen ellipse on the selected city option (also for live/cached places named Mumbai / Delhi / Bengaluru)
    document.querySelectorAll('[data-demo-place]').forEach(function (b) {
      var pid = b.getAttribute('data-demo-place');
      var on = !!(state.place && (state.place.demoId === pid || String(state.place.name || '').toLowerCase() === pid));
      b.classList.toggle('is-active', on);
    });

    // pencil note under the city line (from the existing status text; never red)
    var stEl = $('dash-status');
    var st = stEl ? stEl.textContent.trim() : '';
    var placeName = state.place ? state.place.name : '';
    var note = '', canRefresh = false, m;
    if ((m = st.match(/from this browser.s cache \(saved ([^)]+)\)/i))) {
      note = placeName + ' centres loaded · Updated ' + m[1].replace(/^\s*·\s*/, '').replace(/\s+\d{4}\s*$/, '').trim();
      canRefresh = true;
    } else if (/saved snapshot/i.test(st)) {
      var dd = '';
      if (state.place && state.place.demoId && window.FEETFIT_DEMO && FEETFIT_DEMO.cities && FEETFIT_DEMO.cities[state.place.demoId]) {
        dd = fmtDateOf(FEETFIT_DEMO.cities[state.place.demoId].fetchedAt).replace(/^·\s*/, '');
      }
      note = placeName + ' centres loaded · offline snapshot' + (dd ? ' · Updated ' + dd : '');
      canRefresh = true;
    } else if (/^Live: asking/i.test(st)) note = 'Asking OpenStreetMap for ' + placeName + '…';
    else if ((m = st.match(/^(\d+) live mapped centres found/i))) { note = m[1] + ' live centres loaded · ' + placeName; canRefresh = true; }
    else if (/Map service busy/i.test(st)) note = 'Map busy — trying a backup source…';
    else if (/unreachable right now/i.test(st)) note = 'Live services busy — showing the saved snapshot for ' + placeName;
    else if (/No coaching centres/i.test(st)) note = 'No centres mapped near ' + placeName + ' yet';
    else if (st) note = st.replace(/\s+/g, ' ');
    var cn = $('cache-note'), rf = $('pf-refresh'), cl = root.querySelector('.pf-cache-line');
    if (cn) cn.textContent = note;
    if (rf) { rf.hidden = !(canRefresh && note); rf.setAttribute('aria-label', 'Refresh centres for ' + (placeName || 'this place')); }
    if (cl) cl.hidden = !note;

    // pencil fit count (only when fees were typed; otherwise hidden)
    var fitEl = $('fit-count');
    if (fitEl) {
      var priced = (state.centres || []).filter(function (c) { return isNum(fees[c.id]); });
      var fit = priced.filter(function (c) { return fees[c.id] <= state.budget; }).length;
      if (priced.length > 0) {
        fitEl.textContent = fit + (fit === 1 ? ' centre fits' : ' centres fit') + ' this budget';
        fitEl.hidden = false;
      } else { fitEl.hidden = true; }
    }

    // pencil note above the Find Centres stamp
    var sn = $('pf-stamp-note');
    if (sn) {
      var budgetLabel = fmtINR(Math.max(0, Math.round(state.budget || 0)));
      sn.textContent = state.place ? 'Find centres in ' + state.place.name + ' under ' + budgetLabel : 'Find centres under ' + budgetLabel;
    }
    var sl = $('budget-slider');
    if (sl) sl.setAttribute('aria-valuetext', fmtINR(state.budget || 0) + ' a month');
  }
  function initFormUI() {
    var dateEl = $('pf-date');
    if (dateEl) dateEl.textContent = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();

    // ruler tick marks: every ₹1,000 from 0 to 30,000, taller every ₹5,000
    var ticksBox = $('pf-ruler-ticks');
    if (ticksBox) {
      var html = '';
      for (var a = 0; a <= 30000; a += 1000) {
        html += '<span class="pf-tickline' + (a % 5000 === 0 ? ' is-major' : '') + '" style="left:' + (a / 30000 * 100).toFixed(3) + '%"></span>';
      }
      ticksBox.innerHTML = html;
    }

    pfClassBoxes = Array.prototype.slice.call(document.querySelectorAll('[data-pf-class]'));
    pfExamBoxes = Array.prototype.slice.call(document.querySelectorAll('[data-pf-exam]'));
    pfSubjectBoxes = Array.prototype.slice.call(document.querySelectorAll('[data-pf-subject]'));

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
        saveJSON(LS_PF_TICKS, pfTicks);
        refreshFormUI();
      });
    });
    pfExamBoxes.forEach(function (box) {
      box.checked = pfTicks.exams.indexOf(box.getAttribute('data-pf-exam')) > -1;
      box.addEventListener('change', function () {
        pfTicks.exams = pfExamBoxes.filter(function (o) { return o.checked; }).map(function (o) { return o.getAttribute('data-pf-exam'); });
        saveJSON(LS_PF_TICKS, pfTicks);
        refreshFormUI();
      });
    });
    pfSubjectBoxes.forEach(function (box) {
      box.checked = pfTicks.subjects.indexOf(box.getAttribute('data-pf-subject')) > -1;
      box.addEventListener('change', function () {
        pfTicks.subjects = pfSubjectBoxes.filter(function (o) { return o.checked; }).map(function (o) { return o.getAttribute('data-pf-subject'); });
        saveJSON(LS_PF_TICKS, pfTicks);
        refreshFormUI();
      });
    });

    // typed budget: live sync with the ruler + pencil notes while typing (Indian commas are set on blur by syncBudgetDisplay)
    var budgetEl = $('budget-input'), sliderEl = $('budget-slider');
    if (budgetEl) budgetEl.addEventListener('input', function () {
      var raw = parseFloat(String(this.value).replace(/,/g, ''));
      if (!isNum(raw) || raw < 0) raw = 0;
      var monthly = state.period === 'yearly' ? Math.round(raw / 12) : Math.round(raw);
      state.budget = monthly;
      saveJSON(LS_BUDGET, state.budget);
      if (sliderEl) sliderEl.value = Math.min(monthly, 30000);
      var eq = $('budget-equivalent');
      if (eq) eq.textContent = state.period === 'yearly' ? '= ' + fmtINR(monthly) + ' a month' : '= ' + fmtINR(monthly * 12) + ' a year';
      refreshFormUI();
    });
    if (budgetEl) budgetEl.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); this.blur(); } });

    var whyEl = $('why-input');
    if (whyEl) whyEl.addEventListener('input', function () { refreshFormUI(); });

    // Refresh: re-runs the existing place loading for the current place
    var refreshBtn = $('pf-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', function () {
      if (!state.place) return;
      if (state.place.demoId && window.FEETFIT_DEMO && FEETFIT_DEMO.cities && FEETFIT_DEMO.cities[state.place.demoId]) { loadDemoPlace(state.place.demoId); return; }
      var key = cacheKeyFor(state.place);
      delete cache[key];
      saveJSON(LS_CACHE, cache);
      loadLivePlace(state.place);
    });

    var statusEl = $('dash-status');
    if (statusEl && window.MutationObserver) new MutationObserver(function () { refreshFormUI(); }).observe(statusEl, { childList: true, characterData: true, subtree: true });

    refreshFormUI();
  }

  /* ---------- init ---------- */
  initFormUI();
  $('why-input').value = loadJSON(LS_WHY, '');
  $('ai-preset').value = aiSettings.preset || 'pollinations';
  $('ai-endpoint').value = aiSettings.endpoint || '';
  $('ai-model').value = aiSettings.model || '';
  $('ai-key').value = aiSettings.key || '';
  saveAiSettings();
  syncBudgetDisplay();
  // read-only bridge for the Scam Finder page (budget, "why" line, local map centres)
  window.FeeFitContext = {
    getBudget: function () { return state.budget; },
    getWhy: function () { return whyValue(); },
    getArea: function () {
      return {
        place: state.place ? state.place.name : '',
        radiusKm: state.radiusKm,
        centres: (state.centres || []).map(function (c) {
          return { name: c.name, distanceKm: c.distanceKm, hasContact: !!(c.phone || c.website) };
        })
      };
    }
  };
  updateShortlistPill();
  route();
  // Live-first: fetch Mumbai live on load; the bundled snapshot is only the
  // last-resort fallback if both live OpenStreetMap services are unreachable.
  if (window.FEETFIT_DEMO && window.FEETFIT_DEMO.cities && window.FEETFIT_DEMO.cities.mumbai) {
    loadLivePlace({ name: 'Mumbai', lat: window.FEETFIT_DEMO.cities.mumbai.lat, lon: window.FEETFIT_DEMO.cities.mumbai.lon }, 'mumbai');
  } else {
    setStatus('Demo snapshot unavailable — search a place above for live centres, or check your connection.');
  }

  var schoolBtn = $('mode-school-btn');
  if (schoolBtn) schoolBtn.addEventListener('click', function () {
    if (location.hash === '#dashboard' || location.hash === '' || location.hash === '#') window.scrollTo({ top: 0, behavior: 'smooth' });
    else location.hash = 'dashboard';
  });
  var scamModeBtn = $('mode-scam-btn');
  if (scamModeBtn) scamModeBtn.addEventListener('click', function () {
    if (location.hash === '#scam') showView('scam');
    else location.hash = 'scam';
  });
})();
