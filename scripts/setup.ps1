<#
  Oppsett av GitHub for værtjenesten. Kjøres én gang på PC-en (PowerShell 7 eller Windows PowerShell 5.1), og kan
  kjøres på nytt: det som alt finnes, hoppes over.

    gh auth login        # første gang, logg inn som eieren av repoet
    pwsh -File scripts/setup.ps1        # eller: powershell -ExecutionPolicy Bypass -File scripts\setup.ps1

  Det skriptet gjør:
    1. Lager miljøene tofu-plan, cloudflare og production, som bare main kan bruke. cloudflare krever din godkjenning,
       så ingen endring i Cloudflare skjer før du har sett planen.
    2. Spør om repovariablene som mangler (konto, adresse, Access-team, Google-innloggingen, bøtta for state).
    3. Lager passfrasen til state (TOFU_STATE_PASSPHRASE) hvis den mangler, legger den i begge infra-miljøene og
       kopierer den til utklippstavlen, så du kan lagre den i passordbehandleren.
    4. Lager ikke tokenene i Cloudflare: fornyeren (hofstadnet/token-rotator) lager dem fra tokens.json der, som er
       den eneste lista over rettighetene. Skriptet sier hvordan de lages for hånd.
    5. Spør om de andre hemmelighetene som mangler, én gang. Det du skriver, vises ikke og lagres ikke på PC-en.
    6. Setter TOFU_ENABLED til true og tilbyr å starte infra.
  Ingen verdier står i repoet. Med -Replace spør skriptet også om hemmeligheter som alt finnes.
#>
param(
  [string]$Repo = '',
  [switch]$Replace
)
# Continue, ikke Stop: i Windows PowerShell 5.1 blir feilmeldinger fra gh på stderr ellers en stoppende feil før
# skriptet rekker å lese svaret. Hvert kall sjekker $LASTEXITCODE, og throw stopper alltid.
$ErrorActionPreference = 'Continue'
# Det som sendes til gh, skal være UTF-8 uten BOM, uansett tegnsett i konsollen. Windows PowerShell 5.1 legger ellers
# en BOM foran det som går gjennom et rør når konsollen står i UTF-8, og GitHub avviser JSON-en.
$utf8 = New-Object System.Text.UTF8Encoding $false
$OutputEncoding = $utf8
[Console]::OutputEncoding = $utf8

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'Fant ikke gh. Installer GitHub CLI: winget install GitHub.cli' }
gh auth status *> $null
if ($LASTEXITCODE -ne 0) { throw 'Ikke logget inn i gh. Kjør: gh auth login' }

function Invoke-Gh([string]$Method, [string]$Path, $Body) {
  $ghArgs = @('api', '-X', $Method, $Path, '-H', 'Accept: application/vnd.github+json')
  if ($null -ne $Body) {
    # Via en midlertidig fil uten BOM, ikke gjennom røret
    $tmp = [IO.Path]::GetTempFileName()
    try {
      [IO.File]::WriteAllText($tmp, ($Body | ConvertTo-Json -Depth 5 -Compress), $utf8)
      $out = gh @ghArgs --input $tmp 2>&1
    } finally { Remove-Item -Force $tmp -ErrorAction SilentlyContinue }
  } else {
    $out = gh @ghArgs 2>&1
  }
  return @{ ok = ($LASTEXITCODE -eq 0); out = ($out -join "`n") }
}

# Repoet: det du står i, med mindre -Repo er gitt
if (-not $Repo) { $Repo = gh repo view --json nameWithOwner --jq '.nameWithOwner' 2>$null }
if (-not $Repo) { throw 'Fant ikke repoet. Kjør skriptet i mappen til repoet, eller gi -Repo eier/navn.' }
Write-Host "Repo: $Repo"

# Hvem du er, så du kan stå som godkjenner av cloudflare
$me = gh api user --jq '.id' 2>$null
if (-not $me) { throw 'Fikk ikke lest brukeren din fra GitHub.' }

# 1. Miljøene
$envs = [ordered]@{
  'tofu-plan'  = @{ reviewers = $false }
  'cloudflare' = @{ reviewers = $true }
  'production' = @{ reviewers = $false }
}
foreach ($name in $envs.Keys) {
  $body = @{ deployment_branch_policy = @{ protected_branches = $false; custom_branch_policies = $true } }
  if ($envs[$name].reviewers) { $body.reviewers = @(@{ type = 'User'; id = [int64]$me }) }
  $r = Invoke-Gh 'PUT' "repos/$Repo/environments/$name" $body
  if (-not $r.ok) {
    $private = (gh api "repos/$Repo" --jq '.private') -eq 'true'
    if ($private) {
      Write-Host ''
      Write-Host "Fikk ikke laget miljøet $name. Private repoer har ikke miljøer på GitHub Free."
      Write-Host 'Kildene ligger ikke i repoet, så det kan gjøres offentlig uten å vise dem.'
      $svar = Read-Host 'Gjøre repoet offentlig nå? (j/n)'
      if ($svar -match '^[jJyY]') {
        gh repo edit $Repo --visibility public --accept-visibility-change-consequences
        if ($LASTEXITCODE -ne 0) { throw 'Fikk ikke gjort repoet offentlig.' }
        $r = Invoke-Gh 'PUT' "repos/$Repo/environments/$name" $body
      }
    }
    if (-not $r.ok) { throw "Fikk ikke laget miljøet $name`: $($r.out)" }
  }
  # Bare main. Finnes regelen fra før, svarer GitHub med en feil som kan overses.
  $null = Invoke-Gh 'POST' "repos/$Repo/environments/$name/deployment-branch-policies" @{ name = 'main'; type = 'branch' }
  Write-Host "Miljøet $name er klart (bare main$(if ($envs[$name].reviewers) { ', krever din godkjenning' }))."
}

function Get-SecretNames([string]$EnvName) {
  # Feiler oppslaget, stopper skriptet: ellers ville det tro at hemmelighetene mangler og lage dem på nytt (for
  # eksempel en ny passfrase, som gjør state uleselig). Et miljø som er nytt og tomt, gir en tom liste uten feil.
  $names = gh secret list --repo $Repo --env $EnvName --json name --jq '.[].name' 2>$null
  if ($LASTEXITCODE -ne 0) { throw "Fikk ikke lest hemmelighetene i miljøet $EnvName. Sjekk at gh er innlogget med tilgang til repoet." }
  return @($names)
}
$existing = @{}
foreach ($name in $envs.Keys) { $existing[$name] = Get-SecretNames $name }

function Set-Secret([string]$Name, [string]$Value, [string[]]$EnvNames) {
  foreach ($e in $EnvNames) {
    # --body, ikke røret: et rør kan legge til BOM eller linjeskift, og da blir hemmeligheten feil uten feilmelding
    gh secret set $Name --repo $Repo --env $e --body $Value 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Fikk ikke lagret $Name i $e." }
  }
  Write-Host "  $Name lagret i $($EnvNames -join ', ')."
}

function Read-Secret([string]$Prompt) {
  $s = Read-Host -AsSecureString $Prompt
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

# 2. Repovariablene: oppsettet for nettstedet, som ikke står i repoet. Ikke hemmelige. Står de i github.json i
#    hofstadnet/operations, settes de også derfra.
$vars = @(
  @{ name = 'CLOUDFLARE_ACCOUNT_ID'; help = 'Id-en til Cloudflare-kontoen (32 tegn, står i adressen i dashbordet)' },
  @{ name = 'WX_HOSTNAME'; help = 'Adressen tjenesten skal svare på, f.eks. wx.eksempel.no' },
  @{ name = 'ACCESS_TEAM_DOMAIN'; help = 'Access-teamet, <navn>.cloudflareaccess.com (samme som Flylogg)' },
  @{ name = 'GOOGLE_IDP_ID'; help = 'Id-en til Google-innloggingen i Access (Zero Trust → Settings → Authentication)' },
  @{ name = 'TOFU_STATE_BUCKET'; help = 'R2-bøtta der state ligger (samme som flights)' }
)
$have = @(gh variable list --repo $Repo --json name --jq '.[].name' 2>$null)
Write-Host ''
Write-Host 'Repovariablene:'
foreach ($v in $vars) {
  if (-not $Replace -and $have -contains $v.name) { Write-Host "  $($v.name) finnes, hopper over."; continue }
  $value = (Read-Host "  $($v.name): $($v.help)").Trim()
  if (-not $value) { throw "$($v.name) kan ikke være tom." }
  gh variable set $v.name --repo $Repo --body $value | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Fikk ikke satt $($v.name)." }
}
function Get-Var([string]$Name) {
  $v = gh variable get $Name --repo $Repo 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $v) { throw "Fikk ikke lest repovariabelen $Name." }
  return "$v".Trim()
}
$accountId = Get-Var 'CLOUDFLARE_ACCOUNT_ID'
$hostname = Get-Var 'WX_HOSTNAME'
$bucket = Get-Var 'TOFU_STATE_BUCKET'

function Get-Sha256Hex([string]$Text) {
  $h = [Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))
  return -join ($h | ForEach-Object { $_.ToString('x2') })
}

# 3. Passfrasen til state, lages her og vises aldri
$pass = 'TOFU_STATE_PASSPHRASE'
$passEnvs = @('tofu-plan', 'cloudflare')
$passphrase = $null
if ($Replace -or ($passEnvs | Where-Object { $existing[$_] -notcontains $pass })) {
  if ($existing['tofu-plan'] -contains $pass -or $existing['cloudflare'] -contains $pass) {
    Write-Host "  $pass finnes i ett av miljøene. Skriv den samme, så begge har lik verdi."
    $passphrase = Read-Secret $pass
  } else {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $passphrase = [Convert]::ToBase64String($bytes)
    Set-Clipboard -Value $passphrase
    Write-Host "  Ny $pass er laget og kopiert til utklippstavlen. Lagre den i passordbehandleren nå."
    Read-Host '  Trykk Enter når den er lagret' | Out-Null
    Set-Clipboard -Value ' '
  }
  if (-not $passphrase) { throw "$pass kan ikke være tom." }
  Set-Secret $pass $passphrase $passEnvs
}

# 4. Tokenene i Cloudflare lages ikke her. Fornyeren (hofstadnet/token-rotator) lager og fornyer dem fra tokens.json
#    der, som er den eneste lista over rettighetene. Mangler noen, lager fornyeren dem neste natt, eller de lages nå
#    for hånd fra samme liste med scripts/tokens.mjs der.
$repoName = $Repo.Split('/')[-1]
Write-Host ''
Write-Host 'Tokenene i Cloudflare lages av fornyeren fra tokens.json i hofstadnet/token-rotator, ikke her.'
Write-Host '  Mangler noen, lager fornyeren dem neste natt. Vil du ha dem nå, lag et oppstartstoken i Cloudflare'
Write-Host '  (Account API Tokens Edit og Zone Read, utløp 1 dag) og kjør:'
Write-Host "    cd D:\git\hofstadnet\token-rotator; git pull; npm.cmd ci; node scripts\tokens.mjs --repo $repoName --account $accountId"
$passphrase = $null

# 5. De andre hemmelighetene
$secrets = @(
  @{ name = 'OWNER_EMAIL'; envs = @('production'); help = 'E-postadressen din, samme som i flights'; required = $true },
  @{ name = 'USER_AGENT'; envs = @('production'); help = 'Navnet hentingen oppgir, med en kontaktadresse (noen kilder krever det)'; required = $true },
  @{ name = 'FEED_KEYS'; envs = @('production'); help = 'Nøklene til kildene som JSON, {"NAVN":"verdi"}, med navnene fra auth_keys i databasen (Enter = ingen)'; required = $false },
  @{ name = 'VISION_KEY'; envs = @('production'); help = 'Nøkkelen til bildevurderingen av kamerabildene (Enter = av)'; required = $false },
  @{ name = 'AI_TEXT_KEY'; envs = @('production'); help = 'Nøkkelen til «Dagen forklart» på Flyvær (Enter = av)'; required = $false },
  @{ name = 'ALERT_TO'; envs = @('production'); help = 'Adressen som får varsel på e-post, bekreftet i e-postrutingen hos Cloudflare (Enter = ingen)'; required = $false }
)
$existing['production'] = Get-SecretNames 'production'
Write-Host ''
Write-Host 'Hemmelighetene (det du skriver, vises ikke):'
foreach ($s in $secrets) {
  $missing = @($s.envs | Where-Object { $existing[$_] -notcontains $s.name })
  if (-not $Replace -and $missing.Count -eq 0) { Write-Host "  $($s.name) i $($s.envs -join ', ') finnes, hopper over."; continue }
  $targets = if ($Replace) { $s.envs } else { $missing }
  $value = Read-Secret "  $($s.name): $($s.help)"
  if (-not $value) {
    if ($s.required) { throw "$($s.name) kan ikke være tom." }
    Write-Host "  $($s.name) hoppet over."
    continue
  }
  Set-Secret $s.name $value $targets
  $value = $null
}

gh variable set TOFU_ENABLED --repo $Repo --body true | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Fikk ikke satt TOFU_ENABLED.' }
Write-Host ''
Write-Host 'TOFU_ENABLED er satt.'
$svar = Read-Host 'Starte infra nå? (j/n)'
if ($svar -match '^[jJyY]') {
  gh workflow run infra.yml --repo $Repo --ref main
  if ($LASTEXITCODE -ne 0) { throw 'Fikk ikke startet infra.yml.' }
  Write-Host 'Infra er startet.'
} else {
  Write-Host "Start den senere med: gh workflow run infra.yml --repo $Repo --ref main"
}
Write-Host "Godkjenn apply på https://github.com/$Repo/actions/workflows/infra.yml bare hvis planen viser"
Write-Host 'at den bare legger til (0 to change, 0 to destroy). Første gang: 5 to add. Etter apply publiseres siden av seg selv.'
