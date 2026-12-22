/* Language button, the simulation clip, and the docking circle that shrinks when it is first seen. */
(function () {
  'use strict';
  var page = document.getElementById('page');
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var TITLE = { tr: 'İlter Gökberk Özel | Makine görüşü ve robotik', en: 'İlter Gökberk Özel | Machine vision and robotics' };
  // descriptions for screen readers: English in the markup, Turkish in data-tr
  var said = Array.prototype.map.call(document.querySelectorAll('[data-tr]'), function (e) {
    var a = e.hasAttribute('alt') ? 'alt' : 'aria-label';
    return { e: e, a: a, en: e.getAttribute(a), tr: e.getAttribute('data-tr') };
  });
  function setLang(l) {
    said.forEach(function (s) { s.e.setAttribute(s.a, s[l]); });
    page.setAttribute('data-lang', l);
    document.documentElement.lang = l;
    document.title = TITLE[l];
  }
  setLang(page.getAttribute('data-lang'));
  document.getElementById('lang').addEventListener('click', function () {
    var l = page.getAttribute('data-lang') === 'tr' ? 'en' : 'tr';
    setLang(l);
    try { localStorage.setItem('igo.lang', l); } catch (e) {}
  });

  /* the clip plays while it is on screen, until somebody pauses it */
  var v = document.getElementById('sim'), pp = document.getElementById('sim-pp');
  var wanted = !reduce, seen = false;
  function label() {
    pp.querySelector('.tr').textContent = v.paused ? 'Oynat' : 'Durdur';
    pp.querySelector('.en').textContent = v.paused ? 'Play' : 'Pause';
  }
  function sync() {
    if (wanted && seen && !document.hidden) { var p = v.play(); if (p && p.catch) p.catch(label); } else v.pause();
  }
  pp.addEventListener('click', function () { wanted = v.paused; seen = true; sync(); });
  v.addEventListener('play', label);
  v.addEventListener('pause', label);
  document.addEventListener('visibilitychange', sync);

  var dock = document.querySelector('.dock');
  if (!('IntersectionObserver' in window)) { dock.classList.add('seen'); return; }
  new IntersectionObserver(function (es) { seen = es[es.length - 1].isIntersecting; sync(); }, { threshold: 0.35 }).observe(v);
  var io = new IntersectionObserver(function (es) {
    if (es[es.length - 1].isIntersecting) { dock.classList.add('seen'); io.disconnect(); }
  }, { threshold: 0.6 });
  io.observe(dock);
})();
