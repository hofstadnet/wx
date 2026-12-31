# 0022: Varsler i nettleseren kvelden før, uten innhold i selve varselet

- **Status:** Vedtatt (desember 2026, eieren sa ja til varsler i nettleseren så også andre piloter kan få beskjed)

## Bakgrunn
E-posten kvelden før (beslutning 0021) kan bare gå til eieren. Andre piloter skal også kunne få beskjed når en av
favorittene deres kan passe i morgen, uten at Været lagrer e-postadresser.

## Beslutning
- Web Push med VAPID. Alle med tilgang til Været kan slå det på under Flyvær. Hver enhet abonnerer for seg.
- Varselet har ikke noe innhold. Push-tjenesten i nettleseren (Google, Mozilla, Apple, Microsoft) får et tomt varsel,
  og service workeren henter teksten fra `/api/push/melding` med innloggingen. Da går ingenting om stedene eller
  personen gjennom push-tjenesten, og innholdet trenger ingen kryptering. Er innloggingen gått ut, vises en nøytral
  tekst.
- Valget (`fitAlert`) og favorittene står i Konto. Jobben henter dem med `ACCOUNT.prefsWith` (Konto, beslutning 0005),
  uten adresser eller navn, side for side til lista er slutt. Høyst 40 personer behandles per kjøring (kl. 18, 19 og
  20); resten står som ventende (`left` i jobben) og tas neste time. Abonnementene (`push_subs`) har Konto-id-en og adressen hos push-tjenesten, ingenting annet.
- Bare adresser hos de kjente push-tjenestene godtas, så Workeren aldri kan brukes til å sende til en annen adresse.
- Nøkkelparet lager Workeren selv og legger i `app_kv` `notify:vapid`, utenfor sikkerhetskopien. Lages et nytt, abonnerer
  siden på nytt ved neste besøk. Ingen hemmelighet trengs i GitHub.
- Samme svar og samme tid som e-posten: raden kvelden før i treffsikkerheten, kl. 18–20 norsk tid, høyst ett varsel per
  person og kveld (`fit_notices`). Et varsel telles som sendt bare når push-tjenesten har tatt imot på minst én enhet
  (`fit_notices.pushed` er antallet). Feilet alle, prøves det igjen neste time, høyst til kl. 20.
- Teksten sier dagen med dato («i morgen, fredag 1. januar»), regnet når service workeren henter den, så et varsel som
  vises etter midnatt, sier «i dag» og ikke «i morgen».
- Egne grenser (31.12.2026): piloten kan sette høyeste vind (2–5 m/s) og høyeste kast (4–9 m/s) i samme valg
  (`wx.fitAlert` `{ on, wind, gust }`). De gjør bare varselet strengere enn regelen for «Kan det passe nå?»: timene må
  både kunne passe og ha vind (median av modellene) og kast (den høyeste) innenfor, minst tre timer på rad. Mangler
  timene i det lagrede varselet, kan grensene ikke sjekkes, og stedet tas ikke med. Løsere grenser enn regelen godtas
  ikke, fordi regelen er den som er prøvd mot flydagene. Gjelder både varselet og e-posten, og e-posten sier grensene.

## Konsekvenser
- iPhone og iPad viser bare varsler når Været er lagt på Hjem-skjermen (manifest.webmanifest) og åpnet derfra. Siden
  sier det når nettleseren ikke kan.
- Personvernsiden nevner abonnementene og at varslene går gjennom push-tjenesten til nettleseren, uten innhold.
