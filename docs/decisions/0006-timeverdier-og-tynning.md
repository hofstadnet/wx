# 0006: Timeverdier for alltid, målingene i 30 dager

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Tjenesten skal både vise været nå med finest mulig oppløsning og være et grunnlag for å sammenligne termikk med
turene over mange år. Med hundrevis av stasjoner og målinger hvert minutt til hvert tiende vokser databasen for fort
om alt beholdes. Sammenligningen med turene trenger bare timeverdier.

## Beslutning
1. **Målingene (`obs`) beholdes i 30 dager.** Hver time bygges timeverdien i `obs_hour` med de samme reglene som
   værtjenestene bruker for timeverdier: middel, høyeste kast, laveste vind, vektormiddel for retning, sum av nedbør og
   siste snødybde. Nedbøren som summeres, er nedbør siden forrige måling (`precip_mm`). Kilder som bare gir nedbøren
   den siste timen (`precip_1h_mm`), summeres ikke: timen får den siste målingen i de siste ti minuttene, ellers er
   den ukjent (lagt til 28.12.2026, etter at samme nedbør ble telt flere ganger). Timene som alt var
   lagret, rettes én gang av jobben `precip-fix` (`precipFixJob` i `src/history.js`), ett døgn per time så langt
   målingene finnes; eldre timer for de stasjonene får ukjent nedbør.
2. **Timeverdiene beholdes for alltid.** Målinger eldre enn 30 dager slettes bare når timen deres finnes.
3. **Historikk bakover** hentes fra den åpne kilden med mange stasjoner som timeverdier for sesongene april–september fra 2016, nyeste først, og
   legges rett i `obs_hour`. Feil prøves fem ganger.
   For lokale stasjoner med egen kilde og nøkkel hentes timesnitt fra historikken hos kilden, fire dager per kall og
   ett kall hvert femte minutt, fra så langt tilbake som kilden gir (køen starter 400 dager tilbake og hopper fram til grensen) (`archiveBackfillJob`).
   Hvilke kilder, står i `app_kv` `backfill`.
4. Timeverdiene er en egen del av datakontrakten (`schema/v1/observation-hour.json`), med `GET /api/v1/stations/{id}/hours`
   og RPC `hours` og `stationsNear`.

## Konsekvenser
- Databasen vokser med omtrent én rad per stasjon og time, rundt 9 000 i året per stasjon.
- Finere oppløsning enn en time finnes bare for de siste 30 dagene.
