'use strict';
(function () {
  function $(id) { return document.getElementById(id); }
  function fmtINR(v) { return '₹' + Math.round(v).toLocaleString('en-IN'); }

  /* ticket widget: a suggested split of the student's own monthly money */
  var money = $('ticket-money'), slider = $('ticket-slider');
  function renderTicket() {
    var v = parseFloat(money.value);
    if (!isFinite(v) || v < 0) v = 0;
    $('ticket-coaching').textContent = fmtINR(v * 0.55);
    $('ticket-travel').textContent = fmtINR(v * 0.12);
    $('ticket-books').textContent = fmtINR(v * 0.13);
    $('ticket-buffer').textContent = fmtINR(v * 0.2);
    if (document.activeElement !== slider) slider.value = Math.min(Math.max(v, 500), 30000);
  }
  if (money && slider) {
    money.addEventListener('input', renderTicket);
    slider.addEventListener('input', function () { money.value = slider.value; renderTicket(); });
    renderTicket();
  }

  var header = document.querySelector('.site-header');
  window.addEventListener('scroll', function () {
    header.classList.toggle('scrolled', window.scrollY > 8);
  }, { passive: true });

  if (window.IntersectionObserver && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add('inview'); io.unobserve(en.target); }
      });
    }, { threshold: 0.08 });
    document.querySelectorAll('.section, .closing, .steps article, .honest-card, .ticket').forEach(function (el) {
      el.classList.add('reveal'); io.observe(el);
    });
  }
})();
