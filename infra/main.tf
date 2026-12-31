# Cloudflare-ressursene til værtjenesten. Workeren og domenet (custom domain) publiseres av jobben deploy i ci.yml.

# Stasjoner, kilder og målinger (src/schema.js)
resource "cloudflare_d1_database" "wx" {
  account_id            = var.account_id
  name                  = "wx"
  primary_location_hint = var.d1_location
  read_replication = {
    mode = "disabled"
  }
  lifecycle {
    prevent_destroy = true
  }
}

# Varselmodulen (fc/, beslutning 0011): varsler fra værmodellene og treffsikkerheten. Egen database, så en full eller
# treg varseltabell aldri rører målingene.
resource "cloudflare_d1_database" "fc" {
  account_id            = var.account_id
  name                  = "wx-fc"
  primary_location_hint = var.d1_location
  read_replication = {
    mode = "disabled"
  }
  lifecycle {
    prevent_destroy = true
  }
}

# Rådata fra kildene, urørt og gzip, så målingene kan regnes ut på nytt hvis et format leses feil. Privat bøtte uten
# offentlig adresse. Bare Workeren leser og skriver.
resource "cloudflare_r2_bucket" "raw" {
  account_id = var.account_id
  name       = "wx-raw"
  location   = var.r2_location
  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_r2_bucket_lifecycle" "raw" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.raw.name
  rules = [
    {
      id                                 = "Default Multipart Abort Rule"
      enabled                            = true
      conditions                         = { prefix = "" }
      abort_multipart_uploads_transition = { condition = { type = "Age", max_age = 7 * 86400 } }
    },
    {
      id                        = "raw-${var.raw_days}-dager"
      enabled                   = true
      conditions                = { prefix = "raw/" }
      delete_objects_transition = { condition = { type = "Age", max_age = var.raw_days * 86400 } }
    },
    # Tidslinja til webkameraene (src/cameras.js): Workeren sletter bildene etter archive_h timer (høyst 30 dager).
    # Denne regelen er reserven når jobben svikter: R2 sletter alt under cam/ som er eldre enn 31 dager.
    {
      id                        = "kamera-31-dager"
      enabled                   = true
      conditions                = { prefix = "cam/" }
      delete_objects_transition = { condition = { type = "Age", max_age = 31 * 86400 } }
    },
  ]
}

# Sikkerhetskopiene (src/backup.js) i en egen bøtte, så en feil i rådataene eller en sletting der ikke tar kopiene.
# Kopiene er låst i 30 dager (kan ikke slettes eller overskrives, heller ikke av Workeren), og R2 sletter dem etter 36.
resource "cloudflare_r2_bucket" "backup" {
  account_id = var.account_id
  name       = "wx-backup"
  location   = var.r2_location
  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_r2_bucket_lock" "backup" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.backup.name
  rules = [
    {
      id        = "backup-30-dager"
      enabled   = true
      prefix    = "backup/"
      condition = { type = "Age", max_age_seconds = 30 * 86400 }
    },
    {
      id        = "daily-30-dager"
      enabled   = true
      prefix    = "daily/"
      condition = { type = "Age", max_age_seconds = 30 * 86400 }
    },
  ]
}

resource "cloudflare_r2_bucket_lifecycle" "backup" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.backup.name
  rules = [
    {
      id                                 = "Default Multipart Abort Rule"
      enabled                            = true
      conditions                         = { prefix = "" }
      abort_multipart_uploads_transition = { condition = { type = "Age", max_age = 7 * 86400 } }
    },
    {
      id                        = "backup-36-dager"
      enabled                   = true
      conditions                = { prefix = "backup/" }
      delete_objects_transition = { condition = { type = "Age", max_age = 36 * 86400 } }
    },
    {
      id                        = "daily-36-dager"
      enabled                   = true
      conditions                = { prefix = "daily/" }
      delete_objects_transition = { condition = { type = "Age", max_age = 36 * 86400 } }
    },
  ]
}

# Samme Google-innlogging som Flylogg. Identitetsleverandøren eies av infra/ i flights; her brukes bare id-en.
# Fordi begge appene er i samme Access-team, gjelder én innlogging for begge.
resource "cloudflare_zero_trust_access_policy" "login" {
  account_id       = var.account_id
  name             = "wx: innlogging med Google"
  decision         = "allow"
  session_duration = var.session_duration
  include = [{
    login_method = { id = var.google_idp_id }
  }]
}

# Access står foran /api/, der alle målinger, stasjoner og kilder kommer fra. Forsiden og de statiske filene er åpne
# og viser ingen data (som i Flylogg); «Logg inn med Google» går til /api/login. Workeren sjekker JWT-en fra Access
# på hver forespørsel og avgjør hvem som har tilgang (src/access.js). Andre får 403.
resource "cloudflare_zero_trust_access_application" "site" {
  account_id                 = var.account_id
  name                       = "wx"
  type                       = "self_hosted"
  domain                     = "${var.hostname}/api"
  destinations               = [{ type = "public", uri = "${var.hostname}/api" }]
  allowed_idps               = [var.google_idp_id]
  auto_redirect_to_identity  = true
  app_launcher_visible       = false
  session_duration           = var.session_duration
  http_only_cookie_attribute = true
  same_site_cookie_attribute = "lax"
  enable_binding_cookie      = false
  policies = [{
    id         = cloudflare_zero_trust_access_policy.login.id
    precedence = 1
  }]
}

# API-et og MCP med token (hn_ fra Konto, beslutning 0010) må nås av programmer uten innlogging i nettleseren. Access slipper
# /api/token/ og /api/mcp forbi; den mer spesifikke stien vinner over /api. Workeren godtar bare Bearer-token der og
# avviser alt annet selv (src/tokenapi.js). Uten token kommer ingenting ut.
resource "cloudflare_zero_trust_access_policy" "token_bypass" {
  account_id = var.account_id
  name       = "wx: API med token"
  decision   = "bypass"
  include = [{
    everyone = {}
  }]
}

resource "cloudflare_zero_trust_access_application" "token_api" {
  account_id = var.account_id
  name       = "wx: API med token"
  type       = "self_hosted"
  domain     = "${var.hostname}/api/token"
  destinations = [
    { type = "public", uri = "${var.hostname}/api/token" },
    { type = "public", uri = "${var.hostname}/api/mcp" },
  ]
  app_launcher_visible = false
  policies = [{
    id         = cloudflare_zero_trust_access_policy.token_bypass.id
    precedence = 1
  }]
}
