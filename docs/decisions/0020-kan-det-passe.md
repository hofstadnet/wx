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
2. **Kastregelen:** kast høyst 8 m/s er innenfor, mellom 8 og 10 teller halvt (som gul sektor), over 10 stopper.
   Forskjellen mot snittvinden er tatt ut av varselvurderingen. Målt vind nå (`src/produkt.js`) beholder den, fordi
   målte kast er noe annet enn modellenes.
3. **Svaret per time** er snittet av modellene: minst 0,6 er «kan passe», minst 0,3 «kan være vanskelig», ellers
   «passer trolig ikke», med det som oftest stopper. Samlet: «kan passe» bare med minst tre timer på rad.
4. **Ordene** er «kan passe», «kan være vanskelig» og «passer trolig ikke», alltid med grunnen, og aldri at det er
   trygt. Vind i høyden, byger, turbulens og ising er ikke med, og det står på siden.
5. **Bare startstedet går inn** i kallet. Hvordan pilotene har startet på stedet, vises av Flylogg fra sporene der, med
   de samme tilgangene som før, og sendes aldri hit.

## Prøven med den nye regelen
Samme arkiv, samme dager: «kan passe» 201 dager (17 av de 18 flydagene), «kan være vanskelig» 218 (1), «passer trolig
ikke» 255 (0). Ingen dag regelen sa «passer trolig ikke» om, ble fløyet. De fleste dagene som kan passe, flyr ingen
på akkurat det stedet, så andelen fløyne dager er ikke et mål på hvor godt den treffer.

## Konsekvenser
- Flyvær blir litt mindre strengt på kast, og flere dager får timer innenfor grensene. Det er det prøven viser er riktig.
- Grunnlaget er tynt: to steder med varselarkiv og 18 flydager. Prøven gjentas når arkivet har flere steder og sesonger.
- Rådata og skriptet for prøven ligger ikke i repoet (de har flydager per startsted).
