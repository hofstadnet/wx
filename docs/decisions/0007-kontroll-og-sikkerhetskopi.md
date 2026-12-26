# 0007: Kontroll av stasjonene og ukentlig sikkerhetskopi

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Med mange stasjoner fra flere kilder vil noen alltid stå stille, ise ned eller gå tom for batteri, og eieren skal se
det uten å lete. Målingene og timeverdiene bygger et grunnlag over mange år, så de må kunne gjenopprettes.

## Beslutning
1. **Kontrollen** (`src/health.js`) går én gang i timen og setter et fast varsel på stasjonen (`alert`): ingen nye
   målinger på lenge, fastlåst vindmåler (samme vind i seks timer mens stasjoner innen 30 km har vind), mulig ising
   (skålkors under halvparten av ultralyd på samme sted i kulde) og lavt batteri (under 90 % av vanlig nivå).
   `/api/admin/health` gir hele oversikten til eieren.
2. **Sikkerhetskopi** til en egen R2-bøtte (`wx-backup`, låst i 30 dager, slettes av R2 etter 36) én gang i uka, laget i biter over flere kjøringer, med alle tabellene som gzip-komprimerte
   JSON-linjer og et manifest. D1, bøtta for rådata og bøtta for kopier har `prevent_destroy`. Time Travel i D1 dekker de siste 30 dagene i tillegg.
3. `restore()` leser en kopi tilbake, og en test gjør det hver gang testene kjører.
4. **Kopi utenfor Cloudflare** (desember 2026): hver hele ukekopi kopieres, kryptert med en nøkkel bare eieren har, til
   en bøtte hos en annen leverandør, låst i 30 dager og slettet etter 40 (hofstadnet/operations beslutning 0003 og
   `docs/offsite.md`). Rådataene i `wx-raw` og varselarkivet er ikke med ennå.

## Konsekvenser
- Varslene er faste tekster, så verken adresser eller innhold fra kildene havner i databasen eller loggen.
- Varsel på e-post eller push er ikke med. Det kan bygges på `/api/admin/health`.
