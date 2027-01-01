# Sikkerhet

## Rapportere et sikkerhetsproblem

Ikke opprett en offentlig issue. Bruk **Report a vulnerability** under fanen **Security** i dette repoet, så bare
vedlikeholderne ser rapporten. Beskriv hva du fant, hvordan det kan gjenskapes, og hva det påvirker. Vi svarer så
fort vi kan, men dette er et personlig prosjekt.

Rapporten kan skrives på norsk eller engelsk.

## Dette er på plass

- Alle endringer på `main` går via pull request (regelsettet «Main protection»). Force push og sletting av `main` er
  blokkert.
- Påkrevde sjekker: `dependency-review` (ingen avhengigheter med kjente sårbarheter) og `workflow-security` (zizmor),
  pluss kodeskanning med CodeQL (high eller høyere stopper merge).
- Actions er låst til commit-SHA (påkrevd i organisasjonen) og oppdateres månedlig av Dependabot, med en ventetid på
  7 dager (30 for hovedversjoner). Patch- og minor-oppdateringer av Actions merges automatisk når alle påkrevde
  sjekker er grønne (`dependabot-automerge.yml`). Andre oppdateringer merges for hånd.
- `npm install` velger bare versjoner som har vært ute i minst 7 dager, også for underavhengigheter
  (`min-release-age` i `.npmrc`, fra npm 11.10). Sikkerhetsoppdateringer fra Dependabot venter ikke. Haster en
  rettelse som legges inn for hånd, unntas bare den pakken, med `--min-release-age-exclude=<pakke>` (fra npm 11.17).
- `overrides` i `package.json` løfter `ws` i `miniflare` (via `wrangler`), som selv krever en eldre versjon. Den
  står som minsteversjon (`^`), så låsefilen kan løftes videre uten at den endres. Overstyringen fjernes når
  `miniflare` selv krever minst den versjonen.
- Arbeidsflyter har bare lesetilgang som standard, og jobber ber om mer bare når de trenger det.
  `persist-credentials: false` på hver checkout.
- Ingen arbeidsflyt bruker `pull_request_target`, som GitHub blokkerer i offentlige repoer. Automatisk merge av
  Dependabot kjører på `pull_request`.
- Hemmeligheter ligger i GitHub-miljøer som bare tillater `main`, aldri i koden. `.gitignore` blokkerer `.env` og
  nøkkelfiler.
- Secret scanning med push protection, Dependabot-varsler og sikkerhetsoppdateringer er slått på (organisasjonens
  oppsett for kodesikkerhet), og private sårbarhetsrapporter er slått på. Innstillingene ligger i
  [hofstadnet/operations](https://github.com/hofstadnet/operations) (`github.json`) og sjekkes hver uke.


