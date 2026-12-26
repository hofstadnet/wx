terraform {
  required_version = ">= 1.10"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "5.29.0"
    }
  }

  # State ligger i en R2-bøtte under nøkkelen wx/terraform.tfstate. Bøtta og kontoen står ikke her: infra.yml lager
  # state.tfbackend fra repovariablene TOFU_STATE_BUCKET og CLOUDFLARE_ACCOUNT_ID (tofu init -backend-config=...).
  # Nøklene kommer fra miljøvariablene AWS_ACCESS_KEY_ID og AWS_SECRET_ACCESS_KEY (et R2-token som bare har tilgang til
  # bøtta).
  backend "s3" {
    key                         = "wx/terraform.tfstate"
    region                      = "auto"
    use_path_style              = true
    use_lockfile                = true
    skip_credentials_validation = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_metadata_api_check     = true
    skip_s3_checksum            = true
  }

  # State og planer krypteres før de forlater maskinen (AES-GCM, nøkkel fra passfrasen i TF_VAR_state_passphrase).
  encryption {
    key_provider "pbkdf2" "passphrase" {
      passphrase = var.state_passphrase
    }
    method "aes_gcm" "default" {
      keys = key_provider.pbkdf2.passphrase
    }
    state {
      method   = method.aes_gcm.default
      enforced = true
    }
    plan {
      method   = method.aes_gcm.default
      enforced = true
    }
  }
}

# API-tokenet kommer fra miljøvariabelen CLOUDFLARE_API_TOKEN
provider "cloudflare" {}
