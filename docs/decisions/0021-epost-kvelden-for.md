# 0021: E-post kvelden før når en favoritt kan passe, bare til eieren

- **Status:** Vedtatt (desember 2026, eieren: «Varsle når et favorittsted kan passe. Du får beskjed kvelden før»)

## Bakgrunn
«Kan det passe nå?» (beslutning 0020) svarer bare når noen åpner siden. Eieren vil få beskjed kvelden før i stedet for å
måtte sjekke. Været har én kanal ut fra før: e-post til eieren fra kontrollen av stasjonene (`src/notify.js`), sendt
gjennom e-postrutingen til sonen. Den kan bare sende til bekreftede mottakeradresser, og Konto lagrer ingen adresser.

## Beslutning
- Samme svar som «Kan det passe nå?», ingen ny regel: e-posten bruker raden kvelden før som treffsikkerheten lagrer
  (`fc_fit_log`, ledetid 1, `fc/src/fitlog.js`), gjennom `FcApi.favoritesFit`. Da varsler e-posten nøyaktig det som
  måles. Bare «kan passe» (minst tre timer på rad) i morgen tas med. «Kan være vanskelig» gir ingen e-post.
- Klokkeslett, vind og kast i e-posten kommer fra varselet Flyværet alt har lagret. Det hentes aldri nytt varsel for
  e-posten, fordi kvoten for varselet framover er delt med sidene og ble brukt opp 29.12.2026.
- Favorittene er favorittstasjonene i Været. Bare de som står ved et startsted med retninger i Flyværet, kan vurderes.
- Bare eieren, til `ALERT_TO`, som varslene om stasjonene. Av som standard, og slås på under Flyvær. Valget
  (`fitAlert`) og favorittene står i Konto og leses av jobben med `ACCOUNT.ownerPrefs` (Konto, beslutning 0004).
- Egen kjøring (37 over kl. 16–19 UTC), første forsøk kl. 18 norsk tid, siste kl. 20. Loggen fylles noen steder om
  gangen fra kl. 18, så mangler noen av favorittene, ventes det til neste time, og kl. 20 sendes det som finnes. Høyst
  én e-post per kveld, og ingen når ingenting kan passe.

## Konsekvenser
- Skal andre enn eieren få beskjed, trengs en ny kanal, trolig varsler i nettleseren (Web Push med eget abonnement per
  enhet). Det er ikke bygd, fordi bare eieren bruker Flyvær med favoritter nå.
- E-posten sier at den bygger på modeller og ikke er et klarsignal, som siden.
- Treffsikkerheten for «Kan det passe nå?» måles for seg, og e-posten følger regelen når den justeres.
