# 0012: Driftsstatus med mål, og sammendrag til den felles statussiden

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
wx henter fra mange kilder hvert minutt og har mange faste jobber, men utfallet sto bare i loggen. Ingenting målte
svartider, feil, hvor ferske kildene er eller vekst. Flylogg har en statusside med dette for eieren (src/status.js der),
og eieren vil ha det samme her, og etter hvert en felles statusside for hofstad.net (status.hofstad.net) med en åpen
del og en avansert del bak innlogging.

## Beslutning
1. **Bare tall om systemet.** Svartid og status per del av API-et (faste navn, aldri id-er, spørrestreng, bruker eller
   innhold), hentingene per format (aldri per adresse), hvor ferske de påslåtte kildene er (én måling i timen), størrelsen
   (én måling i døgnet) og utfallet av hver fast jobb (`app_kv` `job:<id>`). Feiltekst fra jobbene lagres uten adresser.
   Tallene ryddes etter 90 dager, størrelsen etter 400.
2. **Mål (SLO) over 28 dager:** 99,5 % av kallene til API-et uten feil på serveren, 99 % under 1,5 s, og 95 % av de
   påslåtte kildene ferske ved timesmålingene. Feilbudsjettet vises, og «mange feil» meldes når minst 2 % av kallene i
   dag og i går har feilet (minst 10, siste nyere enn seks timer).
3. **Statussiden er bare for eieren** (`/status.html`, `GET /api/admin/status`). Kildene vises der med id og format,
   aldri adressen.
4. **Åpen helsesjekk** på `/health`, utenfor Access fordi den står utenfor `/api/` (beslutning 0009). Den svarer 200 når
   alt er i orden og 503 ellers, med bare `ok` og et samlet nivå (`ok`, `degraded`, `down`) ut fra jobbene, «mange feil»
   og om kildene er ferske nok (minst 80 %). Ingen jobbnavn, tall, tider eller tekst. Huskes ett minutt. status.hofstad.net (Upptime) leser den.
5. **Sammendrag til den felles statussiden** etter kontrakten `hofstadnet-status/1` (docs/status.md), hvert femte
   minutt over service binding `STATUS` (RPC `report`), når bindingen finnes. Sendingen er en egen jobb med egen frist,
   så en feil der aldri stopper innsamlingen eller API-et, og den gjør ikke helsesjekken rød.

## Konsekvenser
- Én liten skriving per minutt for innsamlingen, og én samlet skriving noen sekunder etter kall til API-et.
- Tallene er omtrentlige: stoppes Workeren før de er skrevet, mangler de siste.
- Mottakeren er Workeren `hofstadnet-status` (status.hofstad.net). Kontrakten endres bare sammen med den.
