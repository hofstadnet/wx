# Datakontrakten (versjon 1)

Alt som går ut av værtjenesten, følger denne kontrakten: API-et under `/api/v1/` og RPC-en `WxApi` som Flylogg bruker.
Skjemaene ligger i [schema/v1/](../schema/v1/), og testene sjekker både API-et og eksemplene her mot dem
(`tests/unit/contract.test.mjs`).

## Regler

- **Tid** er alltid UTC i ISO 8601 med `Z` (`2026-12-24T23:05:41Z`). Stasjoner med lokal tid gjøres om ved innhenting.
- **Enhetene står i feltnavnet:** `_ms` m/s, `_deg` grader (vinden kommer fra), `_c` °C, `_pct` %, `_hpa` hPa, `_m`
  meter over havet, `_mm` millimeter, `_cm` centimeter, `_wm2` W/m².
- **Manglende verdier er `null`**, aldri 0, -100 eller tom tekst. Alle felt er alltid med.
- **Kilden er en nøytral id** (`station`, `id`). Hvor og hvordan en stasjon hentes, er aldri med. `credit` og
  `credit_url` er krediteringen og lenken eieren har lagt inn for visning.
- **Sektorer:** `sectors` er de flybare vindretningene, `{ from, to, quality }` i grader med klokka. En sektor kan gå over
  nord (`from` 330, `to` 20). `quality` er `good` eller `marginal`. `null` betyr at de ikke er satt. Står stasjonen på et
  startsted i Flylogg (innen 500 m og 150 m i høyde) uten egne sektorer, er `sectors` startretningene derfra, med
  `sectors_auto: true` (jobben `sectors` hver time, `src/takeoffsectors.js`; målerne på samme sted får de samme). Egne
  sektorer går alltid foran. `area` er et fritt navn på området.
- **Nummer:** `number` er stasjonens faste nummer hos oss, fra 10001. Det deles ut én gang og endres eller gjenbrukes
  aldri, og kan være `null` de første minuttene etter at stasjonen er lagt inn. `id` er fortsatt nøkkelen.
  `source_station_id` er kildens egen id for stasjonen, og alltid `null` for private stasjoner.
- **Sted:** `country` (ISO-kode, for eksempel `NO`), `region` (landsdel), `county` (fylke, län eller landskap),
  `municipality` (kommune) og `locality` (nærmeste by eller sted) slås opp fra posisjonen med åpne grensedata og lagres
  på stasjonen. Alle kan være `null`, også før oppslaget har gått. De slås opp på nytt når stasjonen flyttes.
- **Status:** `status` er en kort tekst fra kilden når stasjonen ikke gir tall nå, for eksempel «Lavt batteri: stasjonen sender ikke».
- **Eier:** `owner` er `{ name, url }` for den som eier og drifter stasjonen, når det er offentlig oppgitt (klubb, alpinsenter, kommune), ellers `null`. Aldri private personer. Leverandøren av data står i `source` og `credit`. Settes med `owner_name` og `owner_url` i `PUT /api/admin/stations/{id}`.
- **Webkamera:** `cameras` er bare med når stasjonen har webkamera, ved selve stasjonen eller på samme sted (`place`). Hvert kamera er `{ id, name, mode, image, page_url, credit, credit_url, refresh_s }`, og med lagring også `shots` og `archive_h` (timer, høyst 720). `share: true` er bare med når bildet kan deles fra siden (kopieres, lastes ned eller lages GIF av); det står i `cameras.share` i databasen (1 alle, 2 bare VIP og høyere, 0 aldri), og uten verdi der bare for kameraer fra en kameraliste. `mode` `link` betyr at bildet bare vises hos kilden (`page_url`); `image` betyr at siste bilde kan hentes fra `image` (`/api/v1/cameras/{id}/image`). Kameraet ved en privat stasjon er like privat som stasjonen, med mindre eieren har sagt ja til at alle innloggede ser det. Adressen til selve bildet er aldri med.
- **Deling av stasjonen:** `share: false` er bare med når brukeren ikke kan dele bilder av stasjonen fra siden (grafer og kart). Det står i `stations.share` i databasen: 0 aldri, 1 alle som ser stasjonen, 2 bare VIP og høyere; uten verdi kan alle som ser stasjonen dele, så lenge den ikke er bare for eieren.
- **Batteri:** `battery` er siste kjente batterispenning (`voltage_v`, `time`), også når stasjonen er stille, med endring per døgn siste uke (`trend_v_per_day`) og `level`: `ok`, `low` (under 3,6 V) eller `sleep` (under 3,45 V, der stasjonen går i dvale). `null` når kilden ikke gir spenning. Det er ingen prosent, fordi kurven fra spenning til prosent ikke er kjent.
  Ellers `null`. Siste måling (`latest`) kan da være gammel.
- **Kilde og beliggenhet:** `source` er hvem som leverer: id-en til en kilde i `GET /api/v1/sources`
  ([sources](../schema/v1/sources.json)), `private` (egen stasjon) eller `other`. Det er et fritt id-felt, og hvilke
  kilder som finnes, står bare i databasen. Navn, merke, gruppe og kreditering for kilden står i `/api/v1/sources`. `site` er hvor stasjonen står (`takeoff`, `landing`, `mountain`, `valley`, `coast`, `road`) eller `null`.
  `site_auto` er `true` når den er foreslått ut fra data (`src/classify.js`), `false` når eieren har satt den.
- **Varsel på e-post:** `notify` (sann eller usann) er bare med for eieren, og sier om kontrollen sender e-post for
  stasjonen (docs/drift.md).
- **Flere sensorer:** stasjoner med samme `place` står på samme sted. `sensor` sier hva slags måler det er, for
  eksempel `ultrasonic` eller `cup`. `info_url` er en ekstra lenke eieren har lagt inn. `resolution_s` er hvor ofte
  stasjonen gir nye målinger: oppløsningen hos kilden, ellers den lærte takten.
- **Varsel:** `alert` er en fast tekst fra kontrollen (`src/health.js`) når stasjonen har stoppet, vindmåleren ser ut
  til å stå fast, viser mye mindre vind enn sensoren ved siden av (mulig ising), eller har lavt batteri. Ellers `null`.
- **Målinger:** `wind_min_ms` er minste vind i perioden, `precip_mm` nedbør siden forrige måling, `precip_1h_mm` nedbøren den siste timen slik kilden gir den (glidende eller fra hel time; summeres aldri, timeverdien tar den siste målingen i de siste ti minuttene av timen, ellers `null`), `snow_cm` snødybde og
  `radiation_wm2` globalstråling. `battery_v` er batterispenningen til stasjonen. Felt kilden ikke har, er `null`.
- **Synlighet:** en stasjon med `visibility` `owner` finnes bare for eieren, og `vip` bare for eieren og dem som har
  rettigheten `private` i den felles kontoen (VIP og Admin). Unntak per person fra Konto (`station:<nummer>`) kan gi eller
  skjule enkeltstasjoner (`src/viewer.js`). For den som ikke ser stasjonen, og alltid i RPC-en og med token, er den
  ikke med i listen, og målingene svarer 404 som for en ukjent stasjon. `vip` er en ny verdi i versjon 1.
- **Kvalitet** er en liste med merker: `icing` (mulig ising: kulde og høy fuktighet), `calm_cold` (vind og kast null i
  kulde). Nye merker legges til uten ny versjon. Den som leser, skal tåle merker den ikke kjenner.
- **Versjon:** nye felt kan legges til i versjon 1. Endres navn, enhet eller betydning, blir det `/api/v2/` og nye
  skjemaer, og versjon 1 lever videre til Flylogg er over.
- Formatene i `src/formats/` skriver bare feltene i kontrakten, og databasen har de samme navnene. Testene stopper et
  format som legger til noe annet.

## Endepunkter

| Kall | Svar |
|---|---|
| `GET /api/v1/stations` | Liste med stasjoner, hver med siste måling (`latest`, eller `null`). Svaret har `ETag` og `Cache-Control: private, no-cache`; med `If-None-Match` kommer 304 uten kropp når ingenting er nytt. Taggen er ulik for eier og vanlig bruker. Lista kan være opptil 20 sekunder gammel. |
| `GET /api/v1/stations?since=<built>` | Bare stasjonene som er endret etter lista med byggetidspunkt `built`: `{ "built": <ms>, "full": <bool>, "stations": [...] }`. `since=0`, en ukjent eller for gammel `built`, eller en fjernet stasjon gir hele lista med `full: true`. Siden bruker dette hvert minutt. |
| `GET /api/v1/stations/{id}/observations?from=…&to=…` | Målingene i tidsrommet, eldste først. Tid som ISO 8601 eller UTC-sekunder. Standard siste døgn, høyst 31 dager. |
| `GET /api/v1/observations?ids=…&from=…&to=…` | Målingene for flere stasjoner i ett kall, som `{ "id": [måling, …] }`: høyst 20 stasjoner (kommaseparert) og to døgn, standard siste tre timer. Stasjoner brukeren ikke ser, er ikke med. Brukes av vindgrafene i lista, så siden holder seg under fartsgrensen i sonen. |
| RPC `stations()` / `observations(id, from, to)` | Det samme for Flylogg, med `from` og `to` i UTC-sekunder |
| `GET /api/v1/stations/{id}/hours?from=…&to=…` | Timeverdiene ([observation-hour](../schema/v1/observation-hour.json)) i tidsrommet. Standard siste uke, høyst 366 dager. |
| `GET /api/v1/stations/{id}/forecast` | Varselet fra alle modellene fra i går til to døgn fram ([forecast](../schema/v1/forecast.json)), fra varselmodulen. `issued` er når varselet ble hentet. Tom liste for private stasjoner. 503 når modulen ikke svarer |
| `GET /api/v1/stations/{id}/verify` | Treffsikkerheten ved stasjonen siste år ([verify](../schema/v1/verify.json)) |
| `GET /api/v1/stations/{id}/verify-site?lead=…&season=…` og `GET /api/v1/takeoffs/{startsted}/verify?…` | Hvor godt hver modell har truffet ved stasjonen eller på et startsted i Flylogg ([siteverify](../schema/v1/siteverify.json), `fc/src/siteverify.js`): per modell snittavvik og skjevhet i vind og kast, snittavvik i retning (grader, og andelen innen 45°) og timene tallet bygger på. `lead` 0–3 (døgn før, standard 1), `season` `summer` (april–september, standard) eller `all`. Står ingen stasjon på startstedet, regnes det fra høyst tre stasjoner innen 15 km og 400 m høydeforskjell (`basis: near`), bare dem brukeren ser. `best` er null når ingen modell har 100 timer, eller når forskjellen til nestemann er innenfor støyen (da står de i `close`). 400 for ugyldig valg, 404 for ukjent sted eller en stasjon brukeren ikke ser |
| `GET /api/v1/stations/{id}/takeoffs` | Startstedene stasjonen hører til: hovedstarten innen 500 m luftlinje og høyst 150 m høydeforskjell når begge høydene er kjent ([takeoffs](../schema/v1/takeoffs.json)), fra Flylogg over bindingen (`FlightsAccess.launchesNear(lat, lon, 0.5, masl)`, felles regel med stedssiden i Flylogg): `{ available, km, takeoffs: [{ id, name, elevation_m, distance_km }], nearby_km, nearby: […] }`, nærmest først, høyst 3 i hver. `takeoffs` er startstedene stasjonen står på; `nearby` er andre startsteder innen 5 km uten høydekrav, som siden viser på en egen linje («Startsteder i nærheten»). Siden lenker til stedssiden i Flylogg. `available: false` når Flylogg ikke svarer. 404 for den som ikke ser stasjonen |
| `GET /api/v1/stations/{id}/thermal?model=…&date=…` | Termikk og sounding ([sounding](../schema/v1/sounding.json)) fra én modell (en av modellene med `thermal` i `/api/v1/models`, standard `thermal_default`): de neste tre døgnene, eller med `date` (UTC, fra 2022) én dag fra arkivet over tidligere varsler. 404 for private stasjoner, 400 for ukjent modell eller dato, 403 med `code: "level"` uten rettigheten `thermal` fra Konto (Premium og opp), 503 når modulen ikke svarer. Med `share: false` når stasjonen ikke skal deles som bilde eller GIF (som i stasjonslista) |
| `GET /api/v1/fields` | Heldekkende varselkart ([fields](../schema/v1/fields.json)): kreditering, lagene med fargeskala (`legend`, `scale`), `arrows` (karttjenesten har vindretningen) og timene som finnes, og `models`: modellene med kart fra modellfilene (rutenettet, feltene og timene etter nivået). `enabled: false` når karttjenesten ikke er satt i databasen (app_kv `fields`) |
| `GET /api/v1/overlay/grid/{modell}/{ÅÅÅÅ-MM-DDTHH}:00:00Z.bin[?r={kjøring}]` | Rutenettet for én modell og time fra modellfilene ([0018](decisions/0018-varselkart-fra-modellfilene.md)): feltene i `fields` etter hverandre, `nj` × `ni` byte hver, rad 0 i nord, verdi = `offset` + byte × `scale`, 255 mangler. Feltet `retning` er hvor vinden kommer fra (0–360°). 404 etter grensen i nivået, når timen ikke finnes, eller når `r` ikke er kjøringen som ligger ute nå (siden henter da lista på nytt) |
| `GET /api/v1/overlay/fields/{lag}/{z}/{x}/{y}.png?t=YYYY-MM-DDTHH[&s=512]` | Én flis av varselkartet for timen (UTC), 256 punkter eller 512 med `s=512` (siden bruker 512, så kartet trenger en firedel så mange kall), hentet gjennom Workeren fra karttjenesten i oppsettet og holdt i Cloudflares hurtiglager i 30 minutter. Bare png. Med `arrows: true` i `fields` gir laget `retning` med `s=64` eller `s=128` retningen vinden kommer fra som gråtone (0–255 over 0–360°, gjennomsiktig der den mangler), som siden tegner piler av. 400 for ugyldig lag, zoom, time eller størrelse, 404 når kilden ikke har flisen. Ligger under `/api/v1/overlay/` så den slipper fartsgrensen i sonen |
| `GET /api/v1/forecast-area?bbox=vest,sør,øst,nord&model=…` | Varselet for stasjonene i kartutsnittet fra én modell ([area](../schema/v1/area.json)): timene fra nå og tre døgn fram, høyst 60 stasjoner, utsnitt høyst 4° × 10°. Hentes med ett kall for stedene som mangler, holdes i minnet i 3 timer og teller i kvoten for varselet framover. Lagres ikke. 400 for ugyldig utsnitt eller modell, 503 når modulen ikke svarer |
| `GET /api/v1/sounding?lat=…&lon=…&model=…` | Termikk og sounding for et fritt punkt ([sounding](../schema/v1/sounding.json) med `station: null`), de neste døgnene. Punktet rundes til ca. 5 km, `lat`/`lon` i svaret er ruta og `elevation_m` terrenget der. Lagres ikke. 404 utenfor Norden, 400 for ugyldig punkt eller modell, 403 med `code: "level"` uten rettigheten `thermal`, 503 når modulen ikke svarer |
| `GET /api/v1/stations/{id}/thermal-verify` | Hvor godt skybasen i termikkvarselet har truffet den målte ved stasjonene, per modell og ledetid siste år. Krever rettigheten `thermal`, som `/thermal` |
| `GET /api/v1/airspace?bbox=vest,sør,øst,nord` | Luftrommet i et område (høyst 48° vest–øst og 24° sør–nord, delt i biter på 8° mot tjenesten, hver sone én gang) fra den felles luftromstjenesten over service binding `AIRSPACE` (`schema/v1/airspace.json`, `schema/rpc/AirspaceApi.json`): `{ at, stale, missing, coverage, truncated, old, credit, control_credit, notice, zones }`. Kartet sier fra når `coverage` ikke er `full`, og spør om igjen etter en feil. Soner med `unconfirmed: true` finnes bare i kontrollkilden og vises merket «Ubekreftet, sjekk AIP», med `control_credit`. Svarer ikke tjenesten, gis siste kopi for hver bit (høyst 14 dager) med `stale: true`. Mangler noen biter, er `coverage` minst `partial`, og mangler alle, er `missing: true`. `credit` og `notice` skal vises ved kartet |
| `GET /api/v1/notams?bbox=vest,sør,øst,nord` | NOTAM i et område (samme grenser og biter som luftrommet, høyst 1500 NOTAM) fra den felles luftromstjenesten (`schema/v1/notams.json`, RPC `notams`): `{ available, missing, reason, updated_at, stale, credit, notice, truncated, notams }`. Bare veiledende. `available: false` eller `missing: true` betyr at NOTAM mangler, aldri at det ikke finnes noen, og siden sier det. `stale`: ikke oppdatert på 30 minutter, eller en bit svarte ikke. Hver NOTAM har `qcode` og `circle` (sentrum og radius i NM fra Q-linjen, `null` for hele regionen). `credit` og `notice` skal vises sammen med NOTAM |
| `GET /api/v1/contacts?lat=&lon=&km=` | Kontrollsonene og TIZ i eller innen `km` (0–50, standard 0) fra punktet, med tårnet eller AFIS og numrene, fra telefonlista i den felles luftromstjenesten (`schema/v1/contacts.json`, RPC `contacts`): `{ missing, edition, notice, contacts }`. Numrene er fra AIP, `edition` er datoen for utgaven. `unit: null` betyr at nummeret mangler i AIP, og siden sier det. `extra` er numre som ikke står i AIP, med merkelapp, og vises etter AIP-numrene. Kartet henter dette når man trykker på en sone |
| `GET /api/v1/overlay` | Kartlaget med termikk fra en ekstern kilde: `{ enabled, name, url, link, label, minZoom, maxZoom, title, legend: [{ color, label }], days: [{ day, date, calculated, generated, hours }] }` (`label` er navnet på knappen på kartet, `null` gir «Termikk»; `title` og `legend` sier hva fargene betyr, kan mangle), eller `enabled: false` uten oppsett. Kilden står bare i databasen (`app_kv` `overlay`, se `src/overlay.js`) |
| `GET /api/v1/overlay/{dag}/{z}/{x}/{y}/{time}.png?g=…` | Én flis fra kilden, hentet gjennom Workeren med hurtiglager per kjøring (`g`). 404 uten oppsett |
| `GET /api/v1/outlook` | Flyværet de neste tre dagene per startsted ([outlook](../schema/v1/outlook.json)), fra varselmodulen. Tom liste før første utregning. 503 når modulen ikke svarer. Med `?area=` eller `?near=` bare startstedene brukeren ser i området (`src/outlookarea.js`), med `area` (valget) og `areas` (fylker, regioner og kommuner med antall): `area=county:<navn>`, `region:<navn>`, `municipality:<navn>`, `all`, `none`, `place:<stasjon>&km=` (startstedene rundt et fast sted), eller `auto&km=&fav=id1,id2` (startstedene innen `km`, standard 50, fra hovedstarten til klubben fra Flylogg, `FLIGHTS.clubArea`, med `area.kind` `club`; uten klubb fylket med flest av favorittene; ellers `none`). `areas.places` er startstedene til valget av fast sted og kartet, med posisjon (tre desimaler) og beste andel de neste dagene (`score`). `near=lat,lon&km=10–300` gir `distance_km`, nærmest først; posisjonen gis ikke tilbake, lagres ikke og logges ikke. 400 ved ugyldig område. Uten parametre som før |
| `GET /api/produkt/v1/meny` | Menyen til den samlede siden ([produkt-meny](../schema/v1/produkt-meny.json), kontrakten i hofstadnet/app `docs/produkt.md`, `src/produkt.js`): høyst 12 punkter med `href` relativ til `/vaeret/`, `icon` og `group` (Nå, Varsel, Om Været, Drift). Administrasjonen bare for eieren, tokener aldri (de lages i Konto). Tom `items` uten tilgang |
| `GET /api/produkt/v1/kort` | Kortene til «I dag» ([produkt-kort](../schema/v1/produkt-kort.json)), høyst fire: «Vind innenfor grensene på favoritt nå» (`hero`, id `flybart`, bare 08–20 norsk tid når en favoritt med sektorer har fersk vindmåling med kast, under 6 m/s snitt og 8 m/s kast, rett inn i en grønn sektor, uten meldt nedbør og uten varsel om fastlåst måler, ising, stoppet stasjon eller kvalitetsflagg `icing`/`calm_cold`), «Favoritter nå» (vind (kast) retning i kort form, `–` når kast mangler, m/s i notatet, `tone` etter styrke og sektor, og `calm` med `~` foran når målingen er tvilsom, og de samme favorittene i `stations` som på stasjonskortet: vind og kast med én desimal, retning, sektorene, hvordan retningen passer, temperatur og alder, men bare navn og alder når målingen er eldre enn en time; `images` har siste bilde fra høyst tre av stasjonenes egne webkameraer, ikke dem i nærheten, med stasjonen kameraet hører til (`station`), så vinduet kan hente kameraet med kreditering, kilde og deling som i Været; `viewer` er `overlay.js`, som skallet laster for å åpne stasjonen eller bildene i et vindu oppå siden, med tidslinja når kameraet har lagring (`timeline`), og som viser oversikten over stasjonen ved peking med mus. `GET /api/v1/stations?ids=` gir bare de stasjonene, til det vinduet), «Kart» (`kind` `map`, bare med favoritter: `map.module` er `mapcard.js`, som skallet laster og kaller `mount(boks, { ids })` med favorittene i `map.ids`. Kartet er det samme som i Været, med samme bakgrunnskart, zoom, fullskjerm og vindmerker (`public/map.js`, `public/map-marks.css`), og viser alle stasjonene i utsnittet med vinden nå, som kartet i Været: favorittene med en ring og først, de andre tynnet ut der det er tett (`thinMarks` i `map.js`), tegnet på nytt når kartet flyttes eller zoomes, og oppdatert hvert minutt. Utsnittet starter rundt favorittene, som hentes først med `?ids=`, så fylles resten på. Knappen «Min posisjon» flytter kartet dit du er (nettleseren spør ved trykk, appen tillater `geolocation=(self)`); har nettleseren alt lov og du er over 60 km fra alle favorittene, starter kartet der. Posisjonen sendes og lagres ikke. Målere på samme sted er ett merke, som i Været. Et trykk på et merke viser et lite kort over kartet (`mini` i `overlay.js`) i samme uttrykk som stasjonskortet i Været (stedet med merke og høyde, kameraknapp, vinden stort med kast og nivå, retningsringen, temperatur og varsler) og en fane per måler man kan sveipe mellom, og «Graf, kamera og mer» åpner vinduet fra `overlay.js`, også det med faner når stedet har flere målere (`others` i `open`)) og «Flyvær de neste dagene» (beste dag per startsted innenfor nivået, favorittene først). Favorittene og området på Flyvær (`wx.flyvaerArea`) hentes alltid fra Konto (`api/konto/prefs`), aldri fra nettleseren, så en annen pilot på samme PC ikke får sine. `?fav=` fra eldre skall brukes ikke. Et valgt fylke, en region, en kommune, et fast sted eller «Alle startsteder» går foran klubben og favorittene; «Nær meg» trenger posisjonen og gir standarden her. Bare stasjoner brukeren ser. Svarer ikke varselmodulen, kommer kortene uten flyværet. `steps` gir «Kom i gang» på «I dag»: `omrade` (ferdig når et område er valgt på Flyvær, eller klubben i Flylogg gir området) og `favoritter` (ferdig med minst én favoritt). Hopp over lagrer skallet i Konto (`komigang`) |
| `GET /api/produkt/v1/sok?q=…` | Stasjonene brukeren ser som passer søket ([produkt-sok](../schema/v1/produkt-sok.json)): navn, sted, kommune, fylke eller fast stasjonsnummer. Minst 2 tegn, høyst 8 treff, startsteder først. Søketeksten logges ikke |
| `GET /api/produkt/v1/eksport` | «Last ned alt ditt» i Konto ([produkt-eksport](../schema/v1/produkt-eksport.json), `src/eksport.js`): det Været selv har om personen, `varsler.json` med enhetene som tar imot varsler kvelden før (bare verten hos push-tjenesten, når den ble lagt til, sist tatt imot og feil på rad, aldri adressen, som er nøkkelen til enheten) og varslene for i dag og i morgen (`fit_notices`: dato, stedene, når og hvor mange enheter som tok imot). Tom `files` uten data. 401 uten innlogging, 503 når Konto ikke svarer. `Cache-Control: private, no-store` |
| `GET /api/produkt/v1/varsler` | Varsler i Konto › Innstillinger ([produkt-varsler](../schema/v1/produkt-varsler.json), `src/varsler.js`, account beslutning 0008): varselet om favorittene for i dag og i morgen når noen steder kan passe (kategori `favoritt`, samme tekst som i nettleseren), og `devices`, antall enheter som tar imot varsler i nettleseren. Aldri adressene hos push-tjenesten. Av og på står i Konto (`fitAlert`). 401 uten innlogging, 503 når Konto ikke svarer. `Cache-Control: private, max-age=60` |
| `GET /api/v1/cameras/{id}/image` | Siste bilde fra et kamera med `mode` `image`, hentet gjennom Workeren med hurtiglager på halve oppdateringstakten (1–10 min) og uten lagring. `Last-Modified` er når kilden sier bildet er tatt. 404 for kameraer som bare lenker, og for den som ikke ser stasjonen; 502 når kilden ikke svarer med et bilde |
| `GET /api/v1/cameras/{id}/shots` | Tidslinja til et kamera med lagring: bildene de siste `archive_h` timene, eldste først (`schema/v1/camera-shots.json`). 404 når lagring er av, og for den som ikke ser kameraet |
| `GET /api/v1/cameras/{id}/shots/{ms}` | Ett lagret bilde, uforanderlig. 404 når det er slettet |
| `GET /api/v1/sources` | Kildene ([sources](../schema/v1/sources.json)): `{ sources: [{ id, label, tag, group, group_label, local, credit, credit_url }], datasets: [{ credit, credit_url, description }] }`, med `private` og `other` sist. `datasets` er andre datasett som krediteres (grenser, stedsnavn). Aldri adresser eller oppsett |
| `GET /api/v1/models` | Værmodellene i varslene ([models](../schema/v1/models.json)): `{ models: [{ id, label, color, thermal }], credit, credit_url, thermal_default }`. Tom liste uten varselmodulen |
| `GET /api/v1/basemap` | Lagene i bakgrunnskartet: `{ layers: [{ credit, credit_url, min_zoom, max_zoom }], photo? }`. Aldri adressene til lagene. Tom liste uten oppsett (`app_kv` `basemap`). `photo` (valgfritt) er flyfotoet brukeren kan velge i «Lag og filtre»: `{ credit, credit_url, max_zoom }`, uten adressen. Flisene hentes via `GET /api/v1/basemap/photo/{z}/{x}/{y}.png` og lagres ikke i hurtiglageret |
| `GET /api/v1/basemap/{lag}/{z}/{x}/{y}.png` | Én flis gjennom Workeren med hurtiglager. 400 for ugyldig flis, 404 uten oppsett |
| `GET /api/v1/daytext` | «Dagen forklart» ([daytext](../schema/v1/daytext.json)): en kort tekst for området og dagen, med samme valg av område som `outlook` og `date=åååå-mm-dd`. Konklusjonen er fra koden, `ai` sier om teksten er skrevet av en språkmodell (beslutning 0019). 404 når `audience` i oppsettet ikke slipper brukeren til. Ikke med token eller MCP |
| `GET /api/v1/klaff` | Dager som kan klaffe ([klaff](../schema/v1/klaff.json)), en prøve. Bare for eieren (bygger på sammendraget av klubbturene), ikke med token eller MCP |
| `GET /api/v1/near?lat=…&lon=…&km=…` | Stasjonene innenfor `km` (standard 30, høyst 200), nærmest først, med `distance_km` |
| RPC `hours([id, …], from, to)` | `{ id: [timer] }` for opptil 20 stasjoner og 366 dager, og høyst 50 000 stasjoner × timer per kall (for eksempel 6 stasjoner i et år eller 20 i 100 dager). Del opp større uttak. Stasjoner som ikke er synlige, er ikke med |
| RPC `stationsNear(lat, lon, km)` | Som `/api/v1/near` |
| RPC `takeoffSectors()` | Retningene det kan startes i per startsted, fra Flylogg (`FLIGHTS.launchSectors`), med fylke og kommune (`place`, slått opp én gang per posisjon, app_kv `takeoff-places`): `[{ id, name, lat, lon, elevation_m, sectors, place }]`. Til varselmodulen, som gir dem til stasjonen på starten (innen 500 m og 150 m høyde) når den mangler egne sektorer, og ellers regner flyværet for selve startstedet (`kind` `takeoff`, `station` `to-<startsted>`, med `place`). `[]` når Flylogg ikke svarer |
| RPC `takeoffFit(startsted)` | «Kan det passe nå?» for et startsted i Flylogg (id som i `takeoffSectors`), sendes videre til `FcApi.siteFit` ([sitefit](../schema/v1/sitefit.json), beslutning 0020). Bare startstedet går inn. `null` når stedet ikke har retninger eller varslene er av |
| RPC `takeoffsNow(startsteder)` | «Kan det passe nå?» for mange startsteder på en gang (høyst 100), til filteret i lista over flysteder i Flylogg. Sendes videre til `FcApi.sitesNow` ([sitesnow](../schema/v1/sitesnow.json)). Bare id-ene går inn. `null` når varslene er av |
| RPC `positionFit(sted)` | «Kan det passe nå?» for et eget startsted i Flylogg (`{ lat, lon, elevation_m, sectors }`), sendes videre til `FcApi.fitAt`. Varselet kommer fra nærmeste punkt innen 10 km (`near_km`), retningene og høyden fra stedet. Posisjonen lagres ikke. `null` uten punkt nær nok |
| RPC `takeoffNow(takeoff, pos, who)` | Været nå ved et startsted i Flylogg (`schema/v1/takeoffnow.json`): stasjonene innen 15 km med siste måling og kvalitet (`on_start` for stasjonene på starten) og retningsringen regnet som på stasjonskortet (`sectors`, `tone`, `fit`, `flag`, fra `stationOut`), og kameraene som hører til stedet, først de koblet for hånd (`camera_takeoffs`, med `view`), så de ved stasjonene på starten. Aldri kameraer bare fordi de er i nærheten. `who` er `{ owner, rights, deny }` fra Konto, så private stasjoner bare er med for dem som har lov. Ingen eiernavn |
| RPC `cameraImage(id, who)` | Siste bilde fra et webkamera, som `/api/v1/cameras/<id>/image`: uten `who` bare kameraer alle innloggede ser, med `who` det personen ser. `{ type, body, at }` (`body` er en ArrayBuffer, `at` når bildet ble tatt i millisekunder eller `null`), eller `null`. Flylogg viser bildet på stedssiden |
| `GET /api/v1/lapse?lat=…&lon=…&time=…` | Målt temperaturfall og skybase nær punktet ved tidspunktet (standard nå), `schema/v1/lapse.json`. Bare tall målt før tidspunktet: rå målinger fra de siste 90 minuttene, ellers hele timer som var over. Skybasen trenger bare én stasjon |
| RPC `placeOf(lat, lon)` | Land, landsdel, fylke, kommune og sted for punktet, med samme oppslag som stasjonene (`schema/v1/place.json`), eller `null`. Flylogg bruker det for startstedene og lagrer svaret selv. Ingenting lagres eller logges her |
| RPC `lapse(lat, lon, at)` | Som `/api/v1/lapse`, med `at` i UTC-sekunder, millisekunder eller som ISO-tid. Private stasjoner er aldri med |
| RPC `modelDay(cell, date)` | `{ day, queued }`: modellværet for ruta og dagen ([model-day](../schema/v1/model-day.json)), eller `day: null` og `queued` (prio i køen, eller `null` når dagen ikke er der) |
| RPC `queueModelDays([[cell, date], …], prio)` | Legger dagene i køen (prio 1 når noen venter). Gir antallet nye |
| RPC `importModelDays(rows)` | Bare for flyttingen fra Flylogg |
| RPC `importFlyDays(steder)` | Sammendraget per startsted og dag fra klubbturene i Flylogg (antall piloter, lengste tur, høyeste termikktopp, uten navn og pilot-id), sendes videre til `FcApi.importFlyDays` |
| RPC `busyCells(from, limit)` | `[{ cell, n }]`: rutene med flest dager med modellvær fra og med datoen, flest først, høyst 100. Flylogg lagrer varselet for disse hver kveld |

Metodene i `WxApi` og `FcApi` står også i `schema/rpc/` sammen med kopiene av kontraktene wx bruker hos andre (`FlightsAccess` i Flylogg, `StatusIngest` i statussiden). `tests/unit/rpc.test.mjs` stopper en metode som mangler i kontrakten, og et kall til en metode som ikke står der. Kopiene holdes like av den daglige kontrollen i hofstadnet/operations (`contracts.json`).

### Varselmodulen: RPC `FcApi` (Worker `wx-fc`, beslutning 0011)

| Kall | Svar |
|---|---|
| `forecast(stasjon, fra, til, { lead, model })` | Varslene for de lagrede timene ([forecast](../schema/v1/forecast.json)), eldste først. Datoer i UTC (`YYYY-MM-DD`), høyst 31 dager. `lead` (døgn før) og `model` (id fra `models()`) velger ut. `issued` er timen minus `lead_d` døgn |
| `verify(stasjon, fraMåned)` | Treffsikkerheten per modell, ledetid og felt ([verify](../schema/v1/verify.json)), lagt sammen fra og med måneden (`YYYY-MM`, standard alt) |
| `siteVerify(id, { lead, season, skip })` | Treffsikkerheten for et startsted i Flylogg eller en stasjon ([siteverify](../schema/v1/siteverify.json)), se `verify-site` over. `skip` er stasjoner som ikke skal være med. `null` når stedet ikke er med i varslene |
| `ahead(stasjon)` | Varselet framover, alle modellene og vår egen modell `samlet` ([0015](decisions/0015-samlet-modell.md)), i går til to døgn fram. Lagres en time per sted, med egen kvote (`FC_AHEAD_BUDGET`, 3000 i døgnet) |
| `weights(stasjon, { lead, month })` | Vektene i den samlede modellen ved stasjonen ([blend-weights](../schema/v1/blend-weights.json)): per felt og modell vekt, skjevhet og timer. null for steder som ikke er med |
| `blendEval()` | Testen av den samlede modellen på måneder den ikke har lært av, mot hver modell, et vanlig snitt og beste enkeltmodell ([blend-eval](../schema/v1/blend-eval.json)) |
| `outlook()` | Flyværet de neste tre dagene per startsted med sektorer (`takeoff` er startstedet i Flylogg stasjonen står på, når det finnes; navnet er da stedets) (tre etterfølgende kalenderdager i norsk tid, også når sommertida begynner eller slutter) ([outlook](../schema/v1/outlook.json)): andel timer innenfor grensene per modell, bare hele timer med lys nok til å fly (sola over −6°, borgerlig tussmørke, så det også gir timer midt på dagen i mørketida; `twilight` når noen av dem er uten sol over horisonten) mellom 10 og 18 norsk tid som ikke har vært (`hours_n`), og hvilke modeller som er enige (`yes`). Rettingen for kjent feil (snittavvik per ledetid siste 12 måneder, minst 100 timer) gjør bare varselet strengere. `periods` er de sammenhengende tidsrommene innenfor grensene (UTC), så to atskilte tidsrom aldri slås sammen; `best` spenner over dem og beholdes for eldre klienter. Siden regner «i dag» fra klokka ved visning, ikke fra `today`. `score` er null uten timer igjen (`reason` `dark` eller `past`). `fit` er svaret for dagen og `fit_hours` timene, med samme regel som `siteFit` (`yes`, `maybe`, `no`, tidsrommet og det som stopper), til rutenettet på «Fremover»; begge mangler når ingen timer er igjen, og i svar fra før 1.1.2027. Regnes ut hver 6. time, og med en gang grensene endres |
| `sitesNow(startsteder)` | Timen som kommer (`now`: `yes`, `maybe`, `no`, eller `dark` når den ikke er en flytime) og det samlede svaret som i `siteFit` (`state`, `from`, `to`) for høyst 100 startsteder ([sitesnow](../schema/v1/sitesnow.json), `fc/src/sitefit.js`). Bare fra varsel som er lagret (høyst seks timer gammelt, `ahead` med `offline`): henter aldri og bruker ikke av budsjettet. Steder uten retninger eller uten lagret varsel er ikke med |
| `siteFit(startsted)` | Timene de neste to døgnene for ett startsted med samme regel og samme timer som `outlook` ([sitefit](../schema/v1/sitefit.json), `fc/src/sitefit.js`): per time andelen av modellene som er innenfor (`share`), `yes` (minst 0,6, kan passe), `maybe` (minst 0,3, kan være vanskelig) eller `no`, og det som oftest stopper (`why`). `verdict` er `yes` med tidsrommet når minst tre timer på rad kan passe, ellers `maybe` eller `no` med grunnen. Bruker varselet fra `ahead` (lagret en time). `track` er hvor ofte svaret har truffet til nå, for alle stedene (`fc/src/fitlog.js`). `null` uten retninger |
| `fitTrack(fra, startsted)` | Hvor ofte «Kan det passe nå?» har truffet siden `fra` (dato), for alle stedene eller ett: per ledetid (1 kvelden før, 0 samme morgen) og svar antall dager, dager med målt vind, vindfulle dager og dager det ble fløyet |
| `importFitDays(liste)` | Antall piloter per startsted og dag fra Flylogg (`[{ takeoff, days: [{ date, pilots }] }]`), siste 30 døgn. Uten navn og pilot-id |
| `favoritesFit(id-er, dato)` | Favorittstasjonene som kan passe på datoen, for e-posten kvelden før til eieren (`src/fitalert.js`, beslutning 0021): `{ checked, missing, sites: [{ takeoff, name, hours, windows }] }`. Svaret er raden kvelden før i treffsikkerheten (`fc_fit_log`, ledetid 1), så e-posten varsler det som måles. Timene og tidsrommene kommer fra det lagrede varselet, aldri et nytt kall ut. `missing` er favoritter ved et startsted uten rad ennå |
| `sounding(stasjon, { model, date })` | Termikk og sounding ([sounding](../schema/v1/sounding.json)), se `/thermal` over og beslutning 0013. `null` for private og ukjente stasjoner. Egen kvote (`FC_THERMAL_BUDGET`, 1500 i døgnet); er den brukt, gis forrige varsel med `fresh: false` |
| `area(bbox, { model })` | Se `/api/v1/forecast-area` (`fc/src/area.js`) |
| `soundingAt(lat, lon, { model })` | Som `sounding`, for et fritt punkt (se `/api/v1/sounding`). `null` utenfor Norden. Samme kvote, holdt i minnet, ikke lagret |
| `thermalVerify(stasjon)` | `[{ model, lead_d, n, base_bias_m, base_mae_m, lapse_n, lapse_bias }]`: varslet skybase mot målt, og temperaturfallet bakke–700 hPa mot målt mellom stasjonene (bare pekepinn) |
| `thermalHours(stasjon, fra, til, { model })` | De lagrede termikktimene (feltene i sounding uten profil, med `obs_base_m` og `obs_lapse`), høyst 31 dager. Til Flylogg og sammenligningen med turene |
| `status()` | Antall steder, hvor langt bakover og framover det er hentet, dager lagret og sjekket, og kvoten brukt i dag |
| `jobs()` | De faste jobbene i varselmodulen: `[{ id, state, last_at, ok_at, every_h, error }]` fra `fc_kv` `job:<id>`, til rapporten til Status. Bare id-er, tider og «tidsfrist»/«feil» |
| `models()` | Modellene med navn, farge og kreditering ([models](../schema/v1/models.json)), fra `fc_kv` `models` og `model-api` |
| `klaff()` | Dager som kan klaffe per startsted ([klaff](../schema/v1/klaff.json)), en prøve (beslutning 0014): poeng 0–100 for i dag og de neste to dagene (andelen dager i historikken som lignet mindre på en god dag), hvor ofte dager med så høye poeng var gode i prøven (`band`), feltene som trakk mest (`up`, `down`), de mest like dagene noen fløy (`similar`), prøven per sesong (`test`) og etterkontrollen (`check`). `ready` er false med `reason` til det finnes minst 15 gode dager i to sesonger |
| `importFlyDays(steder)` | Fasiten fra Flylogg: `[{ id, name, lat, lon, takeoff_m, days: [{ date, pilots, km, top_m }] }]`, erstatter det som lå for stedet. Bare tall, ingen navn på piloter. Gir `{ sites, days }` |

Hvilke modeller det er, står bare i databasen til varselmodulen. Flyværet har også `thermal` per dag: termikken fra standardmodellen for termikk for timene i dagslys. Private stasjoner er aldri med.

### Med token: `/api/token/v1/` og MCP

De samme kallene som under `/api/v1/` (`stations`, `stations/{id}/observations`, `stations/{id}/hours`, `near`, `lapse`)
finnes under `/api/token/v1/` for programmer, med `Authorization: Bearer hn_…` (token fra Konto) i stedet for innlogging
([beslutning 0010](decisions/0010-api-og-mcp-med-token.md)). Svarene er de samme, uten `ETag`, og alltid som for en vanlig
bruker med nivået fra Konto: stasjoner med `visibility` «owner» er aldri med. Tokenene lages i Konto › Innstillinger › Tokener
(`konto/tokener` på Værets egen adresse); `/tokener.html` forklarer bare hvordan de brukes. Egne tokener (`wxt_…`) godtas
ikke lenger.

MCP (JSON-RPC over HTTP, uten økter, protokoll 2025-06-18) på `POST /api/mcp`, med verktøyene `list_stations`,
`stations_near`, `get_observations` (høyst to døgn), `get_hours` (høyst fem stasjoner og 31 døgn) og `get_lapse`.
Stasjonene i svarene er et utdrag av [station](../schema/v1/station.json) (`id`, `name`, `kind`, `area`, `lat`, `lon`,
`elevation_m`, `source`, `credit`, `credit_url`, `status`, `latest`, og `distance_km` ved søk nær et punkt). For veistasjoner er
`elevation_m` anslått fra en høydemodell (90 m-ruter) fordi kilden ikke oppgir den. Målinger og
timeverdier er som i kontrakten. Hvert svar har `note` om kreditering.

## Timeverdier og historikk

Målingene lagres som de kommer i 30 dager. Hver time bygges en timeverdi (`obs_hour`): middel for vind og temperatur,
høyeste kast, laveste vind, vektormiddel for retningen, sum av nedbør og siste snødybde. Timeverdiene beholdes for
alltid, og historikk fra kilden (april–september fra 2016) legges rett inn som timeverdier med `n` 1. Etter 30
dager finnes bare timeverdiene.

## Eksempel: stasjon med siste måling

```json
{
  "id": "pws-1",
  "number": 10001,
  "name": "Testfjellet",
  "kind": "private",
  "lat": 61.2,
  "lon": 9.5,
  "elevation_m": 800,
  "credit": "Drevet av en testklubb",
  "credit_url": "https://example.invalid/stasjon",
  "visibility": "all",
  "area": "Testdalen",
  "country": "NO",
  "region": "Testlandsdelen",
  "county": "Testfylket",
  "municipality": "Testkommunen",
  "locality": null,
  "sectors": [{ "from": 200, "to": 280, "quality": "good" }, { "from": 180, "to": 200, "quality": "marginal" }],
  "status": null,
  "source": "private",
  "source_station_id": null,
  "site": "mountain",
  "site_auto": true,
  "place": "testfjellet",
  "sensor": "ultrasonic",
  "info_url": null,
  "resolution_s": 600,
  "alert": null,
  "latest": {
    "station": "pws-1",
    "time": "2026-07-15T12:30:00Z",
    "wind_ms": 4.2,
    "gust_ms": 6.8,
    "dir_deg": 225,
    "temp_c": 14.5,
    "dewpoint_c": 6.1,
    "rh_pct": 57,
    "pressure_hpa": 1013.2,
    "cloudbase_m": 1850,
    "wind_min_ms": 2.1,
    "precip_mm": 0,
    "precip_1h_mm": null,
    "snow_cm": null,
    "radiation_wm2": null,
    "battery_v": null,
    "quality": []
  }
}
```

## Eksempel: lagret varsel

Varslene flyttes hit fra Flylogg. De lagres slik de så ut da de ble laget, så de kan sammenlignes med det som ble
målt og fløyet.

```json
{
  "lat": 61.2,
  "lon": 9.5,
  "model": "modell-a",
  "issued": "2026-12-24T06:00:00Z",
  "valid": "2026-12-24T12:00:00Z",
  "wind_ms": 5.8,
  "gust_ms": 9.1,
  "dir_deg": 180,
  "temp_c": -2.4,
  "cloudbase_m": 1100,
  "thermal_top_m": null
}
```

## Eksempel: modellvær for én dag

Bare to av timene er vist. Ruta er oppdiktet.

```json
{
  "cell": "61.2,9.5",
  "lat": 61.2,
  "lon": 9.5,
  "date": "2026-07-15",
  "model": "reanalyse",
  "tz": "Europe/Oslo",
  "elevation_m": 820,
  "hours": [
    { "time": "2026-07-15T04:00:00Z", "local_hour": 6, "wind_ms": 1.8, "dir_deg": 140, "gust_ms": 3.9, "wind100_ms": 3.1, "dir100_deg": 150, "temp_c": 9.4, "dewpoint_c": 6.2, "cloud_low_pct": 12, "radiation_wm2": 85, "precip_mm": 0 },
    { "time": "2026-07-15T05:00:00Z", "local_hour": 7, "wind_ms": 2.1, "dir_deg": 150, "gust_ms": 4.4, "wind100_ms": 3.4, "dir100_deg": 155, "temp_c": 11.0, "dewpoint_c": 6.5, "cloud_low_pct": 8, "radiation_wm2": 190, "precip_mm": 0 }
  ]
}
```

## Eksempel: målt temperaturfall

Laveste og høyeste stasjon med temperatur innen 40 km, minst 400 m fra hverandre i høyde. Temperaturen er siste måling
innen 90 minutter før tidspunktet, eller timeverdien når de rå målingene er tynnet.

Skybasen `base_m` (meter over havet) regnes fra den nærmeste av de lavest liggende stasjonene som har duggpunkt og ikke
er en veistasjon (`base_station`): høyden + 125 m per grad mellom temperatur og duggpunkt, med middelet over timen før
tidspunktet. Finnes bare skybasen, mangler temperaturfallet, og `none` er bare med når ingen av dem finnes. Oppdiktede
stasjoner:

```json
{
  "time": "2026-07-01T11:00:00.000Z",
  "low": { "id": "st-dal", "name": "Dalen", "masl": 50, "km": 0, "t": 18, "dewpoint_c": 9 },
  "high": { "id": "st-topp", "name": "Toppen", "masl": 1050, "km": 5.6, "t": 10, "dewpoint_c": null },
  "lapse_c_per_km": 8,
  "air": "middels",
  "base_m": 1175,
  "base_station": { "id": "st-dal", "name": "Dalen", "masl": 50, "km": 0, "t": 18, "dewpoint_c": 9 }
}
```
