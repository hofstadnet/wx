# 0011: Varslene er en egen modul med egen Worker og database

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Eieren vil anslå været framover og hvilke startsteder som egner seg best, og vil først vite hvor godt hver værmodell
treffer, sammenlignet med målingene og etter hvert med turene i Flylogg. Det krever at varslene lagres slik de var
før timen kom, for flere modeller og ledetider, i flere år. Flylogg og wx ble delt for å være modulære og robuste,
og varslene skal følge samme regel: en feil, en treg jobb eller en full tabell hos varslene skal ikke kunne stoppe
innsamlingen av målinger.

## Beslutning
1. Varslene er en egen Worker, `wx-fc`, i mappa `fc/` i samme repo, med egen D1-database (`wx-fc`), egen jobb (hver
   time) og egne tester. Den har ingen adresse. Ut går bare RPC-en `FcApi` over service binding (`forecast`,
   `verify`, `ahead`, `outlook`, `status`).
2. Målingene leses bare gjennom RPC-en `WxApi` i wx (`stations`, `hours`). Varselmodulen leser aldri databasen til wx,
   og wx leser aldri databasen til varslene.
3. Kilden er arkivet over tidligere kjøringer hos leverandøren av værmodellene. Arkivet har varselet
   for hver time slik det var 0–7 døgn før, for de fleste modeller fra januar 2024. Vi henter bakover dit, og framover
   én gang i uka per sted: ingenting går tapt mellom hentingene. Hvilke modeller, står bare i databasen
   (`fc_kv` `models` og `model-api`, beslutning 0016), ledetid 0–3 døgn og timene 06–21 norsk tid.
4. Et lagret varsel skrives aldri om. Treffsikkerheten lagres som summer per sted, modell, ledetid, felt og måned, så
   den kan legges sammen for alle tidsrom.
5. Et varsel vurderes bare mot målinger fra timen det gjaldt, og en dag vurderes først når den er to døgn gammel. Ingen
   tall som kom senere, blir brukt som om de fantes da varselet ble laget.
6. Kvoten er satt lavt, så modellværet i wx har plass: 3500 kall i døgnet til arkivet (`FC_BUDGET`) og 3000 til varselet framover og flyværet (`FC_AHEAD_BUDGET`), av 10 000. Den ble hevet fra 2000 28.12.2026, da flyværet også ble regnet for startstedene uten stasjon.

7. Høyst 400 steder, valgt i fast rekkefølge: startsteder, stasjoner innen 15 km fra et startsted, fjell (over 600 m),
   landing, andre, og veistasjoner sist.
8. Flyværet per startsted bruker sektorene og høyden til startstedet og faste grenser (`LIMITS` i `fc/src/outlook.js`):
   hele timen med lys nok til å fly (sola over −6°, borgerlig tussmørke, regnet ut per sted og dato; endret 28.12.2026 fordi det flys midt på dagen i mørketida), vind fra flybar sektor (svak vind, høyst 2 m/s, fra en annen kant teller halvt fra 2027, se 0024),
   høyst 6 m/s, kast høyst 8 m/s (opp til 10 teller halvt) og høyst 6 over snittet (var 3, se 0020), under 0,2 mm nedbør i timen (`LIMITS.RAIN_MM` i `fc/src/outlook.js`, samme tall i forklaringen på siden), skybase minst 200 m over startstedet. Mangler
   varselet et av feltene, teller timen som utenfor. Rettingen for kjent feil gjør bare varselet strengere (legger til
   når modellen har varslet for lite ved stedet), aldri mildere. Siden bruker nøytral farge og ordene «innenfor
   grensene», sier at det er modeller og ikke et klarsignal, og hva som ikke er med (vind i høyden, byger, ustabilitet,
   ising). Den var under utprøving uten rangering til dette var kontrollert mot målinger.

## Konsekvenser
- Private stasjoner er ikke med, fordi wx aldri gir dem ut over RPC. Treffsikkerhet for dem krever et eget valg om
  synlighet senere.
- Varselmodulen publiseres før wx, og bare når databasen finnes. Den er av helt til infra har laget databasen.
- Visningen på siden og varsel per startsted bygger på `FcApi` i egne endringer. wx får da en binding `FC` til den.
- Varslet i Flylogg (`wx_fc`, varslet framover) flyttes hit senere, slik beslutning 0004 sier.
- Arkivet gir én verdi per døgn med ledetid, ikke hver kjøring. Trenger vi alle kjøringene, må modulen også hente
  varselet framover flere ganger i døgnet.
