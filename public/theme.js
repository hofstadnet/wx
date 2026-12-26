// Mørk eller lys visning, som på hofstad.net: mørk er standard. Lastes i <head> uten defer, og <html> har
// data-theme="dark" fra start, så siden ikke blinker lyst.
//
// Valget deles med de andre sidene på domenet (Flylogg, Været, Status og hofstad.net) gjennom informasjonskapselen
// hn_visning på hele domenet, med light, dark eller auto (som systemet, bare et valg i Flylogg). Den settes bare når man
// trykker på bryteren, og går foran det som er lagret lokalt, fordi den er det siste valget på en av sidene. Den har
// bare valget og sendes ikke til noen andre. Samme regel i flights (public/js/theme.js), wx og status
// (public/theme.js, ellers lik) og hofstadnet-web (public/theme.js og src/scripts/theme.js). Endres i alle.
(function () {
  'use strict';
  var KEY = 'wx.theme';
  var COOKIE = 'hn_visning';
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function shared() {
    var m = /(?:^|;\s*)hn_visning=(light|dark|auto)(?:;|$)/.exec(document.cookie || '');
    return m ? m[1] : null;
  }
  // Hele domenet: wx.hofstad.net gir hofstad.net. Lokalt (localhost, IP-adresser) bare verten selv.
  function domain() {
    var h = location.hostname || '';
    if (h.indexOf('.') === -1 || /^[\d.]+$/.test(h) || h.indexOf(':') !== -1) return '';
    var parts = h.split('.');
    return parts.length >= 3 ? parts.slice(1).join('.') : h;
  }
  function share(t) {
    var c = COOKIE + '=' + t + '; Path=/; Max-Age=31536000; SameSite=Lax';
    if (location.protocol === 'https:') c += '; Secure';
    var d = domain();
    if (d) c += '; Domain=' + d;
    document.cookie = c;
  }
  function pref() {
    var s = shared();
    if (s === 'auto') return mq && mq.matches === false ? 'light' : 'dark';
    if (s) return s;
    try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; }
  }
  function apply(t) {
    var root = document.documentElement;
    var changed = root.dataset.theme !== t;
    root.dataset.theme = t;
    var m = document.querySelector('meta[name=theme-color]');
    if (m) m.content = t === 'dark' ? '#0B141B' : '#F2F5F7';
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
      b.setAttribute('aria-checked', String(t === 'dark'));
      b.setAttribute('aria-label', t === 'dark' ? 'Bytt til lys visning' : 'Bytt til mørk visning');
    });
    if (changed) window.dispatchEvent(new CustomEvent('themechange', { detail: t }));
  }
  apply(pref());
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-theme-toggle]');
    if (!b) return;
    var t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(KEY, t); } catch (err) { /* gjelder til siden lukkes */ }
    share(t);
    apply(t);
  });
  document.addEventListener('DOMContentLoaded', function () { apply(pref()); });
  // Tilbake til en fane som var åpen: ta med et valg som er gjort på en annen side i mellomtiden
  window.addEventListener('pageshow', function () { apply(pref()); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) apply(pref()); });
})();
