# AGENTS.md

Instruksjoner for kodeagenter og andre som jobber i repoet. Beskrivelsen står i [README.md](README.md).

## Kommandoer

| Kommando | Når |
|---|---|
| `npm ci` | Etter kloning og etter endringer i `package-lock.json` |
| `npm run test:unit` | Etter endringer i `src/`, `schema/` eller `scripts/`. Sjekker også datakontrakten |
| `npm run check` | Før hver pull request: stopper ukjente adresser, og kildenavn når ordlista finnes (`SOURCE_TERMS` eller `.source-terms`) |
| `pwsh -File scripts/setup.ps1` | Én gang: miljøer, hemmeligheter og variabler i GitHub (infra/README.md) |
| `npm run test:e2e` | Nettlesertestene (`tests/e2e/`, Playwright mot `npm run dev`, oppdiktet API). Etter endringer i `public/` eller `src/`. Første gang: `npx playwright install chromium` |
| `PW_THROTTLE=4 npx playwright test -g <navn> --repeat-each 20` | Når en nettlesertest feiler av og til: bremser nettleseren til en firedel, så tester som venter på tid i stedet for på siden, feiler lokalt. Vent på en tilstand på siden (for kartet: `data-zoom` på `#map`), aldri på `waitForTimeout` |
| `npm run dev` | For å teste lokalt på http://localhost:4342/ (testbruker i `.dev.vars`: `DEV_USER`, `OWNER_EMAIL`) |

## Regler

- Følg de felles retningslinjene i https://github.com/hofstadnet/guidelines.
- **Ingen kilder uten åpent API i repoet**: private stasjoner og sider vi henter fra uten API. Navn, adresser,
  stasjons-id-er og vilkår for dem står bare i databasen (`sources`, `feeds`, `stations`, `auth_keys`, `app_kv`, og
  `fc_kv` i wx-fc) eller i hemmeligheter. Ikke i kode, filnavn, tester, testdata, logger, commits, PR-titler og -tekster,
  grennavn, issues eller beslutningsnotater. Skriv «kilden» eller «privat stasjon». Åpne API-er, produsenter og
  leverandører kan nevnes ([beslutning 0016](docs/decisions/0016-kildene-bare-i-databasen.md)), men koden er nøytral og
  henter oppsettet fra databasen: nye kilder legges inn i D1, ikke i koden. Krediteringen vises i tjenesten fra
  databasen. `npm run check` stopper ukjente adresser og, med ordlista i hemmeligheten `SOURCE_TERMS` (lokalt
  `.source-terms`), navnene på kildene som skal holdes ute.
- Private stasjoner hentes bare etter et ja fra eieren. Grenser fra eieren eller kilden går foran den lærte takten.
- Tester bruker oppdiktede stasjoner og adresser på `example.invalid`.
- Logger har aldri adresser, IP, nettleserinfo, spørrestrenger eller innhold fra forespørselen. Bare intern id og
  status.
- Alle endringer går via pull request med grønne sjekker. Ikke push til `main`. Bare squash.
- Endringer i Cloudflare gjøres i `infra/` eller `wrangler.jsonc`, aldri i dashbordet.
- Innstillingene i GitHub (regelsett, påkrevde sjekker, miljøer, variabler) endres i `github.json` i
  [hofstadnet/operations](https://github.com/hofstadnet/operations), ikke i nettleseren. `scripts/setup.ps1` lager
  miljøene første gang og legger inn hemmelighetene, som ikke står i `github.json`.
- Ingen hemmeligheter, tokens eller e-postadresser i repoet.
- Siden har streng Content-Security-Policy (`public/_headers`): ingen innebygd kode, ingen style-attributter, og
  ingen HTML fra tekst (Trusted Types). Bygg elementer med `textContent`.
- Nye tabeller og kolonner legges i `src/schema.js` (`addColumn`).
- Alt som går ut av API-et og RPC-en, følger [datakontrakten](docs/kontrakt.md). Nye felt legges i skjemaet i
  `schema/v1/` og i `src/contract.js` i samme pull request. Endringer som bryter kontrakten, får en ny versjon.
- Arbeidsflyter: actions låst til SHA med versjonen i en kommentar, minst mulig `permissions`, og tokenene bare i
  miljøene.
- Valg som binder tjenesten for lengre tid, får et beslutningsnotat i [docs/decisions/](docs/decisions/README.md).
- Personvernet for Været står i avsnittet Været på den felles personvernsiden på hovedsiden (`/personvern/#vaeret`,
  `src/i18n/nb.ts` og `src/i18n/en.ts` i hofstadnet-web). Endres det som lagres om brukerne eller i nettleseren, eller
  tjenestene siden bruker, lages en pull request der samtidig. Private kilder nevnes ikke der heller.
- Oppdater dokumentasjonen i samme pull request som endringen.
- Feil som oppdages i drift eller i en vurdering av siden, får en nettlesertest i `tests/e2e/` med oppdiktede data, så
  de ikke kommer tilbake.
