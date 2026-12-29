# 0017: Webkamera ved stasjonene: lenke til kilden som standard, bilde bare med ja

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Flere værstasjoner har webkamera på samme mast eller sted. Et bilde av himmelen og skyene ved startstedet sier mye
som tallene ikke gjør. Kameraene eies av andre, og noen eiere sier at bildene ikke skal hentes og legges ut andre
steder. Bildene kan også vise folk, biler og hus.

## Beslutning
1. **Kameraene står bare i databasen** (tabellen `cameras`), som kildene ([0016](0016-kildene-bare-i-databasen.md)):
   stasjon eller sted, navn, adresser, kreditering og takt. Nye kameraer legges inn der, ikke i koden.
2. **Lenke til kilden er standard** (`mode` `link`). Workeren henter aldri bildet, og siden viser bare en lenke til
   kildens side. Et kamera vises som bilde hos oss (`mode` `image`) bare når eieren har sagt ja, eller vilkårene for
   en åpen kilde tillater det, med kreditering når kilden krever det.
3. **Bildet går gjennom Workeren** når det vises, så siden bare laster fra egen opprinnelse og kilden aldri ser
   brukerens IP. Kilden spørres høyst én gang per halve oppdateringstakt, uansett hvor mange som ser.
4. **Ingen lagring som standard.** Bildene lagres ikke i databasen eller nettleseren, bare i Cloudflare-hurtiglageret i
   noen minutter. Tidslinja (`archive_h`, av som standard) tar vare på bildene i R2 i så mange timer, høyst 720 (30 dager, som personvernsiden lover), og
   sletter dem etterpå. Den slås bare på der eieren har sagt ja eller vilkårene for en åpen kilde tillater lagring.
   Lagrede bilder hentes bare bak innloggingen, med samme synlighet som kameraet. Jobben går gjennom kameraene på tur
   og feier hele `cam/` fra en lagret markør, og R2 sletter i tillegg alt under `cam/` etter 31 dager, så bildene
   forsvinner også når jobben svikter. Bilder eldre enn `archive_h` vises aldri, selv om de ikke er slettet ennå.
5. **Kameraet følger stasjonen** (`audience` `station`, standard): det vises bare for den som ser stasjonen, så et
   kamera ved en privat stasjon er like privat. `audience` `all` (alle innloggede) settes bare etter ja fra eieren.
   Kameraer fra en åpen kameraliste har ingen stasjon og er åpne. Samme regel gjelder lista, siste bilde og tidslinja.
6. **Diskret på siden:** en kameraknapp ved stjerna. Peking viser siste bilde, et trykk åpner bildene under raden, og
   stasjonssiden har dem åpne. Bildene lastes først når de vises, og vinden står alltid først.
   Det store bildet fyller skjermen så langt bildet tåler (høyst 1600 px bredt), og har stedet flere kameraer, byttes
   de med knapper for retningen over bildet. Tidspunktet i tidslinja beholdes ved bytte, så retningene kan sammenlignes.
7. **Åpne kameraer med posisjon** vises også ved stasjonene innenfor `near_m` meter (høyst 10 km). Nærheten avgjør bare hvor et
   kamera vises, aldri hvem som ser det. Ved en annen stasjon enn sin egen står kameraet som «I nærheten» med
   avstanden (feltet `near_m` i API-et), så det ikke ser ut som stasjonens eget. Innenfor 500 m regnes det som eget. Kameralister (GeoJSON) hentes automatisk
   med feltnavnene i oppsettet, så koden ikke kjenner kilden.

## Konsekvenser
- Uten ja fra eieren er kameraet bare en snarvei til kildens side.
- Bilder der folk kan kjennes igjen, bør ikke vises som bilde hos oss. Det vurderes per kamera før `mode` settes til
  `image`.
- Tidslinja koster lite: et bilde på ca. 190 kB hvert 30. minutt er ca. 9 MB per kamera per døgn, og ca. 270 MB per
  kamera med 30 dager i R2.
- 26.12.2026: lagringen hevet fra ett døgn til 30 dager for å kunne se tilbake over tid.
  Siden viser 24 t som standard, og 7 d og 30 d når bildene finnes.
- Senere kan tall regnet ut fra bildene (skydekke, sikt, om toppen er synlig) lagres per time ved siden av målingene
  og brukes i varslene. Da lagres tallene, ikke bildene, og bare for kameraer med lagring.

## Tillegg: vurdering av bildene med en bildemodell (prøve, 28.12.2026)

Kamerabildene kan vurderes av en bildemodell for å få tall om skyer, bølgeskyer og vinden på vannet ved siden av
målingene. Det gjøres bare når det er dagslys og vinden er innenfor grensene for flyging, og én gang midt på dagen, med et
tak per måned som reserveres før hvert kall. Eieren kan i tillegg kjøre en prøve på lagrede bilder uten grensene for
vær og dagslys, innenfor samme tak. Bildene sendes til tjenesten i oppsettet, men lagres ikke på nytt; bare svarene lagres. Personer,
kjøretøy og bygninger skal ikke beskrives. Tjenesten, modellen og grensene står i databasen, nøkkelen i en hemmelighet.
