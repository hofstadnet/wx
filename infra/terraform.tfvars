# Verdier som ikke avhenger av hvor tjenesten kjører. Konto, adresse og innlogging kommer fra repovariablene
# (TF_VAR_account_id, TF_VAR_hostname, TF_VAR_google_idp_id i infra.yml), og passfrasen fra GitHub-miljøene.
d1_location      = "weur"
r2_location      = "WEUR"
session_duration = "24h"
raw_days         = 400
