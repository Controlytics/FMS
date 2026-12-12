<#
  DB-10 (security audit 2026-12-10): the key the e-mail, SMS and directory (LDAP) passwords are
  stored scrambled with (apps/api/src/lib/config-secrets.ts).

  Setup writes CONFIG_SECRET_KEY (48 random bytes, hex) into digilog.env on a fresh install. An
  upgrade, or a reinstall over a kept digilog.env, adds it when it is missing. The API refuses to
  start in production without it (configSecretKeyProblem), and at its first start with the key it
  scrambles the passwords still stored as typed.

  - Set-DigilogConfigSecretKey adds a missing key and NEVER changes one that is there: the
    passwords stored with it open only with it. A changed key = every stored e-mail, SMS and
    directory password must be typed again.
  - Get-DigilogConfigSecretKeyProblem names a key that is there but unusable (shorter than 32
    characters). upgrade.ps1 stops on it before changing anything: the new API would refuse to
    start with it, and replacing it would lose the passwords stored with it.

  The key is not in the database: a copy of the database or a backup alone does not give the
  passwords. Back up digilog.env with the backups: a server rebuilt without this key needs every
  e-mail, SMS and directory password typed again (the Super Admin dashboard names them).

  Needs address-config.ps1 dot-sourced first (Get-DigilogEnvKey / Set-DigilogEnvKey).
#>

function New-DigilogConfigSecretKey {
  $b = New-Object byte[] 48
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  -join ($b | ForEach-Object { $_.ToString('x2') })
}

function Get-DigilogConfigSecretKeyProblem([string]$EnvFile) {
  $key = Get-DigilogEnvKey $EnvFile 'CONFIG_SECRET_KEY'
  if ($key -and $key.Length -lt 32) { return 'CONFIG_SECRET_KEY in digilog.env is shorter than 32 characters' }
  return $null
}

<#
  Returns what it did: 'kept' (there) or 'added' (a new key). -DryRun writes nothing.
#>
function Set-DigilogConfigSecretKey([string]$EnvFile, [switch]$DryRun) {
  $key = Get-DigilogEnvKey $EnvFile 'CONFIG_SECRET_KEY'
  if ($key) { return 'kept' }
  if (-not $DryRun) { Set-DigilogEnvKey $EnvFile 'CONFIG_SECRET_KEY' (New-DigilogConfigSecretKey) }
  return 'added'
}
