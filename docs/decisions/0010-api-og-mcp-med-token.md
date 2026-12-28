# 0010: API og MCP med personlige tokener

- **Status:** Vedtatt (desember 2026). Utvidet 27.12.2026: tokener fra den felles kontoen (`hn_…`) gjelder med nivået, så VIP ser VIP-stasjonene. Stasjoner bare for eieren er fortsatt aldri med. Endret 28.12.2026: Været lager ikke egne tokener (`wxt_…`) lenger. Alle tokener lages i Konto › Tokener, og Konto avgjør dem. Punktene 2, 4 og 7 under gjelder ikke lenger for de egne tokenene, som er tatt bort sammen med tabellen `api_tokens` (den var tom i drift).

## Bakgrunn
Eieren vil kunne bruke værdataene fra egne programmer og KI-assistenter (MCP), uten at tjenesten kan misbrukes. API-et
under `/api/v1/` krever innlogging med Google i nettleseren, så det kan ikke brukes av et program. Flylogg har alt
tokener, REST og MCP (beslutning 0017 der), og samme mønster brukes her.

## Beslutning
1. **Bare med token.** REST under `/api/token/v1/` (samme kall og kontrakt som `/api/v1/`) og MCP på `/api/mcp`. Access
   slipper disse to stiene forbi (`infra/main.tf`), og Workeren godtar der bare `Authorization: Bearer hn_…` (fra 28.12.2026, før også `wxt_…`), aldri
   innloggingen fra Access. Da kan ikke andre nettsider bruke innloggingen i nettleseren, og CORS kan være åpen.
2. **Bare de med tilgang.** Tokener lages i Konto › Tokener (før 28.12.2026: på `/tokener.html`, `/api/me/tokens`). Konto
   sjekker tokenet og nivået på hvert kall (`ACCOUNT.checkToken`), så tokenet dør når brukeren mister tilgangen.
3. **Bare lesing, aldri private stasjoner.** Et token ser det samme som en vanlig bruker, også eierens eget token.
   Administrasjonen og skriving kan ikke nås med token.
4. **Lagret som hash, med utløp.** Gjaldt de egne tokenene, til 28.12.2026: bare SHA-256 av tokenet ble lagret (`api_tokens`). Konto lagrer nå tokenene, også bare som hash. Tokenet vises én gang. Levetid 7,
   30, 90 eller 365 dager, aldri uten utløp. Høyst 10 per bruker. Brukeren trekker tilbake sine egne, eieren alle.
5. **Grenser per token:** 60 kall i minuttet (bindingen `API_LIMIT`, sjekket før databasen) og 2000 i døgnet (UTC,
   telt og sjekket i samme skriving). Alle kall med token fra samme adresse har i tillegg 300 i minuttet (`IP_LIMIT`),
   så påfunne tokener stoppes før databasen uten at flere bak samme mobilnett stopper hverandre. Adressen brukes bare
   som hash og lagres aldri.
   Hvert kall i en MCP-batch teller, og en batch har høyst 20 kall. Over grensen: 429 med `Retry-After`. MCP-svarene er
   holdt små (målinger høyst to døgn, timeverdier høyst 31 døgn og fem stasjoner).
6. **Kreditering.** Hver stasjon har `credit` og `credit_url`, og MCP-svarene og siden sier at krediteringen skal vises
   ved tallene og at dataene ikke skal deles videre. Tokenene gir data bare til dem som alt ser dem på siden, så
   vilkårene til kildene (kreditering, med lenke der kilden krever det) gjelder som før.
7. **Rydding:** gjaldt de egne tokenene, til 28.12.2026. Utløpte tokener ble slettet 30 dager etter utløp, og
   tokenene til den som hadde mistet tilgangen, i den daglige jobben (`cleanTokens`, nå tatt bort). E-postadressen ble
   lagret som den var. Nå lagrer Været ingen e-postadresse for tokenene: bare dagskvoten per tokenets id hos Konto
   (`konto_token_calls`).
8. Loggene får aldri tokenet, e-postadressen, spørrestrengen eller innhold fra forespørselen.

## Konsekvenser
- Grensene står to steder: `PER_MINUTE` og `PER_MINUTE_IP` i `src/tokenapi.js` og `simple.limit` i `wrangler.jsonc`.
- Hvert kall gir én skriving i D1 (bruken i dag) og et kall til Konto for tokenet og nivået. Fartsgrensen setter et tak.
- Access-unntaket må på plass med infra (`apply` i `infra.yml`) før API-et kan nås utenfra. Til da sender Access kallene
  til innloggingen, og ingenting kommer ut.
- Bindingen teller per Cloudflare-sted og er omtrentlig, nok til å stoppe misbruk.
- Regelen per IP i sonen (eid av hofstadnet-web) dekker Flylogg sine stier, ikke disse. Den kan utvides der senere.

## Alternativer som ble vurdert
- **Token på `/api/v1/`:** krever at Access slipper forbi stien siden selv bruker, så siden måtte lese innloggingen fra
  informasjonskapselen. To måter inn på samme sti gir mer å holde styr på.
- **Service token fra Access:** krever oppsett i Cloudflare per klient og kan ikke lages fra siden.
- **Egen bryter for private stasjoner i eierens token:** gir data som bare er for eieren, til programmer som kan lekke
  dem. Kan vurderes senere med eget valg når tokenet lages.
