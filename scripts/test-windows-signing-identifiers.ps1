# SPDX-License-Identifier: GPL-3.0-or-later
# Exercise the setup entrypoint with no download or signing credentials.

$ErrorActionPreference = 'Stop'
$fixture = Join-Path ([IO.Path]::GetTempPath()) "scratchpad-signing-ids-$([Guid]::NewGuid())"
$env:RUNNER_TEMP = $fixture
$env:GITHUB_ENV = Join-Path $fixture 'github-env'
$env:ARTIFACT_SIGNING_ENDPOINT = 'https://eus.codesigning.azure.net'
$env:ARTIFACT_SIGNING_ACCOUNT = 'fixture-account'
$env:ARTIFACT_SIGNING_PROFILE = 'fixture-profile'
$clientId = 'abcdef01-2345-6789-ABCD-ef0123456789'
$tenantId = '01234567-89ab-CDEF-0123-456789abcdef'
$setupScript = Join-Path $PSScriptRoot 'setup-windows-signing.ps1'

function Invoke-WebRequest { throw 'Reached download with fixture identifiers' }

function Assert-SetupFailure([string]$Expected) {
  $failure = $null
  try { & $setupScript -Description 'Identifier validation fixture' } catch { $failure = $_.Exception.Message }
  if ($failure -cne $Expected) { throw "Expected '$Expected', got '$failure'" }
  if (Test-Path -LiteralPath $env:GITHUB_ENV) { throw 'Setup wrote workflow environment values' }
}

try {
  foreach ($invalid in @('fixture', "${clientId}`n", " ${clientId}")) {
    $env:AZURE_CLIENT_ID = $invalid
    $env:AZURE_TENANT_ID = $tenantId
    Assert-SetupFailure 'AZURE_CLIENT_ID must be an application client GUID'
    $env:AZURE_CLIENT_ID = $clientId
    $env:AZURE_TENANT_ID = $invalid
    Assert-SetupFailure 'AZURE_TENANT_ID must be a directory tenant GUID'
    if (Test-Path -LiteralPath $fixture) { throw 'Setup created the working directory with invalid identifiers' }
  }

  $env:AZURE_TENANT_ID = $tenantId
  Assert-SetupFailure 'Reached download with fixture identifiers'
} finally {
  Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host 'Windows signing identifier checks passed.'
