# Beslutninger

Valg som binder tjenesten for lengre tid. Ett notat per valg, nummerert. Ta nummeret rett før pull requesten lages
(høyeste på `main` + 1).

| Nr | Beslutning |
|---|---|
| [0001](0001-egen-vaertjeneste.md) | Egen værtjeneste med kildene i databasen |
| [0002](0002-laert-hentetakt.md) | Lært hentetakt per kilde |
| [0003](0003-tokens-som-kode.md) | Tokenene som kode |
| [0004](0004-modellvaer-i-vaertjenesten.md) | Modellværet ligger i værtjenesten |
| [0005](0005-apne-stasjoner-automatisk.md) | Åpne stasjoner legges inn automatisk |
| [0006](0006-timeverdier-og-tynning.md) | Timeverdier for alltid, målingene i 30 dager |
| [0007](0007-kontroll-og-sikkerhetskopi.md) | Kontroll av stasjonene og ukentlig sikkerhetskopi |
| [0008](0008-temperaturfall-i-wx.md) | Målt temperaturfall regnes ut i værtjenesten |
| [0009](0009-apen-forside.md) | Åpen forside, innlogging bare foran API-et |
| [0010](0010-api-og-mcp-med-token.md) | API og MCP med personlige tokener |
| [0011](0011-varselmodul.md) | Varslene er en egen modul med egen Worker og database |
| [0012](0012-driftsstatus.md) | Driftsstatus med mål, og sammendrag til den felles statussiden |
| [0013](0013-termikk-og-sounding.md) | Termikk og sounding regnes ut fra modellenes trykkflater |
| [0014](0014-dager-som-kan-klaffe.md) | Dager som kan klaffe lærer av klubbturene i varselmodulen |
| [0015](0015-samlet-modell.md) | Vår egen modell, satt sammen av værmodellene etter hvor godt de har truffet |
| [0016](0016-kildene-bare-i-databasen.md) | Alt i repoet er kildenøytralt, og kildene står bare i databasen |
| [0017](0017-webkamera.md) | Webkamera ved stasjonene: lenke til kilden som standard, bilde bare med ja |
| [0018](0018-varselkart-fra-modellfilene.md) | Varselkart fra modellfilene, laget av oss |
| [0019](0019-dagen-forklart.md) | «Dagen forklart»: koden vurderer, en språkmodell skriver bare teksten |
| [0020](0020-kan-det-passe.md) | «Kan det passe nå?» per startsted med samme regel som Flyvær, og kastregelen prøvd mot flydagene |
| [0021](0021-epost-kvelden-for.md) | E-post kvelden før når en favoritt kan passe, bare til eieren |
| [0022](0022-varsler-i-nettleseren.md) | Varsler i nettleseren kvelden før, uten innhold i selve varselet |
| [0023](0023-styrt-henting.md) | Pause og kategori per henting, med felles ventetid for visning og arkivering av bilder |
| [0024](0024-svak-vind-fra-feil-kant.md) | Svak vind fra en annen kant enn startretningene teller halvt, prøvd time for time mot turene |
