# 0019: «Dagen forklart»: koden vurderer, en språkmodell skriver bare teksten

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Flyvær viser andelen timer innenfor grensene per startsted, men ikke hvorfor dagen ser bra eller dårlig ut. En kort
tekst som forklarer det, gjør siden lettere å lese. En prøve 29.12.2026 på seks ekte dager viste at språkmodeller som
tolker rå tall selv, tar feil i omtrent halvparten av tekstene (blant annet en skybase under startstedet kalt «godt over
minimum»). Når koden hadde vurdert hvert tall mot grensene først, var vurderingene riktige og ingen tall oppdiktet.

## Beslutning
1. **Koden avgjør, modellen skriver.** Faktalisten (trekker opp, trekker ned, ellers) og konklusjonen (bra, blandet,
   dårlig) lages av koden fra flyværet, med de samme grensene som Flyvær bruker (`areaFacts` i `src/daytext.js`).
   Modellen skal bare gjengi dem som 2–3 setninger, og får aldri si at det er trygt eller gi klarsignal.
2. **Hver tekst kontrolleres** før den vises: alle tall må stå i faktaene, ingen ord om sikkerhet, og høyst 350 tegn.
   Består den ikke, eller er taket nådd, vises malteksten fra koden. Teksten merkes alltid som KI eller som laget fra
   varseltallene.
3. **Én tekst per sett fakta**, lagret i `daytext_cache` under SHA-256 av faktaene og modellen, og delt av alle som ser
   de samme startstedene. Slettes etter 14 dager.
4. **Bare varseltall og stedsnavn sendes ut.** Ingenting om brukeren, klubben eller turene, og ingen posisjon.
5. **Eget tak og egen nøkkel** (`max_month` i `daytext_usage`, hemmeligheten `AI_TEXT_KEY`), adskilt fra
   bildevurderingen. Modell, tak og hvem som ser teksten (`audience`: av, eieren, alle) står i `app_kv` `daytext`.
6. **Konklusjonen følger rutenettet** (januar 2027): når flyværet har svaret `fit` (samme regel som «Kan det passe
   nå?»), er konklusjonen svaret for det beste stedet (kan passe = bra, vanskelig = blandet, trolig ikke = dårlig), så
   teksten og rutene på Fremover aldri sier noe ulikt. Teksten er åpnet for alle innloggede (`audience` `all`) fra
   1.1.2027, etter at eieren hadde prøvd den siden desember. Taket (`max_month`) holder kostnaden fast uansett hvor
   mange som bruker den, fordi samme fakta gir samme lagrede tekst.

## Konsekvenser
- Teksten kan aldri bli bedre enn varselet: bommer varselet, bommer teksten.
- Endres grensene i Flyvær, endres faktaene og teksten med dem, uten ny vurdering av modellen.
- Uten nøkkel eller ved feil hos leverandøren faller siden tilbake til malteksten.
