# Local replacement for the CI deployment checks (use it when GitHub Actions is unavailable).
# Run from the repository root with Docker Desktop running:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy/verify-local.ps1
# Options: -SkipCode (skip lint, format, typecheck, tests, build)  -KeepRunning (leave the stack up)
param(
  [switch]$SkipCode,
  [switch]$KeepRunning,
  [string]$Origin = 'http://127.0.0.1:3000'
)

$ErrorActionPreference = 'Continue'
$results = New-Object System.Collections.ArrayList
$dc = @('scripts/deploy/deploy.mjs', 'compose')

function Run {
  $exe = $args[0]
  $rest = @()
  if ($args.Count -gt 1) { $rest = $args[1..($args.Count - 1)] }
  & $exe @rest
  if ($LASTEXITCODE -ne 0) { throw "$exe exited with code $LASTEXITCODE" }
}

function Step([string]$Name, [scriptblock]$Body) {
  Write-Host "== $Name" -ForegroundColor Cyan
  $ok = $true
  try { & $Body } catch { $ok = $false; Write-Host $_ -ForegroundColor Red }
  $label = 'FAIL'
  if ($ok) { $label = 'PASS' }
  [void]$results.Add([pscustomobject]@{ Step = $Name; Result = $label })
}

function Assert-Health {
  $r = Invoke-RestMethod "$Origin/api/v1/health" -TimeoutSec 10
  if ($r.status -ne 'ok') { throw 'Health endpoint did not return ok.' }
}

# One set of disposable accounts is created once. After every restart "verify" signs in again and
# reuses the old token, which proves that the database and the JWT key survived.
$state = Join-Path ([System.IO.Path]::GetTempPath()) 'tracemate-verify-state.json'

function Wait-Smoke {
  for ($i = 1; $i -le 20; $i++) {
    & node scripts/deploy/smoke.mjs verify $Origin $state
    if ($LASTEXITCODE -eq 0) { return }
    Start-Sleep -Seconds 3
  }
  throw 'The restart check kept failing.'
}

if (-not $SkipCode) {
  Step 'Lint' { Run npm run lint }
  Step 'Format check' { Run npm run format:check }
  Step 'Type check' { Run npm run typecheck }
  Step 'Unit tests' { Run npm test }
  Step 'Build' { Run npm run build }
}

Step 'Create private configuration' { Run npm run deploy:init }
Step 'Compose file is valid' { Run node @dc config --quiet }
Step 'Build image, migrate and start the API' { Run npm run deploy:up }
Step 'Health endpoint' { Assert-Health }
Step 'Accounts, auth, project isolation, no secrets in logs' { Run npm run deploy:smoke }
Step 'Create persistent test accounts' { Run node scripts/deploy/smoke.mjs seed $Origin $state }
Step 'Restart the API, data kept' { Run node @dc restart api; Wait-Smoke }
Step 'Stop all, start again, data kept' { Run npm run deploy:down; Run npm run deploy:up; Wait-Smoke }
Step 'Redis down: API stays healthy' {
  Run node @dc stop redis
  Assert-Health
  Wait-Smoke
  Run node @dc up -d redis
}
Step 'PostgreSQL down: API stays up, then recovers' {
  Run node @dc stop postgres
  Assert-Health
  Run node @dc start postgres
  Run node @dc restart api
  Wait-Smoke
}
Step 'Graceful stop exits with code 0' {
  Run node @dc stop api
  $code = (& docker inspect -f '{{.State.ExitCode}}' tracemate-server-api-1)
  if ($code -ne '0') { throw "API exit code was $code." }
  Run node @dc up -d api
  Wait-Smoke
}
Step 'Invalid DATABASE_URL is refused' {
  & docker run --rm -e DATABASE_URL=not-a-url tracemate-api:local 2>&1 | Out-Null
  if ($LASTEXITCODE -eq 0) { throw 'The API started with an invalid DATABASE_URL.' }
}

Remove-Item $state -ErrorAction SilentlyContinue
if (-not $KeepRunning) { & npm run deploy:down | Out-Null }

Write-Host ''
$results | Format-Table -AutoSize
if ($results | Where-Object { $_.Result -eq 'FAIL' }) { Write-Host 'RESULT: FAILED' -ForegroundColor Red; exit 1 }
Write-Host 'RESULT: ALL PASSED' -ForegroundColor Green
