# Drift

## Styr henting

Gå til **Konto → Admin → Stasjoner og kilder** som eier. Øverst under **Henting** står ett kort per leverandør
(navnet fra `sources` i databasen) og ett for egne stasjoner og kameraer uten leverandør.

1. Velg først **Når du slår av**: til du slår på igjen, eller 1 time til 7 døgn. En tidsbestemt pause utløper av seg selv.
2. **Bryteren på kortet** slår av eller på alle hentingene og kameraene til leverandøren samlet. Brukes for store
   kilder som henter mange stasjoner i felles hentinger.
3. **Hver for seg** viser stasjonene, kameraene og de felles hentingene med egen bryter. Kort for egne stasjoner og lokale
   leverandører (`sources.local`) er åpne fra start. Et sted med flere stasjoner eller kameraer (samme `place`) får én
   bryter for alt på stedet i kortet, også det som søket eller **Vis flere** skjuler (antallet skjulte står ved stedet).
4. **Slå av alle treff** og **Slå på alle treff** gjelder alle treff på søket i kortet (alt i kortet uten søk): stasjoner,
   kameraer og felles hentinger, også de som ikke er vist ennå. Antallet står ved knappene. Søket øverst leter i alle
   kortene.
5. Før en endring av flere ting samtidig viser bekreftelsen hva som endres, for eksempel «Sett 2 stasjoner, 1 kamera og
   3 hentinger på pause i 6 timer?», og hvor mange som alt var av eller på og ikke endres.

En stasjon som er slått av (`stations.pause_until`), får ingen nye målinger: egne kilder hentes ikke, og målingene til den
i felles hentinger forkastes, mens de andre stasjonene i samme svar lagres som før. Kontrollen varsler ikke om den, og
historikken hentes ikke bakover. Bryteren på kortet endrer ikke stasjoner som er slått av hver for seg.
Hentinger som ikke er slått på i oppsettet (`feeds.enabled`, lov fra eieren av kilden), vises uten bryter og slås på
under **Oppsett**.

Pausen blokkerer også manuelle måletester (**Test** under Kilder, både når hentingen og når stasjonen er på pause),
etterfylling og direkte bildevisning fra kilden. En henting som ikke er slått på i oppsettet, kan testes før den slås på.
Forespørsler som er sendt kan fullføres. Lagrede bilder følger vanlig sletting. Separate katalogoppdateringer fortsetter.

Ved bildefeil øker ventetiden for nye forsøk. Visning og arkivering deler ventetiden.
Direktevisningen av et kamera med tidslinje gir siste lagrede bilde når det er yngre enn én takt (`refresh_s`, minst 5 min),
uten kall til kilden. Svarer ikke kilden, vises siste lagrede bilde merket som eldre (`X-Camera-Stale`). Kameraer uten
hurtiglager (`no_cache`) hentes høyst én gang hvert 30. sekund for alle som ser på (`cameras.live_at`), de andre får 503
med `Retry-After`. Andre kameraer går gjennom hurtiglageret i Cloudflare (halve takten, 1–10 min).
Tidslinja bruker ETag og Last-Modified når forrige arkivbilde fra siste døgn har dem.
Et 304-svar sparer bildeoverføringen. Ved fullt svar sammenlignes innholdet før lagring.
Filens endringstid kan avvike fra opptakstiden. Uten brukbar endringstid brukes hentetiden.

### Hent nå

Trykk **Hent nå** på hentingen eller kameraet. En felles henting krever bekreftelse.
Resultatet vises øverst. Knappen **Oppdater** leser bare status.

- En måling går gjennom den vanlige innsamleren, som lagrer nye data og planlegger neste forsøk.
  **Test** under Kilder lagrer ingen målinger.
- Et kamera med tidslinje arkiverer bare nye bilder. Uten tidslinje vises bildet i panelet uten arkivering.
  Kameraer som bare har en lenke, kan ikke hentes.
- Knappen viser ventetid ved nytt forsøk. Den er minst 60 sekunder fra forrige målehenting eller
  manuelle eller planlagte bildehenting. Lengre intervall i `min_s` eller `refresh_s` gjelder foran dette.
  Pause og ventetid ved feil gjelder også, inkludert `Retry-After`.
- Flere faner og den planlagte jobben deler én reservasjon i databasen. Ved avbrudd utløper
  reservasjonen for målinger etter to minutter. Knappen sender aldri en ny forespørsel automatisk.

## Sikkerhetskopi og gjenoppretting

Kopiene lages av `backupJob` (src/backup.js) én gang i uka, under `backup/<dato>/` i bøtta `wx-backup` (binding
`BACKUP`). Jobben skriver 10 biter à 5 000 rader hvert femte minutt, så en hel kopi tar omtrent et døgn. Nye tabeller
lagt til sist i listen tas med i kopien som pågår, uten at den startes på nytt. Kopiene er låst i 30 dager og slettes av R2 etter 36.
For de siste 30 dagene kan Time Travel i D1 også brukes.

Oppsettet (`sources`, `auth_keys`, `stations`, `feeds`, `areas`, `cameras`, `camera_takeoffs` og `app_kv` uten tilstanden til jobbene) tas
i tillegg hver natt fra kl. 02 UTC av `dailyJob`, under `daily/<dato>/` i samme bøtte og i samme format, med størrelse
og sha-256 for hver del i manifestet. Det som legges inn for hånd, mister da høyst ett døgn, også når ukekopien er
gammel. Dagskopiene er låst i 30 dager og slettes etter 35. Les en dagskopi tilbake med `daily: true` i kallene under.

Hva kopien har med, står i `PLAN` i `src/backup.js`, og testen stopper en ny tabell som ikke har et valg:

| Valg | Tabeller | Ved gjenoppretting |
|---|---|---|
| Kopieres | `stations`, `feeds`, `areas`, `obs`, `obs_hour`, `backfill`, `model_days`, `sources`, `auth_keys`, `cameras`, `camera_takeoffs`, `app_kv`, `places`, `vision_obs`, `vision_usage`, `daytext_usage` | Leses tilbake. Fra `app_kv` er tilstanden til jobbene ikke med (`backup`, `restore`, `schema`, `job:*`, `notify:*`, `backfill:*`, `camera_sources_at:*`) |
| Lages på nytt | `model_need` | Jobben for modellvær fyller køen igjen |
| Kopieres ikke | `konto_token_calls`, `metrics_*`, `daytext_cache`, `push_subs`, `fit_notices` | Dagskvoten for tokenene, driftstallene og hurtiglageret for dagsteksten begynner på nytt. Tokenene selv ligger i Konto. Varslene i nettleseren hører til nøkkelparet i `app_kv` `notify:vapid`, som ikke er med, så siden abonnerer på nytt |

Kopien har ingen hemmeligheter. `auth_keys` har bare navnet på hver hemmelighet og verten den sendes til, så nøklene til
kildene legges inn i Workeren på nytt (`wrangler secret put` med navnene fra `auth_keys`). Varselmodulen `wx-fc` har
egen database og lager varslene på nytt fra modellene. Luftrommet hentes på nytt av `hofstadnet-airspace`.

Gjenoppretting, som eier, innlogget på værsiden:

1. Åpne utviklerverktøyet i nettleseren på værsiden og se hvilke kopier som finnes:
   `await (await fetch('/api/admin/backups')).json()`
2. Les en kopi tilbake, i biter. Løkken stopper ved feil, ved et svar uten fremdrift og når `done` er `true`:
   ```js
   let r = { after: null };
   for (;;) {
     const res = await fetch('/api/admin/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' },
       body: JSON.stringify({ date: '2026-12-25', after: r.after }) });
     const next = await res.json();
     if (!res.ok || next.error) { console.error('stoppet', next.error, 'siste del:', r.after); break; }
     if (!next.done && next.after === r.after) { console.error('ingen fremdrift', r.after); break; }
     console.log(next.rows);
     r = next;
     if (r.done) { console.log(r.restored ? 'gjenopprettet' : 'lest inn, men IKKE gjenopprettet', r.total, r.conflict_examples); break; }
   }
   ```
   Hver del kontrolleres mot manifestet (sha-256 og antall rader) før den leses inn, og første kall kontrollerer at alle
   delene finnes. Mangler en del eller er den endret, stopper gjenopprettingen med en feil.

   Standard er en tom database: har en av tabellene i kopien (utenom `app_kv`) data fra før, stopper første kall. Skal
   kopien leses inn i en database med data, for eksempel etter at Time Travel har satt den tilbake til før feilen, send
   `merge: true` i hvert kall. Da beholdes rader som finnes, og hver rad som ikke ble satt inn, sammenlignes med raden i
   databasen.

   Svaret har tallene for kallet per tabell og summen for hele gjenopprettingen i `total`:

   | Felt | Betyr |
   |---|---|
   | `read` (`rows` per kall) | Rader lest fra kopien |
   | `inserted` | Satt inn |
   | `identical` | Fantes fra før med samme innhold |
   | `conflicts` | Fantes fra før med annet innhold. Raden i databasen er beholdt. Opptil 20 nøkler står i `conflict_examples` |
   | `rejected` | Ikke satt inn, og finnes ikke (avvist av databasen) |

   `done` betyr bare at alle delene er lest. `restored` er `true` først når alt er lest, kopien er kontrollert mot
   manifestet og ingen rad var i konflikt eller avvist.
3. Er databasen ødelagt eller slettet: lag en tom database med `infra/` (apply), publiser Workeren, og gjør steg 2.
   Tabellene lages av seg selv. Legg så inn hemmelighetene for kildene (navnene står i `auth_keys`), og sjekk at en
   stasjon får nye målinger, at krediteringen vises og at kartet og kameraene er der.

## Publisering og kontroll etterpå

`deploy` i `.github/workflows/ci.yml` publiserer varselmodulen (wx-fc) og så wx. Før publiseringen lagres versjonene som
kjører, og hva helsesjekken (`/health`) svarer. Etterpå kontrolleres det at:

- Access stopper `/api/` og at API-et og MCP med token stopper forespørsler uten token (røyktesten).
- Den nye versjonen av wx kjører (`wrangler deployments status`).
- Helsesjekken ikke er blitt verre: var den 200 før, skal den være 200 etter (prøver i to minutter). Var den 503 før,
  holder det at den svarer med et helsesvar, fordi feilen var der fra før og vises på statussiden.

Feiler noe av dette, settes wx tilbake til versjonen fra før, og varselmodulen også når den ble publisert i samme
kjøring. Jobben blir rød. Databasene endres ikke: skjemaet utvides bare (`addColumn`), så de forrige versjonene virker mot
det. Feiler publiseringen av varselmodulen, publiseres wx likevel (beslutning 0011). Da kjører wx mot den forrige
varselmodulen til neste publisering.

Etter `deploy` kjører samspillet i hofstadnet/operations (`crosscheck.mjs --smoke`). Det setter ikke noe tilbake.

## Stasjoner uten temperaturmåler

Kontrollen (`healthJob`) merker en stasjon `no_temp` når alle temperaturene siste døgn er 0,0 (minst 24 målinger).
Da lagres 0,0 som manglende fra og med det døgnet, og radene merkes `temp_masked = 1`. Eldre målinger røres ikke.
Kontrollen skriver, så den kjøres bare med POST på `/api/admin/health`. Var merkingen feil, settes verdiene tilbake med
`UPDATE obs SET temp_c = 0, temp_masked = 0 WHERE station = ? AND temp_masked = 1` (og det samme for `obs_hour`).

## Kvoter og pauser

- Feil fra en kilde gir dobbel ventetid for hver feil på rad (høyst 6 timer, eller `min_s` om den er lengre), og aldri
  kortere enn `Retry-After` (som godtas opptil 30 dager).
- Hver kilde reserveres i databasen rett før kallet, så to kjøringer som overlapper, ikke henter den samme. Nye hentinger
  startes ikke etter 40 sekunder i en kjøring.
- Henting bakover sjekker at kilden er slått på rett før hvert kall, også for perioder som alt står i køen.
- Kilder med nøkkel må bruke https, både når de lagres og rett før kallet.
- Formatene `fields-hour` og `html-table` har ikke eget tidsstempel. Uten `Last-Modified` lagres ingenting.
- Henting bakover (`backfill` og `backfill-archive`) teller ikke 429 og 5xx som forsøk, men tar pause så lenge kilden
  ber om, ellers en time (`app_kv` `backfill:series` og `backfill:archive`).
- Henting bakover i formatet `elements` tar timeverdier, et kvartal per kall. Gir et svar verdier, men verken temperatur eller vind
  (vanlig for veistasjoner), hentes perioden på nytt med verdier hvert tiende minutt, 20 dager per kall, og timeverdien er
  målingen ved hel time (`backfill.res`). Perioder med høyere `backfill.prio` hentes først. Den settes rett i databasen
  når en analyse trenger noen stasjoner og år tidlig.
- Dagskvotene i varselmodulen (`fc_kv` `quota-ahead` for varselet framover og kartet, `quota-thermal` for termikken)
  reserveres i én SQL-setning i `fc/src/quota.js`: forbruket leses, sjekkes mot grensen og økes samtidig, så kall som
  kommer samtidig, ikke kan gå over grensen. Alle fire stedene som bruker kvotene, går gjennom den.

## Varsel på e-post

Kontrollen av stasjonene (hvert time, min 13) setter et varsel når en stasjon stopper, måleren står fast, det kan være
ising, batteriet er lavt, eller kilden selv melder feil (for eksempel tomt batteri) og stasjonen ikke har gitt tall på to
timer. For batteriet varsles det under 3,6 V («Lavt batteri: 3,55 V»), og før det når spenningen faller så raskt at den
når 3,45 V (dvale) innen 14 døgn. Siste spenning lagres på stasjonen (`battery_v`, `battery_at`, `battery_trend`). En
stasjon kommer med når den har spenning i målingene siste 30 døgn, eller alt har en lagret verdi. Eieren kan velge varsel på e-post per stasjon (`notify` i `PUT /api/admin/stations/{id}`, bare synlig for
eieren). Én e-post per kjøring med alle endringene, og samme varsel sendes bare én gang (`stations.notified`).
Treghet, så et varsel som slår av og på ikke gir e-post hver time: «i orden igjen» sendes først etter to kjøringer på rad
uten varsel (`notify_ok`), og samme varsel sendes høyst én gang per seks timer per stasjon (`notify_last`,
`notify_at`). Feiler sendingen, prøves den igjen neste time.

Sonen har e-postruting hos Cloudflare, så Workeren kan sende gratis til bekreftede mottakeradresser der, uten nye
DNS-poster (bindingen `EMAIL` i `wrangler.jsonc`). Avsenderen er `varsel@` på domenet over `WX_HOSTNAME`, om ikke
hemmeligheten `ALERT_FROM` sier noe annet. Det er av til hemmeligheten `ALERT_TO` finnes i miljøet `production`, med en
adresse som er bekreftet under Email Routing → Destination addresses. Adressen står aldri i repoet. Etter at den er lagt
inn, må Workeren publiseres på nytt (kjør `ci.yml` på main).

Testvarsel: legg `app_kv` `notify:test` (hvilken som helst verdi) i databasen. Neste kontroll (min 13) sender én
e-post merket TESTVARSEL og sletter nøkkelen.

### Timesjobben i wx-fc

Utløseren `23 * * * *` kjører jobbene i `fc/src/index.js` etter hverandre. Hver jobb får høyst seks minutter
(`fc/src/runjob.js`). En jobb som går over, logges som `{"job": …, "error": "tidsfrist"}`, og de neste går likevel, for
Workeren stoppes etter 15 minutter. Kall til arkivet for «dager som kan klaffe» stopper etter 30 s, og `fc-klaff` henter
høyst fem minutter per time (`BUDGET_MS` i `fc/src/klaff.js`, `more: true` når noe står igjen til neste time). Til
29.12.2026 brukte klaff hele kvarteret hver time uten å bli ferdig.

Utfallet av hver jobb (også `fc-grid` hvert 10. minutt) lagres i `fc_kv` `job:<id>` (`{ at, ok, error }`, bare
«tidsfrist» eller «feil»). Været sender jobbene med i rapporten til Status (`jobs()` i FcApi, `detail.jobs` med
`every_h` fra `FC_JOBS`), så Alarmer i Status sier fra når en jobb feiler eller har stoppet, også når Workeren dør midt i
timesjobben. De står ikke i `jobs` i rapporten, så de endrer ikke tilstanden til Været.

### Kvelden før om favorittene

Samme adresse og binding brukes til e-posten kvelden før når en favorittstasjon ved et startsted kan passe i morgen
(`src/fitalert.js`, [beslutning 0021](decisions/0021-epost-kvelden-for.md)). Eieren slår den på under Flyvær (valget
`fitAlert` i Konto). Egen utløser `37 16-19 * * *`: jobben `fit-alert` sender mellom kl. 18 og 20 norsk tid, høyst én
gang per kveld (`app_kv` `notify:fit` er datoen som er sjekket). Svarer ikke Konto (`error: konto`), prøves det igjen
neste time. Svaret er raden kvelden før i `fc_fit_log` i wx-fc (`FcApi.favoritesFit`); mangler noen av favorittene der, venter
jobben til neste time (`skipped: venter`), og kl. 20 sendes det som finnes. Utfallet i `job:fit-alert`: `sent`,
`places`, `checked`, `missing` eller `skipped` (`av`, `sjekket`, `ikke nå`, `venter`, `ingen favoritter`).
Sende på nytt samme kveld: slett `notify:fit`.

### Varsler i nettleseren

Samme jobb sender varsler i nettleseren til alle som har valget på og minst én enhet (`src/webpush.js`,
[beslutning 0022](decisions/0022-varsler-i-nettleseren.md)). Utfallet står under `push` i `job:fit-alert`: `people`
(sjekket), `sent` (personer som fikk varsel), `devices` og `waiting`. Svaret per person og dag ligger i `fit_notices`
(slettes dagen etter), abonnementene i `push_subs`. Et abonnement som push-tjenesten sier er borte (404/410), eller som
feiler fem ganger på rad, slettes. Nøkkelparet ligger i `app_kv` `notify:vapid` og er ikke med i sikkerhetskopien;
slettes det, lages et nytt, og enhetene abonnerer på nytt neste gang Flyvær åpnes. Sende på nytt til én person samme
kveld: slett raden i `fit_notices`.

Egne grenser for vind og kast står i valget i Konto (`fitAlert` `{ on, wind, gust }`, `limitsOf` i `src/fitalert.js`).
Får noen ikke varsel en kveld de ventet det, se om grensene deres stopper timene: stedet må ha minst tre timer på rad
innenfor.

## Skrevne rader

Skrevne rader i D1 koster når de går over det som er med i planen, og indekser teller med. For å holde den faste driften
lav skriver innsamleren ikke målinger vi alt har fra veistasjonene. En måling som finnes fra før, skrives bare når et felt
får en ny verdi eller et nytt flagg, og timeverdiene skrives bare når de er endret. Grensen gjelder hele kontoen, så
alle databasene teller sammen.
Utregningen av de siste 26 timene hver time koster derfor bare lesing.
Målingene (`obs`) har ingen egen indeks på tid, fordi den kostet én ekstra skrevet rad per måling (rundt 15 millioner i
måneden med 2 300 stasjoner). Spørringer på et tidsrom går i stedet stasjon for stasjon i primærnøkkelen
(`OBS_SINCE` i src/history.js: `stations` først med `CROSS JOIN`, så `obs` med stasjon og tid). Det leser like få eller
færre rader enn indeksen gjorde. Ikke legg indeksen tilbake. Fordelingen per spørring finnes i GraphQL-tabellen
`d1QueriesAdaptiveGroups` (sum `rowsWritten`, gruppert på `query`).
I varselmodulen sjekkes dager uten målinger (`fc_day.verified = 2`) igjen hver mandag, men bare for de siste 45 dagene
(`RECHECK_DAYS` i fc/src/verify.js). Hver tilbakestilling skriver raden og indeksen. Etter at det er hentet historikk langt
bakover, settes alle tilbake én gang for hånd: `UPDATE fc_day SET verified = 0 WHERE verified = 2`.

## Leste rader

Lesing i D1 koster også over det som er med i planen. Med tusenvis av stasjoner leser en spørring som går gjennom
hele `stations` eller `backfill` i hvert kall, millioner av rader i timen. Jobbene finner derfor stasjonene via
indeksene `stations_source_ref`, `feeds_station` og `backfill_todo` (src/schema.js), og spørringer med `LIKE 'elements:%'`
er skrevet som et intervall (`source_ref >= 'elements:' AND source_ref < 'elements;'`), som kan bruke indeksen. Lister fra
kilden kobles til stasjonene fra `json_each`. Sjekk nye spørringer med `EXPLAIN QUERY PLAN`: `SCAN` av en stor tabell
i en jobb som går hvert minutt, er nesten alltid feil. Leste rader per spørring står i `d1QueriesAdaptiveGroups`
(sum `rowsRead`).

## Stasjonslista: hurtiglager og endringer

`/api/v1/stations` bygges høyst hvert 20. sekund per visning (eier og andre) og isolat (src/stationcache.js), og
lista for eieren gis aldri til andre. Siden henter hele lista når den åpnes og hvert tiende minutt, og ellers bare
stasjonene som er endret siden lista den har (`?since=<built>`). Det gir rundt en tidel av bytene hvert minutt. En
endring fra eieren under `/api/admin/` tømmer hurtiglageret. Lista som brukes uten dekning, lagres i nettleseren ved
hel liste og når siden skjules, ikke hvert minutt.

Hurtiglageret tømmes bare i isolatet som fikk endringen. Gjør eieren en stasjon privat, kan andre isolater derfor vise
den til vanlige brukere i inntil 20 sekunder. Endringene med `since` tas med fra to sekunder før byggetiden, fordi
isolatene har litt ulik klokke: en stasjon kan komme to ganger, men hoppes aldri over.

Feiler spørringen mot D1, for eksempel når databasen er opptatt, gis det siste gode svaret i inntil ti minutter til
eieren og ett minutt til andre (så en stasjon som nettopp er gjort privat, ikke blir stående lenge). Loggen
får da `stale: true` og en kort kode (feilnavn og D1-kode, `src/errors.js`), aldri feilteksten.

## Kildene og oppsettet i databasen

Ingenting om kildene står i repoet ([beslutning 0016](decisions/0016-kildene-bare-i-databasen.md)). Det ligger i D1 og
legges inn med SQL (Cloudflare-konsollen for D1 eller `wrangler d1 execute`), aldri i koden:

| Hvor | Hva |
|---|---|
| `sources` | Én rad per kilde: `label` (navnet som vises), `tag` (kort merke på kartet), `grp`/`grp_label` (gruppen i filteret), `local` (1 = rundt merke), `credit` og `credit_url` (krediteringen kilden krever), `config` (JSON `{ prefix, kind, tz }` for stasjoner kilden selv lister og som legges inn automatisk), `sort` |
| `feeds` | Hentingene: `format`, `url`, `auth` (navnet i `auth_keys`), `source` (kilden) |
| `stations` | Stasjonene, med `credit`, `credit_url`, `source_ref` (`<format>:<id>` for svar med mange stasjoner) og `source` |
| `auth_keys` | Nøklene: `name` (navnet på hemmeligheten), `host` (den eneste verten nøkkelen sendes til), `mode` (`basic-user`, `query`, `query-pair`, `body`), `param`/`param2` (parameterne), `extra` (JSON `{ "header", "secret" }` for en hemmelighet til i et hode). Skrives aldri fra API-et |
| `app_kv` `discover` | Automatisk innlegging i formatet `elements`: `{ source, base, auth, prefix, feed_prefix, id_pattern, road_holder, tz }` |
| `app_kv` `backfill` | Henting bakover: `{ series: { base, auth, src }, archive: { url, auth, src } }` (`url` med `{ref}`, `{from}`, `{to}`) |
| `app_kv` `basemap` | Bakgrunnskartet: `{ layers: [{ tile, credit, credit_url, min_zoom, max_zoom }] }`, flisene går gjennom Workeren |
| `app_kv` `reanalysis`, `elevation` | Modellværet til turene `{ url, model }` og høydemodellen `{ url }` |
| `app_kv` `overlay` | Kartlaget med termikk (`src/overlay.js`) |
| `cameras` | Webkameraene (`src/cameras.js`): `station` eller `place`, `lat`/`lon` med `near_m` (åpne kameraer vises også ved stasjonene innenfor så mange meter, standard 1500, høyst 10 000, som «I nærheten» når de er over 500 m unna), `name`, `mode` (`link` eller `image`), `page_url`, `image_url` (går aldri ut), `credit`/`credit_url` (vises når satt), `refresh_s`, `no_cache` (1 = rett gjennom uten hurtiglager), `archive_h` (tidslinja: timer bildene tas vare på i R2 under `cam/<id>/`, 0 = av, høyst 720 (30 dager); bare med ja fra eieren eller vilkår som tillater det; R2 sletter `cam/` etter 31 dager uansett), `audience` (`station` = følger stasjonen, standard; `all` = alle innloggede, bare etter ja fra eieren), `enabled`. Slå av et kamera med `enabled = 0`, eller bare bildet med `mode = 'link'` |
| `camera_takeoffs` | Kameraene koblet for hånd til startsteder i Flylogg (`src/takeoffnow.js`, RPC `takeoffNow`): `camera`, `takeoff` (id-en til flystedet i Flylogg), `view` (hva kameraet viser derfra, f.eks. «Ser mot …», vises på stedssiden), `sort`. Stedssiden viser bare disse og kameraene ved stasjonene på selve starten (innen 500 m og 150 m i høyde), aldri kameraer bare fordi de er i nærheten. Et kamera kan kobles til flere steder. Hvem som ser kameraet, følger fortsatt `audience` |
| `app_kv` `camera_sources` | Kameralister i GeoJSON: `[{ id, url, fields: { id, name, direction, image, page, ok, ok_value }, credit, credit_url, mode, refresh_s, near_m, every_h }]`. Hentes av jobben `cameras` (standard daglig); kameraer som forsvinner fra lista, slås av |
| `app_kv` `vision` | Bildevurderingen (`src/vision.js`, en prøve): `{ url, model, auth, headers, effort, max_month, sun_min_deg, wind_max_ms, gust_max_ms, noon_hour, tz, hourly, boost }`. `auth` er navnet på nøkkelen i `auth_keys` (mode `header`, `param` = hodet) og hemmeligheten `VISION_KEY`. Svarene i tabellen `vision_obs`, se under |
| `app_kv` `daytext` | «Dagen forklart» (`src/daytext.js`): `{ url, models, auth, headers, effort, max_month, audience }`. Den første modellen brukes på Flyvær. `auth` er navnet på nøkkelen i `auth_keys` (mode `header`) og hemmeligheten `AI_TEXT_KEY`. Se under |
| `app_kv` `camera_map` | Lenken «Webkameraer i nærheten»: `{ url (med {lat} og {lon}), label, credit, credit_url }` |
| `app_kv` `camera_sweep` | Markøren til feiingen i tidslinja (`cam/` i R2), skrives av jobben `camera-archive`. Tom = start på nytt |
| `app_kv` `format-alias` | Bare under et bytte: eldre format-id → ny, så kilder virker mens `feeds.format` endres |
| `fc_kv` `models`, `model-api` (wx-fc) | Værmodellene (`id`, `api`, `label`, `thermal`; rekkefølgen gir fargen) og adressene og krediteringen til leverandøren |

Uten oppsett hopper jobben som trenger det, over (`mangler oppsett`), og resten virker.

### Ny kilde med nøkkel (for eksempel en lokal stasjon med eierens nøkler)

1. Legg inn kilden i `sources` med navn og kreditering slik kilden krever.
2. Legg inn nøkkelen i `auth_keys`: et nytt navn (store bokstaver, for eksempel `KILDE_EIER`), verten og måten.
   For verdier i to deler (`query-pair`) er verdien `<del1>:<del2>`.
3. Legg verdien inn i hemmeligheten `FEED_KEYS` i miljøet `production` (JSON, `{"KILDE_EIER": "…"}`, sammen med de
   andre nøklene), og publiser på nytt (kjør `ci.yml` på main). Nøkler som ikke er med, blir stående i Workeren.
4. Legg inn stasjonen og kilden på styringssiden (`/stasjoner.html`): format, adresse uten nøkkel, nøkkelnavnet og
   kilden. La «Hent» være av til eieren har sagt ja, og bruk testknappen før den slås på.
5. Legg ordet inn i ordlista (`SOURCE_TERMS`) hvis det er en ny kilde, så sjekken stopper navnet i repoet.

## Samme måler fra to kilder

Noen målere leveres av to kilder. Sett `stations.duplicate_of` på den ene til id-en til stasjonen som skal vises. Da
er den borte fra stasjonslista, mens målingene og historikken blir liggende og kan hentes med id-en. Velg den med
tettest målinger. Merk bare par der det sikkert er samme måler: samme navn og høyde og noen få meter fra hverandre.

## Land, fylke og kommune

Jobben `geo` (hvert tiende minutt) slår opp land, landsdel, fylke og kommune for inntil 120 stasjoner som ikke er slått opp,
og lagrer dem på stasjonen. Oppslagene, kodene og landsdelene står i `app_kv` `geo` (se `src/geo.js`). Uten oppsettet
gjør jobben ingenting. Flyttes en stasjon, slås den opp på nytt. En stasjon som ikke traff noe oppslag, får `geo_at`
uten land og prøves ikke igjen før den flyttes. Sett `geo_at` til null for å prøve på nytt.

## Nærmeste sted

Jobben `places` (hvert tiende minutt, inntil 400 stasjoner) setter `locality` til nærmeste by, tettsted eller grend fra
tabellen `places`. Et kjent sted går foran den nærmeste gården: først et sted innen `at_km` (1,5 km), så nærmeste
tettsted med minst `min_pop` innbyggere innen `max_km` (200 og 15 km), og til sist nærmeste sted innen `near_km` (8 km).
Avstandene står i `app_kv` `places`. Den gjør ingen kall ut. Stedene lastes inn
utenfra én gang (id, land, navn, posisjon, folketall) og står aldri i repoet. Er tabellen tom, gjør jobben ingenting.
Flyttes en stasjon, slås den opp på nytt. Sett `locality_at` til null for å slå opp alle på nytt etter at stedene er
byttet. Krediteringen for stedsnavn og grenser står i `app_kv` `datasets` og vises fra `GET /api/v1/sources`.

## Stasjonsnummer

Jobben `numbers` (hvert tiende minutt) gir stasjoner uten nummer et fast nummer fra 10001 og oppover, i rekkefølge etter
id. Det høyeste som er delt ut, står i `app_kv` `station_number`, så et nummer aldri brukes igjen etter at en stasjon er
slettet. Endre aldri et nummer som er delt ut: det står i lenker.

## Bildevurdering av kamerabildene

En prøve (`src/vision.js`): én gang i timen (minutt 8) sendes det siste lagrede bildet fra hvert kamera med tidslinje
til en bildemodell, som svarer med faste felt (skydekke, cumulus, skybasen mot toppen, bølgeskyer, vannflaten, sikt,
nedbør og to korte setninger). Svaret lagres i `vision_obs`, ett per kamera og bilde. Bildet vurderes bare når sola står
minst `sun_min_deg` over horisonten (−6 = borgerlig tussmørke, så det også gjelder midt på dagen i mørketida; prøven
28.12.2026 ga brukbare svar på 23 av 24 bilder med sola mellom −6° og −2°) og vinden ved stasjonene på samme sted siste halvtime er innenfor `wind_max_ms` og
`gust_max_ms`, og i tillegg én gang ved `noon_hour` lokal tid hver dag. Med `hourly: true` vurderes bildet hver time i
dagslys uansett vind (reason `hour`), så skydekke og sikt kan sammenlignes med varslene time for time. `max_month` er taket for antall vurderinger i
måneden: hvert kall reserverer en plass i `vision_usage` (én rad per måned) før det sendes, også de som feiler, så
taket holder ved gjentatte og samtidige kjøringer. Et bilde som alt er vurdert, sendes ikke på nytt uten `force`. Av
uten `app_kv` `vision`, uten nøkkelen i `auth_keys` eller uten hemmeligheten `VISION_KEY`.

`boost` = `{ month: 'YYYY-MM', max_month, every_min: 30 }` gir et høyere tak og et bilde også ved halvtimen (minutt 38,
reason `half`, bare i dagslys) i den ene måneden (UTC). Fra den 1. i neste måned gjelder `max_month` igjen av seg selv.
Halvtimebildene fordeles etter dagslyset: de tas bare så lenge forbruket i måneden ligger under taket ganget med andelen
av månedens dagslys ved kameraet som er gått (pluss 12), så lyset sist i måneden også blir med. Bildene ved hel time går
først og stopper bare ved taket. Kameraene lagrer ett bilde hver halvtime, så oftere enn det gir ikke flere bilder.

- Svarene: `GET /api/admin/vision?camera=<id>&from=<ms>&to=<ms>`, forbruket: `GET /api/admin/vision/usage` (bare eieren).
- Prøve på lagrede bilder uten grensene for vær og dagslys: `POST /api/admin/vision/trial` med
  `{ camera, from, to, every_h, limit, force, sun }` (høyst 48, teller mot taket). Med `sun: true` bare bilder tatt
  når sola sto over `sun_min_deg`, så mørke bilder ikke koster.
- Eller bestill prøven i databasen: `app_kv` `vision_trial` = `{ camera, from, to, every_h, limit, sun }` eller en liste med
  høyst seks slike. Jobben kjører den
  ved neste hele time (minutt 8) og sletter raden.
- Nøkkelen legges inn med `gh secret set VISION_KEY --repo hofstadnet/wx --env production` (verdien vises ikke), og
  kommer med ved neste publisering.

## «Dagen forklart»

En prøve (`src/daytext.js`) på en kort tekst om hvorfor flydagen ser bra eller dårlig ut. Koden vurderer hvert tall mot
grensene først (trekker opp, trekker ned, ellers), og språkmodellen skriver bare teksten ut fra de vurderte faktaene. I
prøven 29.12.2026 tolket modellene rå tall feil i halvparten av tekstene, men ingen tall var oppdiktet når koden hadde
vurdert dem. Hver tekst kontrolleres etterpå: alle tall må stå i faktaene, ingen ord som lover noe om sikkerhet, og
lengden er begrenset (`issues` i svaret). Se [beslutning 0019](decisions/0019-dagen-forklart.md).

- På Flyvær: `GET /api/v1/daytext?<samme område som outlook>&date=åååå-mm-dd` gir `{ date, text: { tittel, tekst, ai,
  konklusjon } }`. `audience` i oppsettet avgjør hvem som får svar (`off` standard, `owner`, `all`), ellers 404.
  Teksten lagres i `daytext_cache` under SHA-256 av faktaene og modellen og deles av alle med samme fakta. Uten nøkkel,
  over taket eller når kontrollen feiler, er det malteksten fra koden (`ai: false`). Jobben ved minutt 33 sletter
  tekster eldre enn 14 dager.

- `max_month` er taket for antall kall i måneden (standard 50, prøven og Flyvær til sammen), reservert i `daytext_usage` før hvert kall, adskilt fra
  taket for bildevurderingen. Av uten `app_kv` `daytext`, uten nøkkelen i `auth_keys` eller uten hemmeligheten `AI_TEXT_KEY`.
- Prøve: `POST /api/admin/daytext/trial` med `{ model, items: [{ id, facts: { omrade, dato, trekker_opp, trekker_ned, ellers } }] }`
  (høyst 12), forbruket: `GET /api/admin/daytext/usage` (bare eieren).
- Eller bestill prøven i databasen: `app_kv` `daytext_trial` = `{ model, items }` eller en liste med høyst fire slike.
  Jobben kjører den ved minutt 33, sletter raden og legger svaret i `app_kv` `daytext_trial_result`.
- Nøkkelen legges inn med `gh secret set AI_TEXT_KEY --repo hofstadnet/wx --env production` (verdien vises ikke), og
  kommer med ved neste publisering.
