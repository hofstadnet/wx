# 0024: Svak vind fra en annen kant enn startretningene teller halvt, prøvd time for time mot turene

- **Status:** Foreslått (31.12.2026). Regelen blir mindre streng, så den tas i bruk først når eieren har valgt det.

## Bakgrunn
Flyvær og «Kan det passe nå?» bruker samme regel per time (`hourFit` i `fc/src/outlook.js`, beslutning 0011 og 0020).
Prøven i 0020 brukte dagsverdier og to startsteder. Nå finnes varselarkivet time for time (ledetid ett døgn) for
sommerhalvårene 2024–2026, og den ble prøvd mot klubbturene med starttidspunkt, uten navn.

Grunnlag: 22 startsteder med minst 10 flydager som har et punkt i arkivet innen 10 km (samme grense som for egne
startsteder), 10 152 stedsdager april–september, 2 240 av dem fløyet, 830 med minst fem turer. Seks modeller (den
ene uten kast i arkivet er tatt ut), med rettingen for kjent feil som i drift. Startretningene er sektorene fra
Flylogg der stedet har dem, ellers retningene i klubbsporene (minst 4 % av startene, gul under 10 %).

At ingen fløy en dag, sier ikke at været var dårlig. Derfor er målet hvor ofte fløyne dager fikk «passer trolig ikke»,
og hvor stor andel av dagene med hvert svar som ble fløyet. Som kontroll er den målte vinden på stasjonen talt i
timene som fikk «kan passe» eller «kan være vanskelig».

## Funn
- Grensene for vind, kast, nedbør og skybase stoppet nesten aldri en time det faktisk ble startet i. Av 3 127 starter
  i timer som fikk «passer trolig ikke», var retningen grunnen for 2 943 (94 %), nedbør for 71, kast for 48 og
  skybase for 28. Å endre vindgrensen (5, 7 eller 8 m/s) endret nesten ingenting.
- 24 % av de fløyne dagene og 16,5 % av dagene med minst fem turer fikk «passer trolig ikke», nesten alle for retningen.
  De fleste av dem hadde svak vind i varselet. I svak vind er retningen i modellene usikker, og vinden ved starten er
  ofte styrt av sola og terrenget.
- Strengere grenser for kast (7/9), spenn (5), nedbør (0,1 mm) eller skybase (300 m) skilte ikke bedre: andelen fløyne
  av dagene som kan passe, økte med høyst ett prosentpoeng, mens flere fløyne dager fikk nei.

| Variant | Dager «kan passe» | Av dem fløyet | Fløyne dager med «passer trolig ikke» | Dager med minst 5 turer med «passer trolig ikke» | Starter i timer med «passer trolig ikke» | Målt vind over 6 m/s i timer som kan passe |
|---|---|---|---|---|---|---|
| Som nå | 861 | 57,5 % | 537 av 2 240 (24 %) | 137 av 830 (16,5 %) | 42 % | 0 av 3 284 |
| **Svak vind (høyst 2 m/s) fra feil kant teller halvt** | 1 090 | 55,4 % | 217 (9,7 %) | 31 (3,7 %) | 16,5 % | 0 av 4 707 |
| Det samme til og med 3 m/s | 1 197 | 54,4 % | 134 (6,0 %) | 16 (1,9 %) | 6,3 % | 0 av 5 214 |
| Svak vind fra feil kant teller helt | 2 592 | 45,9 % | 125 (5,6 %) | 13 (1,6 %) | 9,2 % | 0 av 12 794 |

Målt kast over 10 m/s i timene som kan passe: 3 av 3 223 som nå, 3 av 4 644 med forslaget. Ved Sollifjellet og Heia,
der sektorene kommer fra Flylogg og ikke fra sporene, sa regelen nei på 3 av 104 flydager allerede, og forslaget endrer
ingen av dem. Ved Kilhusåsen går nei-dagene fra 10 til 3 av 21.

## Beslutning
1. Vind fra en annen kant enn sektorene teller halvt, som gul sektor, når snittvinden er høyst `LIMITS.LIGHT_MS`
   (2 m/s) i modellen. Retningen står som grunn. En time med bare slike svar blir «kan være vanskelig», aldri «kan passe».
2. Over 2 m/s fra feil kant stopper som før. Alle de andre grensene gjelder som før, og rettingen for kjent feil gjør
   fortsatt bare varselet strengere: blir vinden over 2 m/s med rettingen, stopper timen.
3. 2 m/s og ikke 3: med 3 blir enda færre flydager feil, men regelen godtar da vind fra feil kant som mange piloter ikke
   vil starte i. Med 2 er endringen liten der regelen allerede traff (Sollifjellet, Heia).
4. Personlige grenser i varslene (`fitAlert`) kan fortsatt bare gjøre svaret strengere, og bruker timene som kan passe.

## Forbehold
- Varselet er hentet for stasjonspunktet nærmest startstedet (opptil 10 km), ikke selve starten. I Voss og Sundvollen
  ligger punktet nede i dalen, der retningen i modellene følger dalen. Det trekker antall nei for retning opp.
- Der sektorene kommer fra sporene, er de laget av de samme turene som de prøves mot.
- Bare starter mellom kl. 09 og 18 er talt time for time. Kveldsturer teller bare per dag.
- Prøven gjelder sommerhalvåret. Vinteren og mørketida er ikke prøvd.
