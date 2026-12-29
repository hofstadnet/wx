# 0014: Dager som kan klaffe lærer av klubbturene i varselmodulen

- **Status:** Vedtatt (desember 2026), som prøve

## Bakgrunn
Eieren vil ha en tjeneste som sammenligner historikken med mønsteret i dagens varsler, og som sier fra om dager det
kan klaffe på de lokale startstedene. En prøve på Kråbøl (549 dager april–september 2024–2026, varselet fra en regional
værmodell kvelden før) skilte de gode dagene fra resten omtrent like godt hvert år (AUC 0,77–0,81 på sesonger modellen ikke
hadde sett), men sa nesten ingenting om hvilke av flydagene som ble best (AUC 0,57). De fleste dagene fløy ingen, så vi
vet ikke om de kunne ha klaffet.

## Beslutning
1. Modellen ligger i varselmodulen (`fc/src/klaff.js`), ikke i Flylogg: værlogikken holdes i værtjenesten.
2. Fasiten er et sammendrag per startsted og dag fra Flylogg: antall piloter, lengste tur og høyeste termikktopp.
   Ingen navn, pilot-id eller spor. Det kommer over service binding (`WxApi.importFlyDays`, videre til
   `FcApi.importFlyDays`). Eieren sa ja til det 25.12.2026, fordi data om klubbpiloter ellers bare er for eieren i
   Flylogg.
3. Svaret (`GET /api/v1/klaff`) er bare for eieren, og er ikke med i token-API-et eller MCP.
4. Været er en regional værmodell fra et åpent arkiv over kjøringene, kjøringen kl. 12 UTC dagen før, i ruta nærmest
   startstedet. Samme kilde og samme utregning brukes for historikken (fra 2020) og for de neste dagene. Repoet er
   nøytralt overfor kilden: adresse, filnavn, projeksjon og kreditering står i databasen (`fc_kv` «klaff:source»). Når termikken fra trykkflatene
   (beslutning 0013) har lang nok historikk, kan den bytte ut utregningen her.
5. En god dag er minst én tur på 15 km, eller en termikktopp minst 800 m over startstedet. En dag ingen fløy, telles
   som «ikke god» i læringen, men vises aldri som en dårlig dag.
6. Logistisk regresjon per sted, fordi den er enkel å forklare (feltene som trakk mest vises). Den læres først når det
   finnes minst 15 gode dager i minst to sesonger. Hvor godt den treffer, måles alltid på sesonger den ikke har lært av,
   og poenget dagen før lagres, så det kan sammenlignes med det som ble fløyet.
7. Visningen sier at det er en prøve, hvor ofte dager med så høye poeng ble gode, og at en dag ingen fløy er ukjent.

## Følger
- Flere steder kommer når sporanalysen i Flylogg er ferdig. Steder med få gode dager får ingen poeng.
- Historikken fylles 20 dager per time og sted fra arkivet (40 kall), omtrent tre døgn per sted fra 2020. Hentingen stopper etter fem minutter i hver kjøring (endret 29.12.2026).
