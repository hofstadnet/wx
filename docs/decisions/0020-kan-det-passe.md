# 0020: «Kan det passe nå?» per startsted, med samme regel som Flyvær, og kastregelen er prøvd mot flydagene

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Flylogg viser hvert startsted på en egen side. Det som manglet, var en vurdering av vindvarselet mot startretningene de
neste timene. Flyvær gjør alt den vurderingen per dag for alle startstedene (`fc/src/outlook.js`). To regler som kunne
si ulike ting om samme sted, ville vært verre enn ingen.

Før den ble vist, ble regelen i Flyvær prøvd mot gamle dager (29.12.2026), med dagene det ble fløyet fra
sammendraget per startsted og dag (uten navn) som fasit:
- **Varselarkivet** (ledetid ett døgn, fire modeller med kast) ved de to startstedene med stasjon og arkiv, 674 dager
  2025–26, 18 av dem fløyet: med kastregelen den gang (høyst 8 m/s og høyst 3 over snittet) sa regelen nei på 13 av
  de 18 flydagene. Kastene i modellene lå i snitt 4–6 m/s over snittvinden på flydagene, like mye som andre dager.
- **Den regionale modellen** dagen før (dagsverdier kl. 11–14 UTC) ved fem startsteder med 568 flydager: «kast mer
  enn 3 over snittet» gjaldt 81–99 % av flydagene og 92–96 % av de andre dagene, så den skilte ikke. Kast over 10 m/s
  gjaldt 7–25 % av flydagene og 26–45 % av de andre.
- Retning og snittvind skilte godt: på flydagene var vinden i en flybar sektor i 90–97 % av timene midt på dagen, mot
  rundt 55 % ellers, og under 4 m/s i 90 % av timene.

## Beslutning
1. **Én regel.** «Kan det passe nå?» (`fc/src/sitefit.js`, `FcApi.siteFit`, `WxApi.takeoffFit`) bruker `hourFit`,
   sektorene, rettingen for kjent feil og timene (dagslys mellom 10 og 18 norsk tid) fra Flyvær. Endres grensene, endres
   begge.
2. **Kastregelen:** kast høyst 8 m/s er innenfor, mellom 8 og 10 teller halvt (som gul sektor), over 10 stopper, og
   kast mer enn 6 over snittvinden stopper (var 3). Målt vind nå (`src/produkt.js`) beholder 3, fordi målte kast er
   noe annet enn modellenes.
3. **Svaret per time** er snittet av modellene: minst 0,6 er «kan passe», minst 0,3 «kan være vanskelig», ellers
   «passer trolig ikke», med det som oftest stopper. Samlet: «kan passe» bare med minst tre timer på rad, og tidsrommet som kan passe, er bare de timene. Timene rundt
   som kan være vanskelige, står som egne tidsrom (rettet 31.12.2026: før ble de tatt med i tidsrommet i e-posten og
   varslene).
4. **Ordene** er «kan passe», «kan være vanskelig» og «passer trolig ikke», alltid med grunnen, og aldri at det er
   trygt. Vind i høyden, byger, turbulens og ising er ikke med, og det står på siden.
5. **Bare startstedet går inn** i kallet. Hvordan pilotene har startet på stedet, vises av Flylogg fra sporene der, med
   de samme tilgangene som før, og sendes aldri hit.

## Prøven med den nye regelen
Samme arkiv og dager (674), med målt vind på stasjonen midt på dagen (10–18) som kontroll der den finnes:

| Regel | «Kan passe» | Av dem fløyet | Målt vind over 8 m/s | Målt kast over 12 m/s | Flydager sagt «passer trolig ikke» |
|---|---|---|---|---|---|
| Gammel (kast ≤8 og ≤3 over) | 47 | 2 | 0 av 27 | 0 av 27 | 4 av 18 |
| Uten spenn (først prøvd) | 201 | 17 | 7 av 116 | 3 av 116 | 0 av 18 |
| **Valgt: ≤6 over snittet** | 189 | 15 | 4 av 110 | 1 av 110 | 0 av 18 |

Uten noen grense for spennet slapp regelen gjennom flere dager med målt sterk vind, så den ble strammet inn til 6.
Grensen 5 ga 2 av 97, men tok bort to flydager til. De fleste dagene som kan passe, flyr ingen på akkurat det stedet,
så andelen fløyne dager er ikke et mål på hvor godt den treffer.

## Egne startsteder
Egne startsteder i Flylogg er ikke punkter i Flyværet. For dem sender Flylogg posisjonen, høyden og retningene
(`WxApi.positionFit`, `FcApi.fitAt`), og svaret bruker varselet og rettingen fra nærmeste punkt innen 10 km, med samme
regel. Avstanden står i svaret (`near_km`). Posisjonen lagres ikke, og svarene for egne steder måles ikke over tid.

## Måles over tid
Svaret prøves også framover, ikke bare mot gamle dager (`fc/src/fitlog.js`, tabellene `fc_fit_log` og `fc_fit_days`):

- Svaret per startsted og dag lagres kvelden før (fra kl. 18) og samme morgen (kl. 07–10), med samme regel og varsel
  som kortet. Lagringen henter aldri varselet selv, men bruker det Flyværet har lagret, så den ikke tar av kvoten.
- To døgn etter legges målt vind på stasjonen til: høyeste timesnitt og høyeste kast i de samme timene som varselet
  vurderes for (timene som slutter kl. 10–18, altså 09–18, `inDayHours` i `fc/src/outlook.js`). Startsteder uten
  stasjon får ingen måling. Feiler oppslaget, er det ikke «ingen måling»: dagen prøves igjen ved neste kjøring, og gis
  først opp etter 14 døgn (`checked` 3, telles ikke i treffsikkerheten) (rettet 31.12.2026). «Vindfull» er snitt over 8 m/s eller kast over 12 m/s, som i prøven over.
- Flylogg sender antall piloter per startsted og dag for de siste 30 dagene én gang i døgnet (`importFitDays`), uten
  navn og pilot-id. En dag uten turer er ukjent, ikke et bevis på at det ikke gikk.
- Summene (`fitTrack`, og `track` i svaret) viser for kvelden før og samme morgen hvor mange dager som fikk hvert svar,
  hvor mange av dem som var vindfulle, og hvor mange det ble fløyet. Regelen justeres når grunnlaget er stort nok,
  og endringen prøves mot de lagrede dagene først.

## Konsekvenser
- Flyvær blir litt mindre strengt på kast, og flere dager får timer innenfor grensene. Det er det prøven viser er riktig.
- Grunnlaget er tynt: to steder med varselarkiv og 18 flydager. Prøven gjentas når arkivet har flere steder og sesonger.
- Rådata og skriptet for prøven ligger ikke i repoet (de har flydager per startsted).
