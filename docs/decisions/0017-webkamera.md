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
4. **Ingen lagring.** Bildene lagres ikke i databasen, R2 eller nettleseren, bare i Cloudflare-hurtiglageret i noen
   minutter. Å samle bilder over tid krever en egen beslutning.
5. **Kameraet følger stasjonen:** det vises bare for den som ser stasjonen, så et kamera ved en privat stasjon er
   like privat.
6. **Diskret på siden:** en kameraknapp ved stjerna. Peking viser siste bilde, et trykk åpner bildene under raden, og
   stasjonssiden har dem åpne. Bildene lastes først når de vises, og vinden står alltid først.
7. **Kameraer med posisjon** vises ved stasjonene innenfor `near_m` meter. Kameralister (GeoJSON) hentes automatisk
   med feltnavnene i oppsettet, så koden ikke kjenner kilden.

## Konsekvenser
- Uten ja fra eieren er kameraet bare en snarvei til kildens side.
- Bilder der folk kan kjennes igjen, bør ikke vises som bilde hos oss. Det vurderes per kamera før `mode` settes til
  `image`.
