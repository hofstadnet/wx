# 0002: Lært hentetakt per kilde

- **Status:** Vedtatt (desember 2026)

## Bakgrunn
Stasjoner oppdateres ulikt: hvert minutt, hvert annet eller hvert tiende. En fast tid per kilde blir enten for ofte
(unødig trafikk hos kilden) eller for sjelden (tapte målinger). Eieren vil at hentingen finner takten selv.

## Beslutning
1. Innsamleren kjører hvert minutt og henter bare kildene som er klare (`feeds.next_at`).
2. **Takten læres fra tidsstempelet i målingene**, ikke fra når vi hentet: glidende snitt av tiden mellom to nye
   målinger. Første gap gir takten, så den er lært etter to målinger, og hver ny måling trekker den halvveis mot
   det nye gapet. Hentet vi for sjelden (uten bom underveis), deles gapet på antall målinger det dekker. Bommet vi
   underveis, har stasjonen blitt tregere, og gapet gjelder som det er.
3. Neste henting er siste målingstid + takten + litt slakk (minst 15 sekunder). Hver fjerde gang spør vi halvveis,
   fordi vi bare ser siste måling: har stasjonen blitt raskere, blir gapet kortere, og takten følger etter.
4. **Betinget henting** med `If-None-Match` og `If-Modified-Since` der kilden støtter det, så uendret innhold koster
   nesten ingenting.
5. **Ingen ny måling:** vent en firedel av takten, dobbelt så lenge for hver bom, høyst `max_s`.
6. **Feil:** vent `min_s`, dobbelt så lenge for hver feil, høyst seks timer.
7. **`min_s` er nedre grense per kilde** (minst 30 sekunder). Grenser fra kilden eller eieren legges inn der og går
   alltid foran.

## Konsekvenser
- En kilde som oppdateres hvert 10. minutt, hentes rundt én gang per måling, like etter at den er klar.
- En stasjon som står stille, hentes sjeldnere og sjeldnere, høyst hver `max_s` (standard én time).
- En stasjon som bytter takt (for eksempel ved lavt batteri), er fulgt etter to til fire målinger.
- Logikken er en ren funksjon (`src/schedule.js`) med egne tester.
