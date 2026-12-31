# 0023 Styrt henting

En kilde kan levere flere målinger og bilder med ulik tilgjengelighet.
Eieren skal kunne stoppe én forespørsel uten å endre synlighet, tillatelse eller lagringstid.

Vi lagrer `pause_until` og `fetch_group` på hver henting i `feeds` og `cameras`.
Verdien 0 gir vanlig drift, −1 betyr pause til eieren gjenopptar, ellers gjelder fristen i Unix-sekunder.
Filtrene brukes bare til å velge rader. Bare eksplisitt valgte ID-er og typer sendes til eierens endepunkt.
Dermed arver ingen nye hentinger en gammel pause ved et uhell.

Bildefeil gir felles ventetid for visning og arkivering. Vi bruker den vanlige bildeforespørselen
som neste forsøk, slik at vi slipper en separat tilgjengelighetssjekk. Bare arkivet har et tidligere
bilde å vise til ved betinget henting. Sletting etter vanlig levetid fortsetter under pausen.

Manuell henting gjelder én rad om gangen. En betinget oppdatering i databasen reserverer raden før
nettverkskallet. Målinger bruker `claim_until` fordi eieren kan gå foran den lærte tiden i `next_at`.
Bilder bruker `archive_at` som tidspunkt for siste planlagte eller manuelle forsøk, også uten arkiv.
Dermed deler faner og planlagte jobber samme sperre uten å lagre noe om brukeren.

Se [driftsbeskrivelsen](../drift.md#styr-henting).

## Tillegg 31.12.2026: pause per stasjon og samlet visning

En felles henting gir mange stasjoner i ett svar, så en pause på hentingen kan ikke stoppe én av dem. Vi lagrer derfor
også `pause_until` på `stations`, med samme verdier. En stasjon på pause hentes ikke fra egne kilder, og målingene til den
i felles svar forkastes. Siden viser ett kort per leverandør med samlet bryter, og hver stasjon, hvert kamera og hver
henting med egen bryter. Kategoriene (`fetch_group`) står igjen i databasen, men vises bare som tekst.
