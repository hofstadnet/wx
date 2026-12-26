# 0016: Alt i repoet er kildenøytralt, og kildene står bare i databasen

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Fra starten sto private stasjoner bare i databasen og hemmelighetene, mens åpne kilder (navn, adresser, vilkår og
kreditering) kunne stå i koden og dokumentasjonen. Eieren vil at det som ligger i GitHub, skal være agnostisk mot alle
kildene tjenesten henter fra, også de åpne, værmodellene og kartflisene. Repoet er offentlig, og navnene sier hvem vi
henter fra og hvordan.

## Beslutning
1. **Ingen kilder i repoet.** Kode, filnavn, kommentarer, tester, testdata, dokumentasjon, commits, PR-titler og
   -tekster nevner ingen kilder, leverandører av værmodeller eller kartfliser ved navn, adresse, vilkår eller id-format.
   Testene bruker oppdiktede kilder og adresser på `example.invalid`.
2. **Formatene er oppkalt etter formen på svaret** (`elements`, `measurements`, `xml-query` …), ikke etter hvem som
   leverer det. Det som er særegent for én kilde, står i adressen i `feeds` eller i oppsettet i databasen.
3. **Oppsettet ligger i D1:** kildene med navn, merke, gruppe og kreditering i `sources`; nøklene (vert og måte) i
   `auth_keys`, som API-et aldri skriver; automatisk innlegging, historikk, bakgrunnskart, reanalyse og høydemodell i
   `app_kv`; værmodellene i `fc_kv` i varselmodulen. Verdiene til nøklene ligger samlet i hemmeligheten `FEED_KEYS`.
   Uten oppsett hopper jobben over, og resten virker.
4. **Krediteringen vises i tjenesten** fra databasen (`/api/v1/sources`, `/api/v1/models`, `/api/v1/basemap` og
   `credit` på stasjonene), slik kildene krever.
5. **Kartflisene går gjennom Workeren**, så siden bare laster fra egen opprinnelse og ingen kartvert står i
   Content-Security-Policy.
6. **Sjekken** (`npm run check`) stopper navnene med en ordliste som bare ligger i hemmeligheten `SOURCE_TERMS` (lokalt
   `.source-terms`, utenfor git). Den sjekker filene, filnavnene og teksten i pull requesten, og viser bare fil og
   linje, aldri ordet. Uten lista (Dependabot) sjekkes bare adresser og id-er.

## Endring 26.12.2026
Eieren har snevret inn punkt 1: bare kildene vi henter fra uten åpent API (private stasjoner og sider uten API) skal
holdes ute av repoet. Åpne API-er, produsenter og leverandører kan nevnes, og tjenesten kan lenke til kildene. Resten
står ved lag: koden er fortsatt nøytral, oppsettet ligger i databasen, og ordlista i `SOURCE_TERMS` har bare kildene
som skal holdes ute.

## Konsekvenser
- En ny kilde legges inn i databasen uten kodeendring, så lenge formatet finnes ([docs/drift.md](../drift.md)).
- Den som leser koden, må se i databasen for å vite hvor dataene kommer fra.
- `station.source` og modell-id-ene i kontrakten er frie id-felt, ikke en liste i skjemaet.
- Eldre historikk (commits, sammenslåtte pull requests og grener) er ikke skrevet om. Det krever inngrep som ikke kan
  angres, og er eierens valg.
