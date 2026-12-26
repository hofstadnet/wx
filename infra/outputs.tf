# Verdiene som skal inn i wrangler.jsonc etter første apply. Ingen av dem er hemmelige.
output "d1_database_id" {
  description = "Publiseringen henter den selv (ci.yml)."
  value       = cloudflare_d1_database.wx.id
}

output "fc_database_id" {
  description = "Databasen til varselmodulen. Publiseringen henter den selv (ci.yml)."
  value       = cloudflare_d1_database.fc.id
}

output "access_aud" {
  description = "Mottakeren (aud) i JWT-en fra Access. Publiseringen henter den selv (ci.yml)."
  value       = cloudflare_zero_trust_access_application.site.aud
}
