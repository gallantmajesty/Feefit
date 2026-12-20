'use strict';
(function () {
  var SPLIT = [
    { name: 'Coaching cap', pct: 55, color: '#b4493b' },
    { name: 'Travel', pct: 12, color: '#558086' },
    { name: 'Books & tests', pct: 13, color: '#c4964f' },
    { name: 'Buffer you keep', pct: 20, color: '#433d36' }
  ];

  var SAMPLES = {
    pushy: {
      text: 'Admission open! 100% guaranteed rank if you join this batch. Pay ₹15,000 cash today for 20% off — limited seats only, no refund after joining.',
      calm: false,
      flags: [
        '"100% guaranteed rank" — outcome guarantee claim',
        '"cash today" — urgent cash-payment pressure',
        '"limited seats only" — artificial deadline pressure',
        '"no refund after joining" — rigid exit clause'
      ]
    },
    calm: {
      text: 'Batch for Class 11 Maths starts Monday, 5:30 PM. Printed fee sheet: ₹3,200/month (GST included). 2 free demo classes available; pro-rata refund in first 15 days.',
      calm: true,
      flags: [
        'Printed monthly fee breakdown mentioned',
        'Demo classes offered before payment',
        'Clear refund window stated'
      ]
    }
  };

  var DEMO_KM = [1.1, 2.4, 3.8];
  var demoFees = ['2800', '', '4200'];
  var amount = 6000;

  function $(id) { return document.getElementById(id); }
  function inr(n) { return '₹' + Math.round(n).toLocaleString('en-IN'); }

  /* ---------- Page 2: Budget Ticket ---------- */
  function renderTicket() {
    var vals = SPLIT.map(function (s) { return Math.round(amount * s.pct / 100); });
    vals[3] = Math.max(0, amount - vals[0] - vals[1] - vals[2]);
    var cap = vals[0];

    var inp = $('lp-money');
    if (inp && document.activeElement !== inp) inp.value = amount ? amount.toLocaleString('en-IN') : '';
    var range = $('lp-range');
    if (range) range.value = Math.min(amount, 25000);

    var bd = $('lp-breakdown');
    if (bd) {
      bd.innerHTML = SPLIT.map(function (s, i) {
        return '<div class="lp-split-row">' +
          '<i class="lp-split-dot" style="background:' + s.color + '"></i>' +
          '<span>' + s.name + '</span>' +
          '<small>' + s.pct + '%</small>' +
          '<strong>' + inr(vals[i]) + '</strong>' +
        '</div>';
      }).join('');
    }

    var bar = $('lp-split-bar');
    if (bar) {
      bar.innerHTML = SPLIT.map(function (s) {
        return '<i style="width:' + s.pct + '%;background:' + s.color + '"></i>';
      }).join('');
    }

    if ($('lp-stub-id')) $('lp-stub-id').textContent = 'FF-' + String(amount).padStart(6, '0');
    if ($('lp-stub-cap')) $('lp-stub-cap').textContent = 'Cap ' + inr(cap);

    document.querySelectorAll('[data-lp-preset]').forEach(function (b) {
      b.classList.toggle('is-active', Number(b.getAttribute('data-lp-preset')) === amount);
    });

    // Sync Page 5 Studio Preview!
    renderStudioDemo(cap, vals[1]);
  }

  /* ---------- Page 4: Interactive Scam-Sign Highlight Demo ---------- */
  function highlightPushy(text) {
    return text.replace(
      /(100% guaranteed rank|cash today|limited seats only|no refund after joining)/gi,
      '<mark>$1</mark>'
    );
  }

  function renderScamDemo(key) {
    var s = SAMPLES[key] || SAMPLES.pushy;
    var quote = $('lp-scam-quote');
    var stamp = $('lp-scam-stamp');
    var list = $('lp-flag-list');
    if (quote) quote.innerHTML = s.calm ? s.text : highlightPushy(s.text);
    if (stamp) {
      stamp.textContent = s.calm ? 'Low warning signs' : '4 warning signs found';
      stamp.classList.toggle('is-calm', s.calm);
    }
    if (list) list.innerHTML = s.flags.map(function (f) { return '<li>' + f + '</li>'; }).join('');
    document.querySelectorAll('[data-lp-sample]').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-lp-sample') === key);
    });
  }

  /* ---------- Page 5: Studio Fee & Travel Comparator ---------- */
  function updateVerdictBadge(badge, rawFee, cap) {
    var vText = 'Ask centre', vCls = 'lp-verdict';
    if (rawFee !== '') {
      var fv = Number(rawFee);
      if (fv > cap) { vText = inr(fv - cap) + ' over'; vCls = 'lp-verdict is-over'; }
      else { vText = 'Within budget'; vCls = 'lp-verdict is-ok'; }
    }
    badge.className = vCls;
    badge.textContent = vText;
  }

  function renderStudioDemo(cap) {
    if ($('lp-demo-cap')) $('lp-demo-cap').textContent = inr(cap);
    if ($('lp-demo-left')) $('lp-demo-left').textContent = inr(Math.max(0, amount - cap)) + ' left for travel, books & buffer';

    var rowsBox = $('lp-demo-rows');
    if (rowsBox) {
      var existing = rowsBox.querySelectorAll('.lp-fee-row');
      if (existing.length === demoFees.length) {
        existing.forEach(function (row, i) {
          var badge = row.querySelector('.lp-verdict');
          if (badge) updateVerdictBadge(badge, demoFees[i], cap);
        });
      } else {
        rowsBox.innerHTML = '';
        demoFees.forEach(function (f, i) {
          var row = document.createElement('div');
          row.className = 'lp-fee-row';

          var km = document.createElement('span');
          km.textContent = DEMO_KM[i] + ' km';

          var label = document.createElement('label');
          label.className = 'lp-fee-input';
          label.appendChild(document.createTextNode('₹ '));
          var inp = document.createElement('input');
          inp.type = 'text';
          inp.inputMode = 'numeric';
          inp.maxLength = 6;
          inp.placeholder = 'Add fee';
          inp.value = f;
          inp.setAttribute('aria-label', 'Example fee ' + (i + 1));
          label.appendChild(inp);

          var badge = document.createElement('b');
          updateVerdictBadge(badge, f, cap);

          inp.addEventListener('input', function (e) {
            var clean = e.target.value.replace(/\D/g, '').slice(0, 6);
            if (e.target.value !== clean) e.target.value = clean;
            demoFees[i] = clean;
            var currentCap = Math.round(amount * 0.55);
            updateVerdictBadge(badge, clean, currentCap);
          });

          row.appendChild(km);
          row.appendChild(label);
          row.appendChild(badge);
          rowsBox.appendChild(row);
        });
      }
    }

    // Travel alternatives for 2.4 km one-way (20 class days)
    if ($('lp-t-bus')) $('lp-t-bus').textContent = '~' + inr(20 * 2 * 10);
    if ($('lp-t-share')) $('lp-t-share').textContent = '~' + inr(20 * 2 * 14);
    if ($('lp-t-auto')) $('lp-t-auto').textContent = '~' + inr(20 * 4.8 * 12);
  }

  /* ---------- Wire events ---------- */
  document.addEventListener('DOMContentLoaded', function () {
    var inp = $('lp-money');
    if (inp) {
      inp.addEventListener('input', function () {
        amount = Number(this.value.replace(/\D/g, '').slice(0, 6)) || 0;
        renderTicket();
      });
      inp.addEventListener('blur', function () {
        this.value = amount ? amount.toLocaleString('en-IN') : '';
      });
    }
    var range = $('lp-range');
    if (range) {
      range.addEventListener('input', function () {
        amount = Number(this.value) || 0;
        renderTicket();
      });
    }
    document.querySelectorAll('[data-lp-preset]').forEach(function (b) {
      b.addEventListener('click', function () {
        amount = Number(b.getAttribute('data-lp-preset')) || 6000;
        renderTicket();
      });
    });
    document.querySelectorAll('[data-lp-sample]').forEach(function (b) {
      b.addEventListener('click', function () {
        renderScamDemo(b.getAttribute('data-lp-sample'));
      });
    });

    // Save budget straight into studio localStorage when user clicks CTA!
    document.querySelectorAll('[data-lp-carry-budget]').forEach(function (a) {
      a.addEventListener('click', function () {
        try {
          var cap = Math.round(amount * 0.55);
          if (cap > 0) localStorage.setItem('feefit_budget_v1', JSON.stringify(cap));
        } catch (e) { /* ignore */ }
      });
    });

    renderTicket();
    renderScamDemo('pushy');
  });
})();
