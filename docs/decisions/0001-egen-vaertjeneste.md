# 0001: Egen værtjeneste med kildene i databasen

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Været lå i Flylogg: modellvær per rute og dag, lagrede varsler og stasjonsmålinger. Eieren vil ha turer og vær
adskilt, en robust og modulær tjeneste, og et eget sted for værhistorikk. Noen kilder er private stasjoner som ikke
skal kunne leses ut av repoet.

## Beslutning
1. **Eget repo og egen Worker på egen adresse**, med egen D1-database (`wx`) og egen R2-bøtte for rådata (`wx-raw`).
2. **Fire deler:** innsamleren henter (den eneste som snakker med kildene), lageret har rådata urørt og målingene i
   felles format, API-et er det eneste som leser databasen, og siden viser bare det API-et gir.
3. **Kildene ligger i databasen**, ikke i koden. Koden kjenner bare filformatene. Eieren legger inn kilder på siden.
   `npm run check` stopper adresser som ikke er på listen over åpne kilder.
4. **Flylogg henter vær over service binding** (RPC, entrypoint `WxApi`), uten offentlig adresse eller token. Flylogg
   avgjør fortsatt hvem som får se været for en tur.
5. **Samme innlogging:** Access foran hele adressen, i samme team og med samme Google-innlogging som Flylogg. Én
   innlogging gjelder begge. Workeren sjekker JWT-en selv og spør Flylogg om tilgangen, så det finnes én tilgangsliste.

## Konsekvenser
- Modellværet, varslene og de åpne stasjonene flyttes hit fra Flylogg i egne pull requests.
- Turer og vær kan ikke slås sammen i én SQL-spørring. Flylogg sender ruter og dager og spør per rute og dag.
- Cloudflare legger alltid på hodet `CF-Worker` med sonen, så kildene ser hvilket domene hentingen kommer fra.
- Repoet har bare kode: konto, adresse og innlogging er repovariabler, og kilder og stasjoner ligger i databasen.

## Alternativer som ble vurdert
- **Beholde været i Flylogg med egen database:** mindre arbeid, men blander værlogikk inn i Flylogg-Workeren, og
  værsiden måtte ligge der.
- **Offentlig API med token mellom tjenestene:** unødvendig når begge er i samme Cloudflare-konto.
- **Kildene i en hemmelighet (JSON):** skjuler adressene like godt, men må publiseres på nytt for hver endring og kan
  ikke vise status per kilde.
