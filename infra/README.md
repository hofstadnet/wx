# Infrastruktur (OpenTofu)

Cloudflare-ressursene til værtjenesten som kode: D1-databasene `wx` og `wx-fc` (varselmodulen, beslutning 0011), R2-bøtta `wx-raw` (rådata, slettes etter
`raw_days`), Access-appen foran `/api/` (forsiden er åpen, beslutning 0009) og unntaket for API-et og MCP med token
(`/api/token/` og `/api/mcp`, beslutning 0010). Workeren og domenet publiseres av jobben `deploy` i
[ci.yml](../.github/workflows/ci.yml).

## Valg

- **Samme oppsett som flights:** OpenTofu, provideren låst i `versions.tf`, state kryptert i R2-bøtta fra
  `TOFU_STATE_BUCKET` under nøkkelen `wx/terraform.tfstate`.
- **Ingen oppsett for nettstedet i repoet.** Konto, adresse, Access-team, Google-innloggingen og bøtta for state er
  repovariabler (`CLOUDFLARE_ACCOUNT_ID`, `WX_HOSTNAME`, `ACCESS_TEAM_DOMAIN`, `GOOGLE_IDP_ID`, `TOFU_STATE_BUCKET`),
  satt fra `github.json` i hofstadnet/operations eller av `scripts/setup.ps1`.
- **Google-innloggingen eies av infra/ i flights.** Her brukes bare id-en (`google_idp_id`). Appen ligger i samme
  Access-team, så én innlogging gjelder både Flylogg og værtjenesten.
- **Ingen hemmeligheter i repoet.** Passfrasen kommer fra GitHub-miljøene som `TF_VAR_state_passphrase`.

## Flyt

[infra.yml](../.github/workflows/infra.yml): `check` på alle endringer, `plan` på `main`, `apply` etter godkjenning i
miljøet `cloudflare`, og `drift` hver mandag. `plan` og `apply` kjører bare når repovariabelen `TOFU_ENABLED` er `true`.

Etter apply starter jobben publiseringen i `ci.yml`. Den finner id-en til databasen og `aud` til Access-appen selv
med lesetokenet, så ingenting må limes inn i `wrangler.jsonc` eller i miljøene.

## Utenfor koden (gjøres én gang)

Kjør oppsettskriptet på PC-en. Det lager miljøene, passfrasen og variabelen, og spør om hver hemmelighet som mangler,
uten å vise eller lagre dem. Det kan kjøres på nytt.

```
gh auth login
pwsh -File scripts/setup.ps1
```

### Tokenene som kode (`tokens.json`)

Tokenene Actions bruker, står i [tokens.json](tokens.json): navn, rettigheter, levetid og hvilke hemmeligheter de
legges i. `setup.ps1` lager dem med Cloudflare-API-et og legger verdiene rett i miljøene. Ingen ser dem, og ingen
limer dem inn. Det kjøres lokalt av eieren, ikke i Actions, fordi det trenger et token som kan lage tokens, og uten
OpenTofu, fordi programkontrollen i Windows stopper programtilleggene ([beslutning 0003](../docs/decisions/0003-tokens-som-kode.md)).

Det eneste du lager for hånd, er oppstartstokenet `wx-bootstrap` (Manage Account → Account API Tokens → Create Token →
Custom token, utløp 1 dag): *Account API Tokens: Edit* for kontoen og *Zone: Read*. Det lagres ikke, og kan slettes
etterpå.

| Token | Rettigheter | Hemmelighet | Miljø |
|---|---|---|---|
| `wx-tofu-read` | Access: Apps and Policies, D1, Workers R2 Storage (Read) | `CLOUDFLARE_API_TOKEN_READ` | tofu-plan, production |
| `wx-tofu` | Det samme med Write | `CLOUDFLARE_API_TOKEN` | cloudflare |
| `wx-tofu-state-read` | Workers R2 Storage Bucket Item Read, bare bøtta for state | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | tofu-plan |
| `wx-tofu-state` | Workers R2 Storage Bucket Item Write, bare bøtta for state | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | cloudflare |
| `wx-deploy` | Individual Workers Editor bare for Workerne `wx` og `wx-fc` | `CLOUDFLARE_DEPLOY_TOKEN` | production |

Tokenene fornyes av fornyeren (hofstadnet/token-rotator), og rettighetene står i `tokens.json` der. `wx-tofu` har
bare D1 Read: en ny database lages fra PC-en. Publiseringen oppdaterer ikke adressen (custom domain), som er satt opp
fra før. Ny eller endret adresse: `npx wrangler deploy` fra PC-en med et token som har Workers Scripts Write for kontoen
og Workers Routes Write for sonen, og som slettes etterpå.

Ingen av tokenene har tilgang til innloggingen (Access: Identity Providers). Den deles med de andre sidene, og wx peker
bare på den med `GOOGLE_IDP_ID`.

R2-nøklene er id-en til tokenet og SHA-256 av verdien. Tokenene for OpenTofu og state varer i ett år, publiseringen
i et halvt (`days`). Før de går ut: `pwsh -File scripts/setup.ps1 -Replace`. Da slettes de gamle, nye lages, og
hemmelighetene oppdateres. `npm run test:unit` sjekker fila.

De andre hemmelighetene spør skriptet om:

| Navn | Miljø | Hva |
|---|---|---|
| `TOFU_STATE_PASSPHRASE` | tofu-plan, cloudflare | Lages av skriptet. Lagre den i passordbehandleren |
| `OWNER_EMAIL` | production | Eieren |
| `USER_AGENT` | production | Navnet hentingen oppgir, med kontaktadresse |
| `FEED_KEYS` | production | Valgfri: nøklene til kildene som JSON (navn → verdi). Navnene og vertene står i `auth_keys` i databasen |

`ALLOWED_USERS` brukes ikke lenger: tilgangen avgjøres bare i Konto. Finnes den fortsatt i miljøet `production` eller i
Workeren, kan eieren slette den (`npx wrangler secret delete ALLOWED_USERS` og i GitHub).

Repovariablene (`TOFU_ENABLED=true` og de fem over) settes av skriptet hvis de mangler. Godkjenningen av apply gjør du selv i Actions.

Miljøer i private repoer krever en betalt GitHub-plan. På GitHub Free tilbyr skriptet å gjøre repoet offentlig, som
er trygt fordi kildene ikke ligger i repoet.

## Flytte repoet til et nytt repo

Skal repoet få ny historikk, flyttes det med `scripts/move-repo.mjs` i hofstadnet/operations (`docs/move-repo.md` der).
Arbeidsflyten Flytting ([flytting.yml](../.github/workflows/flytting.yml), koden i `scripts/flytting/`) brukes bare
da: skriptet starter den, og den krypterer hemmelighetene i hvert miljø med nøklene til det nye repoet, så ingen
verdier må skrives inn på nytt. Den krever godkjenning i miljøet `flytting`, og loggen viser bare navnene. Navnene i
den holdes like med miljøene i `github.json` i operations. Mangler `ALERT_FROM`, lages den av `WX_HOSTNAME` som i
utrullingen.
