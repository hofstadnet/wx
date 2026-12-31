# Under en sti

Været kan også stå under en sti på en annen adresse, for eksempel `/vaeret/` på en samlet side, i tillegg til på
wx.hofstad.net. Det er tatt i bruk på app.hofstad.net. Den samlede siden sender da `/vaeret/…` videre hit uten stien,
så Workeren ser de samme adressene som før. For at siden skal virke begge steder:

- **Relative adresser i `public/`.** Egne filer, sider og API-et skrives uten skråstrek først: `style.css`,
  `termikk.html`, `api/v1/stations`. Alle HTML-sidene ligger øverst, så det gir samme adresse som før på egen adresse.
  `tests/unit/basepath.test.mjs` stopper adresser fra roten.
- **Unntak:** `/cdn-cgi/access/…` hører til innloggingen på verten og står fra roten.
- **Videresendinger fra Workeren** har relativ `Location` (`../` fra `/api/login`).
- **Service workeren** registreres som `sw.js`, så omfanget blir mappen siden står i. Den regner adressene ut fra
  omfanget, håndterer bare egen sti og rydder bare egne mellomlagre (`wx-shell-…`), fordi flere sider deler opphav
  på en samlet side.
- **Lagring i nettleseren:** alle nøkler begynner med `wx.`, så de ikke kolliderer med de andre sidene. Det som er
  lagret på wx.hofstad.net, følger ikke med til en annen adresse. Unntaket er favorittene (`wx.favorites`) og området
  i Flyvær (`wx.flyvaerArea`), som følger personen gjennom Konto (`public/sync.js`, `api/konto/prefs`). Det som er om personen, står i `hn.lokalt.vaeret`, så den felles utloggingen sletter det.
- **Videresendinger fra filene:** Cloudflare sender `flyvaer.html` videre til `/flyvaer` med en adresse fra roten. Det
  kan ikke siden styre, så den samlede siden legger stien foran slike `Location` når den sender svaret tilbake.
- **Innlogging på den samlede siden:** app.hofstad.net ([hofstadnet/app](https://github.com/hofstadnet/app)) har en
  egen Access-app foran `/vaeret/api`. Publiseringen (`ci.yml`) finner den (navnet `app` og en adresse som slutter på
  `/vaeret/api`) og legger aud-en til i `ACCESS_AUD`. Finnes den ikke, er alt som før.
- **Meny, kort og søk til den samlede siden:** `api/produkt/v1/meny`, `kort`, `sok` og `eksport` (`src/produkt.js`, kontrakten i
  hofstadnet/app `docs/produkt.md` og tabellen i [kontrakt.md](kontrakt.md)). Skallet viser dem i menyen, i «I dag» og
  i søket. `kort` henter favorittene og området på Flyvær fra Konto, aldri fra nettleseren.
- **Overgangen fra wx.hofstad.net:** med `APP_REDIRECT` i `wrangler.jsonc` sender Workeren sidene på egen adresse
  videre til `app.hofstad.net/vaeret/` + samme sti (`src/redirect.js`). API-et, token-API, MCP, mottak, helsesjekken,
  filene og sidene som bare brukes her (Stasjoner og kilder, Tokener, Drift, og Admin og Tokener i Konto) blir.
  Forespørsler fra den samlede siden
  har overskriften `X-HN-App` og sendes aldri videre. `/sw.js` på egen adresse gir en service worker som rydder og
  avregistrerer seg. Ta bort `APP_REDIRECT` og publiser for å gå tilbake.
- **Endringer fra den samlede siden:** `sameSiteWrite` i `src/access.js` godtar også opphavene i `APP_ORIGINS`.
  Publiseringen (`ci.yml`) setter den til `app.` på samme domene som `WX_HOSTNAME`, så lagring virker under `/vaeret/`
  (beslutning 0002 i hofstadnet/app). Token-API, MCP, mottak og administrasjon stoppes av den samlede siden. Under en
  sti viser derfor Stasjoner og kilder, Drift og Tokener bare en lenke til Værets egen adresse (`ownSiteOnly` i
  `public/lib.js`), og menyen har ikke de punktene der (`public/shell.js`).
- **Lenker til ruter på forsiden** skrives `./#/stasjon/…`, ikke `/#/…`, så de blir under stien. Adresser fra API-et
  (kamerabildene) hentes fra mappen modulen ligger i (`apiPath` i `public/camera.js`), så de også virker når `public/overlay.js` er lastet fra «I dag». `tests/unit/basepath.test.mjs` stopper `/#`
  og `/?`, og nettlesertesten «under en sti (/vaeret/)» åpner siden under en sti og stopper alle kall fra roten.
- **Felles toppfelt og meny (fellespakken v1 fra Konto):** alle sidene laster `konto/shell/v1/tokens.css`,
  `shell.css` og `public/shell.js`, som henter `api/produkt/v1/meny` og kaller `mountShell` (README i
  hofstadnet/account). Uten innlogging, eller når Konto ikke svarer og `src/konto.js` gir tomme filer, står Værets eget
  toppfelt og fargene i `style.css` (`:where(:root)`) igjen. Den åpne forsiden og undersidene uten innlogging får samme
  toppfelt med tom meny (fellespakken viser da sin egen «Logg inn»-knapp). Liste og Kart står i menyen (Stasjoner, Kart) og gjentas ikke på siden; «Liste og kart» (Begge) og
  oppdater-knappen står over innholdet på PC.
