# 0013: Termikk og sounding regnes ut fra modellenes trykkflater

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Eieren vil ha et termikkvarsel for termikkflyging inne på værsiden, med soundinger (temperatur og fukt i høyden), og vil
koble det til målingene vi samler og etter hvert til turene i Flylogg. Å kjøre en egen modell (WRF) er for tungt og
dyrt for tjenesten, og å vise en annen tjenestes sider i en ramme ville bryte sikkerhetsreglene for siden (ingen
innhold fra andre opprinnelser).

## Beslutning
1. Termikken regnes ut i varselmodulen (`fc/src/thermal.js`) fra temperatur, duggpunkt, vind og høyde på trykkflatene
   1000–500 hPa og bakkeverdiene (innstråling, snø, CAPE, grenselag) hos leverandøren av værmodellene, samme kilde som de
   andre varslene. Bare koordinatene og høyden sendes.
2. Utregningen er som en pilot leser en sounding: termikktoppen er der en boble med bakketemperaturen, som stiger
   tørradiabatisk, blir like kald som lufta. Skybasen er kondensasjonsnivået fra temperatur og duggpunkt ved bakken.
   Skybase under toppen gir cumulus, og taket er da skybasen. W* er Deardorffs konvektive hastighet med varmefluksen
   anslått som en firedel av innstrålingen (30 % av det på snø), et grovt anslag som i vanlige termikkvarsler.
3. Modellene med verdier i høyden står i `fc_kv` `models` (`thermal`), med standardmodellen i `model-api`
   (`thermal_default`).
   Én modell per kall, så kvoten holder: egen kvote `FC_THERMAL_BUDGET`, 1500 i døgnet (med kvotene i 0011 i alt 7000
   av 10 000). Siden henter når noen åpner
   termikken (lagret 3 timer), flyværet bruker standardmodellen (lagret 12 timer).
4. Hver time lagres som en kort rad (`fc_thermal`) første gang den er varslet med en ledetid, og skrives aldri om.
   Når timen er over, sammenlignes skybasen med den målte ved stasjonene (RPC `lapse` i wx), kl. 10–18. Toppen kan ikke
   måles ved stasjonene; den sammenlignes med turene i Flylogg, som henter radene over RPC (`thermalHours`).
5. Dager tilbake til 2022 hentes fra arkivet over tidligere varsler hos leverandøren (de første timene av hver kjøring),
   én gang per sted, modell og dag, så de kan sammenlignes med turer og målinger.
6. Siden (`/termikk.html#<stasjon>`) viser diagrammet, tabellen for dagen, treffsikkerheten og hvordan det er regnet ut,
   og sier at det er modell og ikke et klarsignal. Bare åpne stasjoner har termikk, som resten av varslene.
7. Et fritt punkt på kartet (langt trykk eller høyreklikk, `/termikk.html?lat=…&lon=…`, `GET /api/v1/sounding`):
   punktet rundes til en rute på 0,05° × 0,1° (ca. 5 km), og høyden er terrenget i ruta hos leverandøren. Svaret
   holdes i minnet til varselmodulen i 3 timer (høyst 300 ruter) og i hurtiglageret foran leverandøren, og teller i
   den samme kvoten. Ingenting om frie punkter lagres i databasen, fordi skrivingen der alt er høy og punktene er
   tilfeldige. Bare innenfor Norden (`fc/src/point.js`).
8. Diagrammet er et skew-T i høyde (moh.) med skrå isotermer, tørr- og fuktadiabater og blandingsforhold. Boblen følger
   fuktadiabaten over skybasen, som gir et grovt anslag på skytoppen. Inversjoner (temperaturen stiger eller faller
   under 2 °C per km) og vindskjær (minst 5 m/s og 6 m/s per km mellom to flater) regnes ut i nettleseren fra
   flatene og vises i diagrammet og som tekst.

## Konsekvenser
- Lokale forhold (sjø, snøflekker, le, skygge) og terreng finere enn modellen er ikke med. Toppen er ofte noe høyere
  enn piloter når; sammenligningen med turene skal vise hvor mye.
- Grenselaget fra modellen (`bl_m`) finnes bare for noen modeller og vises bare som tillegg.
- Et ekstra kartlag med termikk fra en ekstern kilde kan slås på uten endring i koden: kilden står bare i databasen
  (`app_kv` `overlay`, `src/overlay.js`), og flisene går gjennom Workeren. Fargeskalaen (`title`, `legend`) står også
  der. Mens laget er på, er bakgrunnskartet gråtonet og dempet, så bare prognosen har farge, og kartet zoomes ikke
  forbi kildens fliser (`maxZoom`), fordi symbolene i flisene ellers bare blir forstørret.
- Til planlegging over store områder viser «Varsel» også et heldekkende varselkart fra en åpen karttjeneste (WMS) hos
  et værinstitutt. Tjenesten, lagene og fargeskalaen står bare i databasen (`app_kv` `fields`, `src/fields.js`), og
  flisene går gjennom Workeren med 30 minutter i hurtiglageret. Det bruker ingenting av kvoten for punktvarslene.
  Heldekkende kart for flere modeller krever egne fliser laget av en planlagt jobb, og er ikke bygget.
