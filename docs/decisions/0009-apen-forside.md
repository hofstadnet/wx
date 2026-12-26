# 0009: Åpen forside, innlogging bare foran API-et

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Access stod foran hele adressen, så den som ikke var logget inn, ble sendt rett til Google uten å se hva siden er.
Eieren vil ha en egen forside med innloggingsknapp, som i Flylogg (beslutning 0006 i Flylogg). Begge sidene skal
fortsatt kreve innlogging for alle data.

## Beslutning
1. Access står bare foran `/api/` (`infra/main.tf`). Forsiden, styringssiden og de statiske filene i `public/` er åpne.
2. `public/` har aldri målinger, stasjoner, stedsnavn eller kilder. Alt det kommer bare fra API-et, og Workeren sjekker
   JWT-en fra Access på hver forespørsel (`src/access.js`), uavhengig av hva Access står foran.
3. Uten innlogging viser siden forsiden. «Logg inn med Google» går til `/api/login`, der Access logger inn, og
   Workeren sender tilbake til `/` (eller `/?ingen-tilgang` uten tilgang). Omdirigeringen går bare til faste adresser.
4. Får siden 401 eller 403 fra API-et, slettes lagrede målinger i nettleseren og forsiden vises.

## Konsekvenser
- Nye filer i `public/` må ikke ha data. Styringssiden er et tomt skall til API-et svarer.
- Publiseringen finner Access-appen på `<adresse>/api` (godtar den gamle til infra har kjørt).
