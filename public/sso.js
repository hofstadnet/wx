// Felles innlogging på tvers av sidene på domenet (Flylogg, Været og statussiden).
//
// Alle sidene har samme Access-team og samme Google-innlogging, så Access gir en ny side en økt uten å spørre Google
// igjen. Det som mangler, er at siden vet at den bør prøve. Når en side ser at man er innlogget, setter den et hint:
// informasjonskapselen hn_innlogget=1 på hele domenet, uten noe om personen. Finner en annen side hintet og ingen
// økt, går den én gang til /api/login, og Access sender rett tilbake med en økt.
//
// Hintet er aldri grunnlag for tilgang: serveren ser bort fra det og sjekker alltid tokenet fra Access. Uten hint,
// uten nett eller etter ett forsøk vises den vanlige forsiden. Ett forsøk per fane (sessionStorage), så det blir
// aldri en løkke. «Logg ut» fjerner hintet før Access logger ut.
//
// Samme fil i flights (public/js/sso.js), wx (public/sso.js) og status (worker/public/sso.js). Endres i alle tre.
(function (root) {
  'use strict';
  var NAME = 'hn_innlogget';
  var TRIED = 'hn_innlogging_forsokt';
  var DENIED = 'hn_ingen_tilgang';
  // Omtrent like lenge som økten i Access (24 t). Hintet fornyes hver gang en side ser at man er innlogget.
  var DAY = 86400;

  function create(env) {
    var doc = env.document, loc = env.location, nav = env.navigator;
    var session = env.sessionStorage, local = env.localStorage;
    var get = function (s, k) { try { return s.getItem(k); } catch (e) { return null; } };
    var set = function (s, k, v) { try { if (v == null) s.removeItem(k); else s.setItem(k, v); return true; } catch (e) { return false; } };
    // Hele domenet: flights.example.invalid gir example.invalid. Lokalt (localhost) bare verten selv.
    function domain() {
      var parts = String(loc.hostname || '').split('.');
      return parts.length >= 3 ? parts.slice(1).join('.') : '';
    }
    function write(value, maxAge) {
      var c = NAME + '=' + value + '; Path=/; Max-Age=' + maxAge + '; SameSite=Lax';
      if (loc.protocol === 'https:') c += '; Secure';
      var d = domain();
      if (d) c += '; Domain=' + d;
      doc.cookie = c;
    }
    var api = {
      has: function () { return String(doc.cookie || '').split(/;\s*/).indexOf(NAME + '=1') !== -1; },
      // Siden fikk svar fra API-et som innlogget: sett hintet for de andre sidene
      signedIn: function () { write('1', DAY); set(session, TRIED, null); set(local, DENIED, null); },
      // Innlogget, men uten tilgang her: ikke prøv automatisk på denne siden igjen. Hintet blir stående for de andre.
      denied: function () { set(session, TRIED, null); set(local, DENIED, '1'); },
      clear: function () { write('', 0); },
      // Ikke innlogget her (401 eller videresending fra Access). Gir true når siden går videre til innloggingen;
      // da skal ikke forsiden vises. before() kjøres rett før, for eksempel for å huske hvor man var.
      tryAuto: function (before) {
        if (!api.has() || nav.onLine === false || get(local, DENIED)) return false;
        if (get(session, TRIED)) {
          // Forsøket ga ingen økt (avbrutt hos Google, eller økten i Access er borte): hintet er ikke riktig lenger
          set(session, TRIED, null);
          api.clear();
          return false;
        }
        if (!set(session, TRIED, '1')) return false;
        if (before) before();
        loc.assign('/api/login');
        return true;
      },
    };
    return api;
  }

  root.HnSso = create(root);
  root.HnSso.create = create;
  // Alle lenker til utloggingen i Access fjerner hintet først
  if (root.document && root.document.addEventListener) {
    root.document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest && e.target.closest('a[href="/cdn-cgi/access/logout"]');
      if (a) root.HnSso.clear();
    }, true);
  }
})(typeof window !== 'undefined' ? window : globalThis);
