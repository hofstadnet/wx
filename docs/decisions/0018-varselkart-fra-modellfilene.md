# 0018: Varselkart fra modellfilene, laget av oss

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Varselkartet på kartet (`src/fields.js`) kommer fra en åpen karttjeneste for én modell. Eieren vil kunne bytte modell
og se hele området for de andre modellene også, for å planlegge ruter over store områder. Nesten ingen åpne
karttjenester gir de andre modellene med egne fargeskalaer, og å hente punktvarsler for et helt rutenett ville bruke
opp kvoten for punktvarslene (`fc/src/collect.js`). Modellfilene (GRIB2) er derimot åpne for flere modeller, og
Norden er et lite utsnitt av dem.

## Beslutning
1. **Varselmodulen leser modellfilene selv** (`fc/src/grib.js`), uten avhengigheter: regulært gitter med enkel
   pakking eller CCSDS/AEC-pakking. Leseren er prøvd mot referanseprogramvaren med ekte filer og testes med oppdiktede
   filer i `tests/unit/fixtures/`.
2. **Hvilke modeller og filer står bare i databasen** (`fc_kv` `grid:sources`), som de andre kildene
   ([0016](0016-kildene-bare-i-databasen.md)). Nye modeller legges inn der, ikke i koden.
3. **Et lite rutenett per time:** jobben (`fc/src/gridmaps.js`, hvert 10. minutt) klipper ut Norden (54–72° N, 0–35° Ø,
   0,25°), regner om til vind, kast, temperatur, skydekke, nedbør og vindretning (fra 31.12.2026, sist i fila, så eldre filer leses som før) per time, og pakker hvert felt i én byte per rute.
   Ett steg er rundt 50 kB i bøtta til wx under `grid/`. Høyst tre steg per modell hver gang, så en kjøring er ferdig
   etter en til to timer. Manifestet byttes først når alle stegene er laget, og forrige kjøring slettes da.
4. **Siden farger kartet selv** med fargeskalaen til varselkartet fra karttjenesten (`scale` og `legend` i `app_kv`
   `fields`), så modellene kan sammenlignes direkte. Velger man en modell uten kart, vises kartet fra karttjenesten med
   beskjed om hvilken modell det er.
5. **Nivåene gjelder** ([src/levels.js](../../src/levels.js)): timer etter grensen tas bort fra lista og gir 404.

## Konsekvenser
- Ingen kostnad i kvoten for punktvarsler. Nettverk: noen MB per steg fra modellfilene, mest for filer som hentes i
  biter fra en global fil.
- Rutenettet er grovt (0,25°, rundt 25 km), og noen modeller har kart hver 3. time. Siden sier fra når kartet er for
  en nærliggende time.
- Nedbør summert siden start blir timeverdier ut fra forrige steg. Kast mangler i første steg for noen modeller.
- Ikke valgt: å lage bildefliser på serveren (flere filer og mer lagring, og fargene ville ligge fast), og en egen
  jobb utenfor Cloudflare (trenger nye nøkler for å skrive til R2).
