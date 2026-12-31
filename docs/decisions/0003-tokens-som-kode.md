# 0003: Tokenene som kode

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Actions trenger fem tokens i Cloudflare (lese og endre med OpenTofu, lese og skrive state, publisere). Laget for hånd
må de kopieres inn i GitHub én og én, rettighetene kan bli feil, og ingen ser når de går ut. Eieren vil at det som
trengs, gjøres maskinelt og ligger som kode.

## Beslutning
1. **Tokenene beskrives i `infra/tokens.json`:** navn, rettigheter, levetid og hvilke hemmeligheter i hvilke miljøer.
   Testene sjekker fila.
2. **`scripts/setup.ps1` lager dem med Cloudflare-API-et** og legger verdiene rett i GitHub. Verdiene vises aldri og
   lagres ikke på PC-en.
3. **Kjøres lokalt av eieren**, ikke i Actions. Å lage tokens krever et token som kan lage tokens, og det skal ikke
   ligge i GitHub. Eieren lager bare et oppstartstoken med kort levetid.
4. **Ikke OpenTofu her.** Første forsøk var en egen stack med `cloudflare_account_token`, men programkontrollen i
   Windows stoppet programtilleggene. PowerShell og API-et trenger ingenting ekstra.
5. **Bytte:** `setup.ps1 -Replace` sletter tokenene med samme navn og lager nye.

## Følger
- Ingen verdier limes inn eller vises, og rettighetene er like hver gang.
- Uten state ser ikke skriptet om rettighetene i Cloudflare er endret for hånd. `-Replace` setter dem tilbake.
- Eieren må kjøre skriptet før tokenene går ut.

## Endret 31.12.2026
Lista og byggingen er flyttet til fornyeren (hofstadnet/token-rotator). `infra/tokens.json` og tokendelen av
`setup.ps1` er tatt bort, fordi de hadde andre og bredere rettigheter (Workers Scripts Write, D1 Write) enn lista
fornyeren bruker, så et nytt oppsett kunne gjøre om innsnevringen. Nå er `tokens.json` i token-rotator eneste liste:
fornyeren lager og fornyer tokenene, og `scripts/tokens.mjs` der lager dem for hånd fra samme liste med de samme
sjekkene. Punkt 1, 2 og 5 over gjelder ikke lenger. Punkt 3 gjelder fortsatt: tokenet som lager tokens, ligger ikke i
GitHub.
