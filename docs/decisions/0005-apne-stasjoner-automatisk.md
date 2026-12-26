# 0005: Åpne stasjoner legges inn automatisk

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Eieren vil ha med så mange stasjoner som mulig, både for å se været nå og som grunnlag for å sammenligne termikk med
turene. Å legge inn hver stasjon for hånd skalerer ikke, og stasjoner hos den nasjonale værtjenesten kommer og går. Stasjonene skal ikke stå
i repoet.

## Beslutning
1. **Områdene står i databasen** (tabellen `areas`: punkt og radius), ikke i koden.
2. **En jobb hvert femte minutt** tar ett område som ikke er sjekket den siste uka, og spør en åpen kilde med mange stasjoner om stasjonene i nærheten
   (`/sources/`) og om hvilke som måler vind nå (`/observations/availableTimeSeries/`). Den fineste oppløsningen brukes
   (PT10M foran PT1H).
3. Nye stasjoner legges inn med `source_ref` `elements:<id>`, synlige for alle med tilgang. Stasjoner der eieren passer
   med `road_holder` i oppsettet, blir veistasjoner (`kind` `road`, `site` `road`), så de kan sorteres ut.
4. **Én kilde per oppløsning og høyst 40 stasjoner**, med `referencetime=latest`. Det holder kallene mot kilden få, og
   den lærte takten (beslutning 0002) gjelder hver kilde.
5. En stasjon som har fått en egen kilde, er ikke med i fellesskallene.

## Konsekvenser
- Et nytt område gir stasjoner etter høyst 20 minutter, uten kodeendring.
- Eieren kan rette navn, beliggenhet og synlighet på styringssiden. Posisjon og høyde følger kilden.
- Hvilken kilde det er (adresse, nøkkel, prefiks), står bare i `app_kv` `discover` (beslutning 0016).
- Nedlagte stasjoner blir liggende med historikken sin, men får ikke nye målinger.
