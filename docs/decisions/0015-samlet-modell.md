# 0015: Vår egen modell, satt sammen av værmodellene etter hvor godt de har truffet

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Eieren vil ha «vår egen modell høstet av flere»: et varsel som bruker alle værmodellene vi henter, men stoler mest på
dem som har truffet best ved hvert sted. Varselmodulen (0011) lagrer allerede varslene slik de var før timen, og hvor
godt hver modell har truffet målingene (fc_verify). Men varslene var bare hentet fra desember, mens målingene i wx
stort sett er fra sommerhalvårene.

## Beslutning
1. Den samlede modellen heter «samlet» i kontrakten og regnes i varselmodulen (`fc/src/blend.js`). Hver modell får per
   sted og felt (vind, kast, temperatur, retning) en skjevhet og en vekt 1 / feilvarians, fra ledetid og årstid
   (sommer april–september, vinter) når det er nok timer, ellers samlet. Steder med få timer trekkes mot snittet for
   alle stedene. Uten data er den et vanlig snitt.
2. Framover lagres den som egen modell i `fc_day`, så den sjekkes mot målingene på samme måte som de andre. I varselet
   framover (`ahead`) regnes den for hver time.
3. Læring: før arkivet hentes bakover, hentes sommerhalvårene der wx har målinger (`TRAIN` i `fc/src/collect.js`), bare
   ledetid 1 og feltene som sjekkes, for stedene som har målinger der. Det koster en tredjedel av et vanlig kall.
4. Flere modeller kan være med i læringen og varselet framover. Hvilke står bare i databasen (modellene med `collect: false` i `fc_kv` «models»),
   ikke i repoet. En modell kilden avviser, tas ut av seg selv.
5. Testen bruker bare månedene før testperioden (`TEST_FROM`) til vektene, og sammenligner med hver modell, et vanlig
   snitt og den modellen som var best ved stedet i læringsmånedene. Resultatet står i `FcApi.blendEval()`.

## Konsekvenser
- Vektene blir først gode når læringsperiodene er hentet og sjekket (noen dager med dagens kvote).
- Flyværet (outlook) bruker fortsatt hver modell for seg, så uenigheten mellom modellene vises.
- Termikken kan bruke de samme vektene (`weightsFor`), uten at den regnes to steder.
- Værtype ut over årstid (for eksempel vindretning eller stabilitet) krever flere summer i `fc_verify` og er senere arbeid.
