# 0008: Målt temperaturfall regnes ut i værtjenesten

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Flylogg hadde en kontroll av termikkvarselet som hentet temperaturer fra to offisielle stasjoner nær stedet og regnet ut
temperaturfallet (beslutning 0024 i Flylogg). Nå som alle stasjonene og målingene ligger i værtjenesten, skal ikke
Flylogg hente værdata selv.

## Beslutning
1. Værtjenesten regner ut målt temperaturfall nær et punkt (`src/lapse.js`), med RPC `lapse(lat, lon, at)` og
   `GET /api/v1/lapse`. Utvalget av stasjonspar er det samme som før: laveste og høyeste stasjon innen 40 km, minst
   400 m fra hverandre i høyde.
2. Alle stasjonene i wx brukes (offisielle, lokale og andre), også bakover i tid fra timeverdiene, så samme kontroll kan
   brukes mot gamle turer.
3. Sammenligningen med fallet i varselet blir i Flylogg, der varselet ligger.
4. Stasjoner uten temperaturmåler som sender 0,0, merkes av kontrollen (`stations.no_temp`), og 0 lagres som
   manglende, så de ikke gir falske temperaturfall eller falske varsler om kulde.

## Konsekvenser
- Flylogg trenger ikke egne nøkler eller kall til kildene for kontrollen.
- Stasjoner bare for eieren er aldri med i RPC-en.
