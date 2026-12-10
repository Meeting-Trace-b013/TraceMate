param(
  [switch]$Local,
  [string]$Python,
  [string]$Output
)
$ErrorActionPreference = 'Stop'
$RunnerArguments = @()
if ($Local) { $RunnerArguments += '--local' }
if ($Python) { $RunnerArguments += @('--python', $Python) }
if ($Output) { $RunnerArguments += @('--output', $Output) }
Push-Location (Join-Path $PSScriptRoot '../..')
try {
  & node scripts/acceptance/run.mjs @RunnerArguments
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
