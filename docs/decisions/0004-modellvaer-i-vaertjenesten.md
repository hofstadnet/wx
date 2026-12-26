# 0004 Modellværet ligger i værtjenesten

Dato: 2026-12-25

## Bakgrunn

Flylogg hentet modellvær (en reanalyse fra arkivet til leverandøren av værmodellene) per rute på 0,1° og dag til turene, og lagret det i sin
egen database. Eieren vil ha flyturer og vær adskilt, med værtjenesten som eneste sted som henter og lagrer vær.

## Beslutning

- Værtjenesten eier modellværet: tabellene `model_days` og `model_need`, og jobben som henter køen én gang i timen
  (`src/model.js`).
- Flylogg sender bare ruter og datoer (`queueModelDays`) og leser med `modelDay` over service binding. Flylogg vet
  hvilke turer som trenger vær og hvem som får se det, og beholder den regelen og tellerne per bruker.
- Ut av tjenesten går dagen i datakontrakten (`schema/v1/model-day.json`), med UTC-tid og enheten i feltnavnet.
  Lagringen beholder det korte formatet fra Flylogg, så dagene kan flyttes som de er (`importModelDays`).
- Rutenettet og datoregelen (`cellOf`, `modelDate`) er de samme som i Flylogg, så begge regner ut den samme ruta.

## Følger

- Kvoten hos arkivet brukes bare herfra. `MODEL_CALLS` setter ned antallet kall per time ved behov.
- Flylogg må flytte de lagrede dagene én gang og så slutte å hente selv. Det skjer i en egen endring i Flylogg.
- Varslene og stasjonskontrollen flyttes på samme måte senere.
