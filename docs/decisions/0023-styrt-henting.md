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

Se [driftsbeskrivelsen](../drift.md#styr-henting).
