# SPDX-License-Identifier: GPL-3.0-or-later
# Exercises the signing entrypoint with no network access or signing authority.

$ErrorActionPreference = 'Stop'
$env:SIGNTOOL_PATH = 'Invoke-FixtureSignTool'
$env:ARTIFACT_SIGNING_DLIB = 'fixture-dlib'
$env:ARTIFACT_SIGNING_METADATA = 'fixture-metadata'
$env:WINDOWS_SIGNING_DESCRIPTION = 'OIDC regression fixture'
$env:AZURE_CLIENT_ID = 'fixture-client'
$env:AZURE_TENANT_ID = 'fixture-tenant'
$env:ACTIONS_ID_TOKEN_REQUEST_URL = 'https://oidc.invalid/?fixture=1'
$env:ACTIONS_ID_TOKEN_REQUEST_TOKEN = 'fixture-bearer'

function Invoke-RestMethod {
  param([switch]$UseBasicParsing, [int]$TimeoutSec, [string]$Uri, [hashtable]$Headers)
  $state.Requests.Add(@{ Uri = $Uri; Authorization = $Headers.Authorization; Timeout = $TimeoutSec })
  $response = $state.Responses.Dequeue()
  if ($response -is [Exception]) { throw $response }
  $response
}

function Invoke-FixtureSignTool {
  $state.SignedTokens.Add([IO.File]::ReadAllText($env:AZURE_FEDERATED_TOKEN_FILE))
  $global:LASTEXITCODE = $state.SigningResults.Dequeue()
}

function Start-Sleep([int]$Seconds) {
  $state.Delays.Add($Seconds)
}

function Test-SigningCase($Case) {
  $state = @{
    Requests = [Collections.Generic.List[object]]::new()
    SignedTokens = [Collections.Generic.List[string]]::new()
    Delays = [Collections.Generic.List[int]]::new()
    Responses = [Collections.Queue]::new($Case.Responses)
    SigningResults = [Collections.Queue]::new($Case.SigningResults)
  }
  $messages = [Collections.Generic.List[string]]::new()
  $failure = $null
  try {
    & (Join-Path $PSScriptRoot 'sign-windows.ps1') $fixture 6>&1 |
      ForEach-Object { $messages.Add([string]$_) }
  } catch {
    $failure = $_.Exception.Message
  }

  if ($failure -ne $Case.Failure) { throw "$($Case.Name) returned an unexpected error: $failure" }
  if ($state.Requests.Count -ne $Case.Responses.Count) { throw "$($Case.Name) used the wrong number of OIDC requests" }
  foreach ($request in $state.Requests) {
    if ($request.Uri -ne "$env:ACTIONS_ID_TOKEN_REQUEST_URL&audience=api%3A%2F%2FAzureADTokenExchange" -or
        $request.Authorization -ne 'Bearer fixture-bearer' -or $request.Timeout -ne 30) {
      throw "$($Case.Name) changed the OIDC request contract"
    }
  }
  if (($state.SignedTokens -join ',') -ne ($Case.SignedTokens -join ',')) {
    throw "$($Case.Name) provided unexpected tokens to SignTool"
  }
  if (($state.Delays -join ',') -ne ($Case.Delays -join ',')) { throw "$($Case.Name) used unexpected retry delays" }
  if (($messages -join ' ') -match 'fixture-(bearer|request-error|token)') {
    throw "$($Case.Name) exposed credentials or raw request details in its logs"
  }
  if (Test-Path -LiteralPath $env:AZURE_FEDERATED_TOKEN_FILE) { throw "$($Case.Name) left behind a token file" }
}

$fixture = [IO.Path]::GetTempFileName()
$transient = [IO.IOException]::new('fixture-request-error')
$tokenA = @{ value = 'fixture-token-a' }
$tokenB = @{ value = 'fixture-token-b' }
try {
  Test-SigningCase @{
    Name = 'Request retries after a failed signing attempt'
    Responses = @($tokenA, $transient, $transient)
    SigningResults = @(1)
    SignedTokens = @($tokenA.value)
    Delays = @(10, 20)
    Failure = 'GitHub OIDC token request failed after 3 attempts.'
  }
  Test-SigningCase @{
    Name = 'Request and signing retries'
    Responses = @($transient, $tokenA, $tokenB)
    SigningResults = @(1, 0)
    SignedTokens = @($tokenA.value, $tokenB.value)
    Delays = @(10, 20)
  }
  Test-SigningCase @{
    Name = 'Exhausted request retries'
    Responses = @($transient, $transient, $transient)
    SigningResults = @()
    Delays = @(10, 20)
    Failure = 'GitHub OIDC token request failed after 3 attempts.'
  }
  foreach ($response in @(@{}, @{ value = '' }, @{ value = " `t" }, @{ value = 42 })) {
    Test-SigningCase @{
      Name = 'Unusable token response'
      Responses = @($response)
      SigningResults = @()
      Failure = 'GitHub OIDC response did not contain a usable token.'
    }
  }
} finally {
  Remove-Item -LiteralPath $fixture -Force -ErrorAction SilentlyContinue
}
Write-Host 'Windows signing OIDC retry, validation, and cleanup checks passed.'
