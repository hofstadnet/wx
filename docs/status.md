# Driftsstatus

Statussiden for eieren ligger på `/status.html`. Den står ikke i menyen: driften for alle delene har én inngang,
Status › Avansert (også fra Admin i Konto), og kortet for Været der lenker hit for det bare Været har (hver kilde nå og
innsamlingen per dag). Siden lenker tilbake øverst (`#st-all`). Tallene kommer fra `src/status.js`
([beslutning 0012](decisions/0012-driftsstatus.md)).

| Del | Hva | Hvor det lagres |
|---|---|---|
| Faste jobber | Siste kjøring, siste gang den gikk bra, tid og kort feiltekst (uten adresser). «For lenge siden» når den ikke har gått bra innen fristen i `JOBS`. | `app_kv` `job:<id>` |
| Kildene nå | Påslåtte og ferske per format, og kildene som har stoppet (samme grense som kontrollen i `src/health.js`). | Regnes ut ved visning |
| Innsamling | Hentinger, nye målinger, uendret og feil per dag og format. | `metrics_feed` |
| API-et | Kall, feil (5xx), trege (over 1,5 s), snitt og lengste per dag og del. 401, 403, 404 og 405 telles ikke. | `metrics_api` |
| Mål | Tilgjengelighet, svartid og ferske kilder siste 28 dager, med feilbudsjett. | `metrics_api`, `metrics_fresh` |
| Størrelse | Databasen, målinger, timeverdier, stasjoner og kilder, hver natt (03:51 UTC, i en egen kjøring med utløseren `51 * * * *`, tas igjen 51 over hver time samme dag hvis den ikke ble lagret; de store tabellene telles i biter på 100 stasjoner, og hver bit prøves igjen med pause når databasen svarer at den er opptatt) eller med «Mål størrelsen nå». | `metrics_daily` |
| Sikkerhetskopi | Siste kopi, om den er ferdig, deler og rader. «For lenge siden» når den ferdige er eldre enn åtte dager. | `app_kv` `backup` |

## Åpen helsesjekk

`GET /health` (utenfor Access) svarer 200 når alt er i orden og 503 ellers, med bare et samlet nivå:

```json
{ "ok": true, "state": "ok" }
```

`state` er `ok`, `degraded` (én jobb feiler eller har ikke gått, mange feil i API-et (minst 2 % av kallene og 10 feil siste døgn, eller minst 3 feil i døgnet med den siste innen 15 minutter), eller færre enn 80 % av de påslåtte
kildene er ferske) eller `down` (flere av dem). En ny jobb som ikke har gått ennå, og sendingen til den felles statussiden
(`report`), teller ikke. Ingen jobbnavn, tall, tider eller tekst: detaljene står på statussiden og i sammendraget.

## Kontrakten hofstadnet-status/1 (utkast)

Sammendraget som wx (og Flylogg) sender til den felles statussiden hvert femte minutt, over service binding `STATUS`
(Workeren `hofstadnet-status`, entrypoint `StatusIngest`, `wrangler.jsonc`) med `report(snapshot)`. Uten bindingen sendes ingenting. Bare tilstander og tall: aldri navn på kilder eller stasjoner,
adresser eller feiltekst.

```json
{
  "schema": "hofstadnet-status/1", "service": "wx", "version": 1, "at": "2026-07-15T12:00:00.000Z",
  "ok": true, "state": "ok",
  "jobs": { "harvest": "ok", "backup": "ok" },
  "sources": { "total": 40, "fresh": 39 },
  "api_24h": { "requests": 2400, "errors": 0, "slow": 3, "avg_ms": 120 },
  "slo_28d": { "availability": 0.9997, "latency": 0.996, "freshness": 0.98 },
  "errors": { "api": "ok" },
  "backup": { "state": "ok", "age_h": 50 },
  "size": { "db_bytes": 76000000, "rows": 770000 }
}
```

- `state`: `ok`, `degraded` (én jobb feiler, mange feil i API-et eller for få ferske kilder) eller `down` (flere).
- `sources`, `backup` og `size` er `null` når de ikke finnes. Andelene i `slo_28d` er 0–1 eller `null` uten data.
- Tallene i `api_24h` er `null` når tjenesten ikke måler kall, og `errors.api` utelates da. Statussiden viser det som
  «ikke målt», ikke som null kall. `api_24h` gjelder i dag og i går etter UTC-døgn.
- `detail` (valgfritt) gir grafene og den samlede loggen i Avansert på statussiden: `api_days` (kall, feil, trege og
  snitt per dag, 30 dager), `areas_7d` (per del av API-et), `size_days`, `harvest_days` (wx), `jobs` (per jobb: tilstand,
  sist kjørt, sist i orden, neste, tid, antall, takt og kort feiltekst uten adresser) og `events` (revisjon og feil:
  tid, type, handling og om det var eieren, en bruker eller systemet; aldri navn, e-post eller innhold). wx sender
  jobber som feiler (`job.<id>`) og 5xx i API-et (`api.<del>`). Tokenene lages i Konto, så wx sender ikke `token.create`.
  Bare `id` og `state` er påkrevd i `jobs`, så nye tjenester kan begynne enkelt.
- `detail.backfill` (wx) er hentingen bakover per del (`series` og `archive`, fra backfill-tabellen): perioder ferdige av
  alle (gitt opp etter 5 forsøk regnes som ferdig), `per_day` målt mot en telling i `app_kv` `status:backfill` som byttes
  hvert døgn, og omtrent rader og byte per periode (dager × 24 timeverdier, byte per rad fra databasen). Status bruker
  det i prognosen for størrelse og kostnad. Ingen stasjoner eller kilder. `job` (valgfri) er id-en på den faste jobben
  som gjør hentingen (`backfill`, `backfill-archive`).
- «Henter nå» på statussiden: jobbene som henter data, har `fetch: true` og et kort navn i `label` (høyst 40 tegn,
  `FETCH_JOBS` i `src/status.js`). Navnet sier hva som hentes (Målinger, Værvarsler, Webkamerabilder), aldri fra hvem.
- `detail.ai` er bruken av språkmodellen i «Dagen forklart» (`daytext`) og bildevurderingen (`vision`) denne og forrige
  måned: kall, feilede, tokens inn og ut (`in_tok`, `out_tok` i `daytext_usage` og `vision_usage`), tokens som ikke er
  delt (fra før kolonnene kom), modellen i oppsettet nå og taket (`max_month`). Status regner KI-kostnaden av det
  (`worker/src/aicost.js` i status). Ingen tekster, bilder eller steder (`src/aiusage.js`).
- Skjemaet står i `schema/status/v1.json`. Nye felt kan legges til; endringer som bryter, får `hofstadnet-status/2`.
  Skjemaet eies av wx. Flylogg og statussiden har kopier, og den daglige kontrollen i hofstadnet/operations
  (`contracts.json`) melder fra når de ikke er like. Eksemplene i skjemaet sjekkes her og mot mottaket i statussiden.

## Sporings-ID og feilkode

Siden sender en ny W3C `traceparent` på hvert kall til API-et (`public/trace.js`, kopi fra hofstadnet/status). Ved en
intern feil logger Workeren `trace_id` og `span_id` med feltnavn fra OpenTelemetry (`event.name`
`hofstadnet.api.failed`, `severity_text`, `service.name`, `error.type`, `http.route`) og svarer med `code`, de 8 første
tegnene. `error.kind` er en fast kategori for feilteksten (for eksempel `overloaded`, `timeout`, `code`) og `code.function`
hvor i koden feilen oppsto (`src/errors.js`); selve feilteksten logges aldri. Siden viser «Feilkode: …», som kan slås opp under Avansert på statussiden. ID-en er tilfeldig per kall, lagres
ikke i nettleseren og kobles aldri til bruker, IP eller nettleserinfo (hofstadnet/guidelines, `observability.md`).
