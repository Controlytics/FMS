<#
  DB-09 (security audit 2026-12-10): the audit trail's key on an UPGRADED server.

  Setup writes AUDIT_CHAIN_KEY (48 random bytes, hex) and AUDIT_CHAIN_KEYED_FROM=1 on a fresh
  install, but an upgrade kept digilog.env as it was, so a server installed before the key
  existed (2026-07-25) stayed unkeyed for good, silently. The API now refuses to start in
  production without both (lib/hash-chain.ts auditChainKeyProblem), so upgrade.ps1 adds them.

  - Set-DigilogAuditChainKey adds what is missing and NEVER changes a key that is there: the
    rows already written with it verify only with it. KEYED_FROM = the chain position the next
    audit row will get (the API is stopped while this runs), so every row from there on must be
    a keyed one, and the rows before it keep verifying as they always did.
  - Get-DigilogAuditChainKeyProblem names a key that is there but unusable (shorter than 32
    characters). upgrade.ps1 stops on it before changing anything: replacing the key would break
    the rows signed with it, and the new API would refuse to start with it.

  Needs address-config.ps1 dot-sourced first (Get-DigilogEnvKey / Set-DigilogEnvKey).
#>

function New-DigilogAuditChainKey {
  $b = New-Object byte[] 48
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  -join ($b | ForEach-Object { $_.ToString('x2') })
}

function Get-DigilogAuditChainKeyProblem([string]$EnvFile) {
  $key = Get-DigilogEnvKey $EnvFile 'AUDIT_CHAIN_KEY'
  if ($key -and $key.Length -lt 32) { return 'AUDIT_CHAIN_KEY in digilog.env is shorter than 32 characters' }
  return $null
}

<#
  Returns what it did: 'kept' (both there), 'added-key' (a new key and its start position) or
  'added-start' (the key was there, its start position was missing). -DryRun writes nothing.
#>
function Set-DigilogAuditChainKey([string]$EnvFile, [long]$NextPosition, [switch]$DryRun) {
  $key = Get-DigilogEnvKey $EnvFile 'AUDIT_CHAIN_KEY'
  $from = Get-DigilogEnvKey $EnvFile 'AUDIT_CHAIN_KEYED_FROM'
  $fromOk = ($null -ne $from) -and ($from -match '^\d+$')
  if ($key -and $fromOk) { return 'kept' }
  if ($NextPosition -lt 1) { throw "Set-DigilogAuditChainKey: the next audit chain position must be 1 or more (got $NextPosition)" }
  if (-not $key) {
    if (-not $DryRun) {
      Set-DigilogEnvKey $EnvFile 'AUDIT_CHAIN_KEY' (New-DigilogAuditChainKey)
      Set-DigilogEnvKey $EnvFile 'AUDIT_CHAIN_KEYED_FROM' "$NextPosition"
    }
    return 'added-key'
  }
  if (-not $DryRun) { Set-DigilogEnvKey $EnvFile 'AUDIT_CHAIN_KEYED_FROM' "$NextPosition" }
  return 'added-start'
}
