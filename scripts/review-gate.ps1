#requires -Version 7.4
<#
.SYNOPSIS
  Stage-Gate Read-Only Codex Review, Anti-Tamper Precheck, PR Opener & Resume State Runner.
.DESCRIPTION
  Enforces Gate 0..7 workflow for TaylorShiehUSI/hiking-club:
  - Uses pwsh 7.4+ and strict UTF-8 (no BOM) across Chinese paths, stdin prompts, and reports.
  - Stores pipeline-state.json and gate-XX-roundN.{md,verdict.json,events.jsonl,codex.log} outside the Git working tree.
  - For Gate 01..07 (across Review, OpenPR, ReviewAndOpenPR, and SyncMerge), unconditionally extracts and verifies
    all governance files byte-for-byte from approved origin/main (no public bypass parameter exists).
  - OpenPR independently re-runs prechecks and re-validates verdict JSON against locked schema, live Git SHAs,
    artifact SHA256 hashes, and Codex JSONL execution telemetry (.events.jsonl & .codex.log) to reject forged state files.
#>
[CmdletBinding()]
param(
  [ValidateSet('Review', 'OpenPR', 'ReviewAndOpenPR', 'SyncMerge', 'Status')]
  [string]$Action = 'Review',

  [ValidateSet('00', '01', '02', '03', '04', '05', '06', '07')]
  [string]$Gate = '00',

  [string]$RepoDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,

  [string]$RunnerDataDir = (Join-Path $env:LOCALAPPDATA 'hiking-club-gate-runner'),

  [int]$TimeoutSeconds = 480,

  [string[]]$ExternalEvidencePaths = @(),

  [string]$PRTitle = '',

  [string]$PRExtraNotes = '',

  [string]$NextGate = '',

  [string]$NextBranchName = '',

  [ValidateSet('None', 'ValidBlock', 'ValidPass', 'InvalidJson', 'SimulateTimeout', 'WrongSha')]
  [string]$StubMode = 'None'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8NoBom
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom

$GOVERNANCE_REL_PATHS = @(
  'AGENTS.md',
  'schemas/review-verdict.schema.json',
  'scripts/gate-rules.json',
  'scripts/review-prompt-template.md',
  'scripts/review-gate.ps1',
  'scripts/trusted-launcher.ps1'
)

function Write-Utf8File([string]$Path, [string]$Content) {
  $parent = Split-Path -Parent $Path
  if ($parent -and -not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Read-Utf8File([string]$Path) {
  return [System.IO.File]::ReadAllText($Path, $utf8NoBom)
}

function Get-StringSha256([string]$Text) {
  $bytes = $utf8NoBom.GetBytes($Text)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hashBytes = $sha.ComputeHash($bytes)
    return ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToUpperInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Get-NormalizedFileSha256([string]$Path) {
  $txt = (Read-Utf8File $Path) -replace "`r`n", "`n"
  return Get-StringSha256 $txt
}

function Invoke-Git([string[]]$GitArgs, [switch]$AllowFail) {
  $psi = [System.Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = 'git'
  $psi.WorkingDirectory = $RepoDir
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.StandardOutputEncoding = $utf8NoBom
  $psi.StandardErrorEncoding = $utf8NoBom

  $psi.ArgumentList.Add('-c')
  $psi.ArgumentList.Add('core.quotepath=false')
  foreach ($a in $GitArgs) {
    $psi.ArgumentList.Add($a)
  }

  $proc = [System.Diagnostics.Process]::Start($psi)
  $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
  $stderrTask = $proc.StandardError.ReadToEndAsync()
  $proc.WaitForExit()
  $stdout = $stdoutTask.GetAwaiter().GetResult()
  $stderr = $stderrTask.GetAwaiter().GetResult()

  if (-not $AllowFail -and $proc.ExitCode -ne 0) {
    throw "git $($GitArgs -join ' ') failed (exit $($proc.ExitCode)): $stderr"
  }
  return [PSCustomObject]@{
    ExitCode = $proc.ExitCode
    StdOut   = $stdout.TrimEnd("`r", "`n")
    StdErr   = $stderr.TrimEnd("`r", "`n")
  }
}

function Invoke-GitRawShow([string]$Spec) {
  $psi = [System.Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = 'git'
  $psi.WorkingDirectory = $RepoDir
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.StandardOutputEncoding = $utf8NoBom
  $psi.StandardErrorEncoding = $utf8NoBom
  $psi.ArgumentList.Add('show')
  $psi.ArgumentList.Add($Spec)

  $proc = [System.Diagnostics.Process]::Start($psi)
  $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
  $stderrTask = $proc.StandardError.ReadToEndAsync()
  $proc.WaitForExit()
  if ($proc.ExitCode -ne 0) {
    $err = $stderrTask.GetAwaiter().GetResult()
    throw "git show $Spec failed: $err"
  }
  return $stdoutTask.GetAwaiter().GetResult()
}

# Ensure out-of-worktree runner directories exist and verify they are OUTSIDE RepoDir
$resolvedRepo = (Resolve-Path -LiteralPath $RepoDir).Path.TrimEnd('\')
Set-Location -LiteralPath $resolvedRepo
New-Item -ItemType Directory -Force -Path $RunnerDataDir | Out-Null
$resolvedRunner = (Resolve-Path -LiteralPath $RunnerDataDir).Path.TrimEnd('\')

if ($resolvedRunner.StartsWith($resolvedRepo, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "SECURITY VIOLATION: RunnerDataDir ($resolvedRunner) must be OUTSIDE RepoDir ($resolvedRepo) so reports do not dirty HEAD."
}

$stateDir = Join-Path $resolvedRunner 'state'
$reportsDir = Join-Path $resolvedRunner 'reports'
New-Item -ItemType Directory -Force -Path $stateDir, $reportsDir | Out-Null
$stateFile = Join-Path $stateDir 'pipeline-state.json'

function Load-PipelineState {
  if (Test-Path -LiteralPath $stateFile) {
    return (Read-Utf8File $stateFile | ConvertFrom-Json -Depth 20 -AsHashtable)
  }
  return @{
    repo_dir     = $resolvedRepo
    current_gate = $Gate
    updated_at   = (Get-Date).ToString('o')
    gates        = @{}
  }
}

function Save-PipelineState([hashtable]$StateObj) {
  $StateObj['updated_at'] = (Get-Date).ToString('o')
  $json = $StateObj | ConvertTo-Json -Depth 20
  Write-Utf8File -Path $stateFile -Content $json
}

function Ensure-GateState([hashtable]$StateObj, [string]$GateId) {
  if (-not $StateObj['gates'].ContainsKey($GateId)) {
    $StateObj['gates'][$GateId] = @{
      gate_id             = $GateId
      round               = 0
      base_sha            = ''
      head_sha            = ''
      governance_rule_sha = ''
      execution_mode      = ''
      outcome_category    = ''
      latest_verdict      = ''
      evidence_status     = ''
      latest_report_path  = ''
      latest_json_path    = ''
      latest_events_path  = ''
      latest_log_path     = ''
      artifact_hashes     = @{}
      codex_thread_id     = ''
      finding_history     = @()
      pr_number           = $null
      pr_url              = ''
      pr_head_sha         = ''
      pr_base_sha         = ''
      merged              = $false
      merged_commit_sha   = ''
      rounds              = @()
    }
  }
  return $StateObj['gates'][$GateId]
}

# ============================================================================
# ACTION: STATUS
# ============================================================================
if ($Action -eq 'Status') {
  $st = Load-PipelineState
  $headNow = (Invoke-Git @('rev-parse', 'HEAD')).StdOut
  $branchNow = (Invoke-Git @('rev-parse', '--abbrev-ref', 'HEAD')).StdOut
  [PSCustomObject]@{
    RepoDir       = $resolvedRepo
    RunnerDataDir = $resolvedRunner
    StateFile     = $stateFile
    CurrentBranch = $branchNow
    CurrentHead   = $headNow
    PipelineState = $st
  } | ConvertTo-Json -Depth 15 | Write-Output
  exit 0
}

# ============================================================================
# NON-BYPASSABLE GOVERNANCE LOCK (Gate 01..07 across Review, OpenPR, ReviewAndOpenPR, SyncMerge)
# No public parameter can skip this block: we compute SHA256 of all 5 governance blobs directly
# from origin/main and verify that our own running script root ($PSScriptRoot/..) is outside RepoDir
# AND matches every single blob hash from origin/main. Otherwise we extract fresh blobs and re-exec!
# ============================================================================
$scriptRootParent = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path.TrimEnd('\')

# Defense-in-depth root-of-trust guard (G00-006 & G00-007):
# For ALL Gates 00..07, review-gate.ps1 MUST ONLY execute from an out-of-worktree trusted directory
# (%LOCALAPPDATA%\hiking-club-gate-runner\bin\ for Gate 00 pre-merge bootstrap, or %TEMP%\hiking-trusted-gov-*
# extracted from origin/main for post-merge Gate 00 & Gate 01..07).
# Direct execution of the candidate working-tree scripts/review-gate.ps1 is strictly forbidden in ALL gates!
if ($scriptRootParent.Equals($resolvedRepo, [System.StringComparison]::OrdinalIgnoreCase)) {
  [Console]::Error.WriteLine("DIRECT WORKTREE EXECUTION FORBIDDEN FOR GATE $Gate`: Candidate worktree scripts must NEVER execute. Invoke out-of-worktree trusted launcher '%LOCALAPPDATA%\hiking-club-gate-runner\bin\invoke-gate.ps1' instead.")
  exit 2
}

if ($Gate -ne '00' -and $Action -in @('Review', 'OpenPR', 'ReviewAndOpenPR', 'SyncMerge')) {
  $fetchGov = Invoke-Git @('fetch', 'origin', 'main') -AllowFail
  if ($fetchGov.ExitCode -ne 0) {
    [Console]::Error.WriteLine("CLI_EXECUTION_ERROR: Failed to fetch origin/main for governance verification: $($fetchGov.StdErr)")
    exit 3
  }
  $approvedBaseSha = (Invoke-Git @('rev-parse', 'origin/main')).StdOut
  $candidateHeadSha = (Invoke-Git @('rev-parse', 'HEAD')).StdOut

  $govDiff = (Invoke-Git (@('diff', '--name-only', "$approvedBaseSha..$candidateHeadSha", '--') + $GOVERNANCE_REL_PATHS)).StdOut
  if (-not [string]::IsNullOrWhiteSpace($govDiff)) {
    $st = Load-PipelineState
    $gs = Ensure-GateState $st $Gate
    $gs['round'] = [int]$gs['round'] + 1
    $gs['base_sha'] = $approvedBaseSha
    $gs['head_sha'] = $candidateHeadSha
    $gs['governance_rule_sha'] = $approvedBaseSha
    $gs['execution_mode'] = if ($StubMode -eq 'None') { 'REAL_CODEX_CLI' } else { 'STUB_TEST' }
    $gs['outcome_category'] = 'PRECHECK_FAILED'
    $gs['latest_verdict'] = 'BLOCK'
    $repPath = Join-Path $reportsDir ("gate-{0}-round{1}.md" -f $Gate, $gs['round'])
    Write-Utf8File -Path $repPath -Content ("# Gate {0} Round {1} — PRECHECK_FAILED ({2})`n`nCandidate branch modified locked governance files:`n{3}" -f $Gate, $gs['round'], $Action, $govDiff)
    $gs['latest_report_path'] = $repPath
    Save-PipelineState $st
    [Console]::Error.WriteLine("GOVERNANCE TAMPER BLOCKED ($Action): Candidate branch modified locked governance files:`n$govDiff")
    exit 2
  }

  # Fetch canonical governance blobs from origin/main and compute normalized SHA256
  $canonicalBlobs = @{}
  $canonicalHashes = @{}
  foreach ($gp in $GOVERNANCE_REL_PATHS) {
    $rawBlob = Invoke-GitRawShow "${approvedBaseSha}:${gp}"
    $normBlob = $rawBlob -replace "`r`n", "`n"
    $canonicalBlobs[$gp] = $normBlob
    $canonicalHashes[$gp] = Get-StringSha256 $normBlob
  }

  # Verify whether current executing script tree is ALREADY an exact verified extraction outside RepoDir
  $isVerifiedLockedCopy = (-not $scriptRootParent.Equals($resolvedRepo, [System.StringComparison]::OrdinalIgnoreCase))
  if ($isVerifiedLockedCopy) {
    foreach ($gp in $GOVERNANCE_REL_PATHS) {
      $localGovFile = Join-Path $scriptRootParent ($gp -replace '/', '\')
      if (-not (Test-Path -LiteralPath $localGovFile)) {
        $isVerifiedLockedCopy = $false
        break
      }
      $localHash = Get-NormalizedFileSha256 $localGovFile
      if ($localHash -ne $canonicalHashes[$gp]) {
        $isVerifiedLockedCopy = $false
        break
      }
    }
  }

  if (-not $isVerifiedLockedCopy) {
    $uniqueGovDir = Join-Path ([System.IO.Path]::GetTempPath()) ("hiking-locked-gov-{0}-{1}" -f $approvedBaseSha.Substring(0, 12), [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path (Join-Path $uniqueGovDir 'scripts'), (Join-Path $uniqueGovDir 'schemas') | Out-Null
    try {
      foreach ($gp in $GOVERNANCE_REL_PATHS) {
        Write-Utf8File -Path (Join-Path $uniqueGovDir ($gp -replace '/', '\')) -Content $canonicalBlobs[$gp]
      }
      $pwshExe = (Get-Process -Id $PID).Path
      $reArgs = @(
        '-NoProfile',
        '-File', (Join-Path $uniqueGovDir 'scripts\review-gate.ps1'),
        '-Action', $Action,
        '-Gate', $Gate,
        '-RepoDir', $resolvedRepo,
        '-RunnerDataDir', $resolvedRunner,
        '-TimeoutSeconds', $TimeoutSeconds,
        '-StubMode', $StubMode
      )
      if ($ExternalEvidencePaths.Count -gt 0) {
        $reArgs += '-ExternalEvidencePaths'
        $reArgs += ($ExternalEvidencePaths -join ',')
      }
      if (-not [string]::IsNullOrWhiteSpace($PRTitle)) {
        $reArgs += @('-PRTitle', $PRTitle)
      }
      if (-not [string]::IsNullOrWhiteSpace($PRExtraNotes)) {
        $reArgs += @('-PRExtraNotes', $PRExtraNotes)
      }
      if (-not [string]::IsNullOrWhiteSpace($NextGate)) {
        $reArgs += @('-NextGate', $NextGate)
      }
      if (-not [string]::IsNullOrWhiteSpace($NextBranchName)) {
        $reArgs += @('-NextBranchName', $NextBranchName)
      }
      & $pwshExe @reArgs
      exit $LASTEXITCODE
    } finally {
      if (Test-Path -LiteralPath $uniqueGovDir) {
        Remove-Item -LiteralPath $uniqueGovDir -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
  }
}

$govRoot = $scriptRootParent

# ============================================================================
# SHARED HELPER: Verify Gate Prechecks & Real Codex Telemetry Artifacts
# ============================================================================
function Test-GatePrechecks([string]$GateId, [string]$GovRootDir, [bool]$RequireRealCodexBinary) {
  $dirty = (Invoke-Git @('status', '--porcelain')).StdOut
  $headSha = (Invoke-Git @('rev-parse', 'HEAD')).StdOut
  if (-not [string]::IsNullOrWhiteSpace($dirty)) {
    return [PSCustomObject]@{
      Ok       = $false
      Category = 'PRECHECK_FAILED'
      ExitCode = 2
      BaseSha  = 'UNKNOWN'
      HeadSha  = $headSha
      GovSha   = 'UNKNOWN'
      Reason   = ('工作樹存在未提交或未追蹤變更，受審 HEAD 無法固定：{0}```text{0}{1}{0}```' -f "`n", $dirty)
    }
  }

  $fetchRes = Invoke-Git @('fetch', 'origin', 'main') -AllowFail
  if ($fetchRes.ExitCode -ne 0) {
    return [PSCustomObject]@{
      Ok       = $false
      Category = 'CLI_EXECUTION_ERROR'
      ExitCode = 3
      BaseSha  = 'UNKNOWN'
      HeadSha  = $headSha
      GovSha   = 'UNKNOWN'
      Reason   = "無法同步遠端 origin/main：$($fetchRes.StdErr)"
    }
  }

  $baseSha = (Invoke-Git @('rev-parse', 'origin/main')).StdOut
  $govSha = if ($GateId -eq '00') { $headSha } else { $baseSha }

  if ($baseSha -eq $headSha) {
    return [PSCustomObject]@{
      Ok       = $false
      Category = 'PRECHECK_FAILED'
      ExitCode = 2
      BaseSha  = $baseSha
      HeadSha  = $headSha
      GovSha   = $govSha
      Reason   = "受審 HEAD ($headSha) 與基準 origin/main 相同，尚無候選變更提交。"
    }
  }

  $ancRes = Invoke-Git @('merge-base', '--is-ancestor', $baseSha, $headSha) -AllowFail
  if ($ancRes.ExitCode -ne 0) {
    return [PSCustomObject]@{
      Ok       = $false
      Category = 'PRECHECK_FAILED'
      ExitCode = 2
      BaseSha  = $baseSha
      HeadSha  = $headSha
      GovSha   = $govSha
      Reason   = "候選分支未基於最新 origin/main ($baseSha)，請先同步基線後重新提交。"
    }
  }

  $rulesPath = Join-Path $GovRootDir 'scripts\gate-rules.json'
  $schemaPath = Join-Path $GovRootDir 'schemas\review-verdict.schema.json'
  $promptTplPath = Join-Path $GovRootDir 'scripts\review-prompt-template.md'
  foreach ($reqGov in @($rulesPath, $schemaPath, $promptTplPath)) {
    if (-not (Test-Path -LiteralPath $reqGov)) {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'PRECHECK_FAILED'
        ExitCode = 2
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "缺少必要治理檔案：$reqGov"
      }
    }
  }

  $rulesConfig = Read-Utf8File $rulesPath | ConvertFrom-Json -Depth 15
  $gateRule = $rulesConfig.gates.$GateId

  if ($null -ne $gateRule.required_prev_gate -and $gateRule.required_prev_gate -ne '') {
    $prevGateId = [string]$gateRule.required_prev_gate
    $prevMarker = [string]$gateRule.required_prev_marker_file
    $markerCheck = Invoke-Git @('cat-file', '-e', "${baseSha}:${prevMarker}") -AllowFail
    if ($markerCheck.ExitCode -ne 0) {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'PRECHECK_FAILED'
        ExitCode = 2
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = ('前關（Gate {0}）交付物 `{1}` 尚未合併進入遠端 origin/main ({2})，禁止偷跑 Gate {3}！' -f $prevGateId, $prevMarker, $baseSha, $GateId)
      }
    }

    # G00-008 FIX: Marker file presence alone is NEVER sufficient and must NEVER auto-mark previous gate merged!
    # Verify previous gate holds an authentic REAL_CODEX_CLI PASS, SyncMerge recorded merged=true,
    # and the corresponding GitHub PR for prevGateId is actually MERGED into origin/main ($baseSha).
    $stCheck = Load-PipelineState
    if (-not $stCheck['gates'].ContainsKey($prevGateId)) {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'PRECHECK_FAILED'
        ExitCode = 2
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "前關（Gate $prevGateId）雖存在標記檔 `$prevMarker`，但無審查與 PR 合併紀錄，禁止直接提交標記檔跳關進入 Gate $GateId！"
      }
    }
    $prevGs = $stCheck['gates'][$prevGateId]
    if (-not $prevGs['merged'] -or -not $prevGs['pr_number'] -or
        $prevGs['execution_mode'] -ne 'REAL_CODEX_CLI' -or
        $prevGs['outcome_category'] -ne 'MODEL_VERDICT_PASS' -or
        $prevGs['latest_verdict'] -ne 'PASS') {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'PRECHECK_FAILED'
        ExitCode = 2
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "前關（Gate $prevGateId）尚未完成真實 Codex PASS PR 合併與 SyncMerge 核驗（merged=$($prevGs['merged']), pr=$($prevGs['pr_number']), mode=$($prevGs['execution_mode']), verdict=$($prevGs['latest_verdict'])），禁止進入 Gate $GateId！"
      }
    }

    $prevBase = [string]$prevGs['base_sha']
    $prevHead = [string]$prevGs['head_sha']
    $prevExpectedGov = if ($prevGateId -eq '00') { $prevHead } else { $prevBase }
    $prevRep = [string]$prevGs['latest_report_path']
    $prevJsn = [string]$prevGs['latest_json_path']
    $prevEvt = [string]$prevGs['latest_events_path']
    $prevLog = [string]$prevGs['latest_log_path']
    $prevHashes = $prevGs['artifact_hashes']

    foreach ($pp in @($prevRep, $prevJsn, $prevEvt, $prevLog)) {
      if ([string]::IsNullOrWhiteSpace($pp) -or -not (Test-Path -LiteralPath $pp)) {
        return [PSCustomObject]@{
          Ok       = $false
          Category = 'PRECHECK_FAILED'
          ExitCode = 2
          BaseSha  = $baseSha
          HeadSha  = $headSha
          GovSha   = $govSha
          Reason   = "前關（Gate $prevGateId）缺少必要審查產物 `$pp`，無法證明前關已合法通過審查。"
        }
      }
    }
    if ($null -eq $prevHashes -or
        (Get-FileHash -LiteralPath $prevRep -Algorithm SHA256).Hash -ne $prevHashes['report_sha256'] -or
        (Get-FileHash -LiteralPath $prevJsn -Algorithm SHA256).Hash -ne $prevHashes['verdict_sha256'] -or
        (Get-FileHash -LiteralPath $prevEvt -Algorithm SHA256).Hash -ne $prevHashes['events_sha256'] -or
        (Get-FileHash -LiteralPath $prevLog -Algorithm SHA256).Hash -ne $prevHashes['log_sha256']) {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'PRECHECK_FAILED'
        ExitCode = 2
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "前關（Gate $prevGateId）審查產物 SHA256 不符，疑似竄改前關狀態。"
      }
    }

    $prevTelemetry = Test-CodexTelemetryAndVerdict `
      -VerdictJsonPath $prevJsn `
      -EventsJsonlPath $prevEvt `
      -CodexLogPath $prevLog `
      -SchemaPath $schemaPath `
      -ExpectedGate $prevGateId `
      -ExpectedBaseSha $prevBase `
      -ExpectedHeadSha $prevHead `
      -ExpectedGovSha $prevExpectedGov `
      -RequireRealTelemetry $true

    if (-not $prevTelemetry.Ok -or $prevTelemetry.VerdictObj.verdict -ne 'PASS' -or $prevTelemetry.VerdictObj.evidence_status -ne 'SUFFICIENT') {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'PRECHECK_FAILED'
        ExitCode = 2
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "前關（Gate $prevGateId）真實 Codex PASS 事件流複驗失敗：$($prevTelemetry.Reason)"
      }
    }

    $prevPrRaw = (& gh pr view $prevGs['pr_number'] --json number,state,mergeCommit,headRefName,headRefOid,baseRefName 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'CLI_EXECUTION_ERROR'
        ExitCode = 3
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "無法向 GitHub 查詢前關（Gate $prevGateId）PR #$($prevGs['pr_number']) 狀態：$prevPrRaw"
      }
    }
    $prevPrMeta = $prevPrRaw | ConvertFrom-Json
    if ($prevPrMeta.state -ne 'MERGED' -or
        $prevPrMeta.baseRefName -ne 'main' -or
        $prevPrMeta.headRefName -notmatch ("^gate-{0}(-|$)" -f $prevGateId) -or
        $prevPrMeta.headRefOid -ne $prevHead -or
        $null -eq $prevPrMeta.mergeCommit -or
        [string]::IsNullOrWhiteSpace($prevPrMeta.mergeCommit.oid)) {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'PRECHECK_FAILED'
        ExitCode = 2
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "前關（Gate $prevGateId）PR #$($prevGs['pr_number']) 未處於合法已合併狀態或 headRefOid 與受審 PASS HEAD ($prevHead) 不符（state=$($prevPrMeta.state), headRefName=$($prevPrMeta.headRefName), headRefOid=$($prevPrMeta.headRefOid)）。"
      }
    }

    $prevMergeOid = [string]$prevPrMeta.mergeCommit.oid
    $prevBaseAnc  = Invoke-Git @('merge-base', '--is-ancestor', $prevBase, $prevMergeOid) -AllowFail
    $prevMainAnc  = Invoke-Git @('merge-base', '--is-ancestor', $prevMergeOid, $baseSha) -AllowFail
    if ($prevBaseAnc.ExitCode -ne 0 -or $prevBase -eq $prevMergeOid -or $prevMainAnc.ExitCode -ne 0) {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'PRECHECK_FAILED'
        ExitCode = 2
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "前關（Gate $prevGateId）PR #$($prevGs['pr_number']) 之 mergeCommit ($prevMergeOid) 與原審查基準 ($prevBase) 或當前 origin/main ($baseSha) 之 Git 祖先關係不成立！"
      }
    }
  }

  $changedPathsRaw = (Invoke-Git @('diff', '--name-only', "$baseSha..$headSha")).StdOut
  $changedPaths = @($changedPathsRaw -split "`r?`n" | Where-Object { $_ -ne '' })
  $outOfScope = @()
  foreach ($cp in $changedPaths) {
    $matched = $false
    foreach ($pat in $gateRule.allowed_path_patterns) {
      if ($cp -match $pat) { $matched = $true; break }
    }
    if (-not $matched) { $outOfScope += $cp }
  }
  if ($outOfScope.Count -gt 0) {
    return [PSCustomObject]@{
      Ok       = $false
      Category = 'PRECHECK_FAILED'
      ExitCode = 2
      BaseSha  = $baseSha
      HeadSha  = $headSha
      GovSha   = $govSha
      Reason   = ("變更檔案超出 Gate $GateId 允許範圍：`n- " + ($outOfScope -join "`n- "))
    }
  }

  $headTreeRaw = (Invoke-Git @('ls-tree', '-r', '--name-only', $headSha)).StdOut
  $headFiles = @($headTreeRaw -split "`r?`n" | Where-Object { $_ -ne '' })
  $forbiddenFound = @()
  foreach ($hf in $headFiles) {
    foreach ($fpat in $gateRule.forbidden_existing_at_head_patterns) {
      if ($hf -match $fpat) { $forbiddenFound += "$hf (matched $fpat)" }
    }
  }
  if ($forbiddenFound.Count -gt 0) {
    return [PSCustomObject]@{
      Ok       = $false
      Category = 'PRECHECK_FAILED'
      ExitCode = 2
      BaseSha  = $baseSha
      HeadSha  = $headSha
      GovSha   = $govSha
      Reason   = ("HEAD 工作樹包含本關禁止存在之超前檔案：`n- " + ($forbiddenFound -join "`n- "))
    }
  }

  $missingDeliverables = @()
  foreach ($deliv in $gateRule.required_deliverables) {
    if ($headFiles -notcontains $deliv) {
      $missingDeliverables += $deliv
    }
  }
  if ($missingDeliverables.Count -gt 0) {
    return [PSCustomObject]@{
      Ok       = $false
      Category = 'INSUFFICIENT_EVIDENCE'
      ExitCode = 4
      BaseSha  = $baseSha
      HeadSha  = $headSha
      GovSha   = $govSha
      Reason   = ("缺少 Gate $GateId 必要交付物：`n- " + ($missingDeliverables -join "`n- "))
    }
  }

  $resolvedCodexPath = ''
  if ($RequireRealCodexBinary) {
    foreach ($candidatePath in @($rulesConfig.approved_codex_paths)) {
      if (-not [string]::IsNullOrWhiteSpace($candidatePath) -and (Test-Path -LiteralPath $candidatePath)) {
        $resolvedCodexPath = $candidatePath
        break
      }
    }
    if ([string]::IsNullOrWhiteSpace($resolvedCodexPath)) {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'CLI_EXECUTION_ERROR'
        ExitCode = 3
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "找不到 gate-rules.json 核准路徑清單中之 Codex CLI 執行檔。"
      }
    }
    $verOut = (& $resolvedCodexPath --version 2>&1 | Out-String).Trim()
    if (-not $verOut.StartsWith([string]$rulesConfig.expected_codex_version_prefix)) {
      return [PSCustomObject]@{
        Ok       = $false
        Category = 'CLI_EXECUTION_ERROR'
        ExitCode = 3
        BaseSha  = $baseSha
        HeadSha  = $headSha
        GovSha   = $govSha
        Reason   = "Codex CLI 版本不符預期前綴（預期 $($rulesConfig.expected_codex_version_prefix)*，實際：$verOut）"
      }
    }
  }

  return [PSCustomObject]@{
    Ok            = $true
    BaseSha       = $baseSha
    HeadSha       = $headSha
    GovSha        = $govSha
    CodexBinary   = $resolvedCodexPath
    RulesConfig   = $rulesConfig
    GateRule      = $gateRule
    SchemaPath    = $schemaPath
    PromptTplPath = $promptTplPath
  }
}

function Test-CodexTelemetryAndVerdict(
  [string]$VerdictJsonPath,
  [string]$EventsJsonlPath,
  [string]$CodexLogPath,
  [string]$SchemaPath,
  [string]$ExpectedGate,
  [string]$ExpectedBaseSha,
  [string]$ExpectedHeadSha,
  [string]$ExpectedGovSha,
  [bool]$RequireRealTelemetry
) {
  if (-not (Test-Path -LiteralPath $VerdictJsonPath)) {
    return [PSCustomObject]@{ Ok = $false; Reason = "缺少裁決 JSON 檔案：$VerdictJsonPath" }
  }
  $rawJsonText = Read-Utf8File $VerdictJsonPath
  $schemaText = Read-Utf8File $SchemaPath
  if (-not ($rawJsonText | Test-Json -Schema $schemaText -ErrorAction SilentlyContinue)) {
    return [PSCustomObject]@{ Ok = $false; Reason = ('Codex 輸出未通過 JSON Schema 驗證：{0}```json{0}{1}{0}```' -f "`n", $rawJsonText) }
  }

  $vObj = $rawJsonText | ConvertFrom-Json -Depth 15
  if ($vObj.gate -ne $ExpectedGate) {
    return [PSCustomObject]@{ Ok = $false; Reason = "裁決 JSON gate ($($vObj.gate)) 與當前關卡 ($ExpectedGate) 不符。" }
  }
  if ($vObj.reviewed_base_sha -ne $ExpectedBaseSha -or $vObj.reviewed_head_sha -ne $ExpectedHeadSha -or $vObj.governance_rule_sha -ne $ExpectedGovSha) {
    return [PSCustomObject]@{
      Ok     = $false
      Reason = "裁決 SHA 不符（預期 base=$ExpectedBaseSha, head=$ExpectedHeadSha, gov=$ExpectedGovSha；實際 base=$($vObj.reviewed_base_sha), head=$($vObj.reviewed_head_sha), gov=$($vObj.governance_rule_sha)）。"
    }
  }

  $openBlocking = @($vObj.findings | Where-Object {
    ($_.status -in @('OPEN', 'REOPENED')) -and ($_.blocking -eq $true -or $_.severity -in @('CRITICAL', 'MAJOR'))
  })
  if ($vObj.verdict -eq 'PASS' -and ($vObj.evidence_status -ne 'SUFFICIENT' -or $openBlocking.Count -gt 0)) {
    return [PSCustomObject]@{ Ok = $false; Reason = "裁決邏輯矛盾：存在未解決阻斷性退件或證據不足卻標為 PASS。" }
  }

  $threadId = ''
  if ($RequireRealTelemetry) {
    if (-not (Test-Path -LiteralPath $CodexLogPath) -or -not (Test-Path -LiteralPath $EventsJsonlPath)) {
      return [PSCustomObject]@{ Ok = $false; Reason = "缺少真實 Codex CLI 執行日誌或 JSONL 事件軌跡（$CodexLogPath / $EventsJsonlPath）。" }
    }
    $logText = Read-Utf8File $CodexLogPath
    if ($logText -match 'STUB_TEST mode invoked' -or $logText -notmatch '=== EXIT CODE: 0 ===') {
      return [PSCustomObject]@{ Ok = $false; Reason = "CLI 執行日誌未通過真實性核驗（含 STUB_TEST 標記或非零退出碼）。" }
    }

    $eventLines = @((Read-Utf8File $EventsJsonlPath) -split "`r?`n" | Where-Object { $_.Trim() -ne '' })
    $hasTurnCompleted = $false
    $inputTokens = 0
    $outputTokens = 0
    $matchedAgentMessage = $false

    foreach ($el in $eventLines) {
      try {
        $ev = $el | ConvertFrom-Json -Depth 20
      } catch {
        continue
      }
      if ($ev.PSObject.Properties['type']) {
        if ($ev.type -eq 'thread.started' -and $ev.PSObject.Properties['thread_id']) {
          $threadId = [string]$ev.thread_id
        } elseif ($ev.type -eq 'turn.completed' -and $ev.PSObject.Properties['usage']) {
          $hasTurnCompleted = $true
          $inputTokens = [int]$ev.usage.input_tokens
          $outputTokens = [int]$ev.usage.output_tokens
        } elseif ($ev.type -eq 'item.completed' -and $ev.PSObject.Properties['item']) {
          $it = $ev.item
          if ($it.PSObject.Properties['type'] -and $it.type -eq 'agent_message' -and $it.PSObject.Properties['text']) {
            try {
              $msgObj = ([string]$it.text) | ConvertFrom-Json -Depth 15
              if ($msgObj.reviewed_head_sha -eq $ExpectedHeadSha -and
                  $msgObj.reviewed_base_sha -eq $ExpectedBaseSha -and
                  $msgObj.verdict -eq $vObj.verdict) {
                $matchedAgentMessage = $true
              }
            } catch {}
          }
        }
      }
    }

    if ([string]::IsNullOrWhiteSpace($threadId) -or -not $hasTurnCompleted -or $inputTokens -le 0 -or $outputTokens -le 0 -or -not $matchedAgentMessage) {
      return [PSCustomObject]@{
        Ok     = $false
        Reason = "Codex JSONL 事件流驗證失敗（threadId='$threadId', turnCompleted=$hasTurnCompleted, inTokens=$inputTokens, outTokens=$outputTokens, matchedMsg=$matchedAgentMessage），疑似偽造或中斷之執行結果。"
      }
    }
  }

  return [PSCustomObject]@{
    Ok         = $true
    VerdictObj = $vObj
    ThreadId   = $threadId
  }
}

# ============================================================================
# CORE REVIEW ROUTINE (used by Review and atomic ReviewAndOpenPR)
# ============================================================================
$inMemoryVerifiedPass = $null

if ($Action -in @('Review', 'ReviewAndOpenPR')) {
  if ($Action -eq 'ReviewAndOpenPR' -and $StubMode -ne 'None') {
    throw "ReviewAndOpenPR forbids StubMode ($StubMode)."
  }

  $st = Load-PipelineState
  $st['current_gate'] = $Gate
  $gs = Ensure-GateState $st $Gate
  $round = [int]$gs['round'] + 1
  $execMode = if ($StubMode -eq 'None') { 'REAL_CODEX_CLI' } else { 'STUB_TEST' }

  $reportMdPath = Join-Path $reportsDir ("gate-{0}-round{1}.md" -f $Gate, $round)
  $verdictJsonPath = Join-Path $reportsDir ("gate-{0}-round{1}.verdict.json" -f $Gate, $round)
  $eventsJsonlPath = Join-Path $reportsDir ("gate-{0}-round{1}.events.jsonl" -f $Gate, $round)
  $codexLogPath = Join-Path $reportsDir ("gate-{0}-round{1}.codex.log" -f $Gate, $round)

  function Record-FailureAndExit([string]$Category, [string]$Reason, [string]$BaseShaVal, [string]$HeadShaVal, [string]$GovShaVal, [int]$ExitCodeVal) {
    $tsNow = (Get-Date).ToString('o')
    $md = @(
      ('# Gate {0} Round {1} 審查報告（自動攔截）' -f $Gate, $round),
      '',
      ('- **Execution Mode**: `{0}`' -f $execMode),
      ('- **Outcome Category**: `{0}`' -f $Category),
      '- **Verdict**: `BLOCK`',
      ('- **Base SHA**: `{0}`' -f $BaseShaVal),
      ('- **Head SHA**: `{0}`' -f $HeadShaVal),
      ('- **Governance Rule SHA**: `{0}`' -f $GovShaVal),
      ('- **Timestamp**: `{0}`' -f $tsNow),
      '',
      '## 攔截原因',
      '',
      $Reason
    ) -join "`n"
    Write-Utf8File -Path $reportMdPath -Content $md

    $gs['round'] = $round
    $gs['base_sha'] = $BaseShaVal
    $gs['head_sha'] = $HeadShaVal
    $gs['governance_rule_sha'] = $GovShaVal
    $gs['execution_mode'] = $execMode
    $gs['outcome_category'] = $Category
    $gs['latest_verdict'] = 'BLOCK'
    $gs['evidence_status'] = if ($Category -eq 'INSUFFICIENT_EVIDENCE') { 'INSUFFICIENT' } else { 'UNVERIFIED' }
    $gs['latest_report_path'] = $reportMdPath
    $gs['artifact_hashes'] = @{}
    $gs['rounds'] += @{
      round            = $round
      base_sha         = $BaseShaVal
      head_sha         = $HeadShaVal
      execution_mode   = $execMode
      outcome_category = $Category
      verdict          = 'BLOCK'
      report_path      = $reportMdPath
      timestamp        = $tsNow
    }
    Save-PipelineState $st
    Write-Output "[$Category] Gate $Gate Round $round -> BLOCK. Report: $reportMdPath"
    exit $ExitCodeVal
  }

  $pre = Test-GatePrechecks -GateId $Gate -GovRootDir $govRoot -RequireRealCodexBinary ($StubMode -eq 'None')
  if (-not $pre.Ok) {
    Record-FailureAndExit -Category $pre.Category -Reason $pre.Reason -BaseShaVal $pre.BaseSha -HeadShaVal $pre.HeadSha -GovShaVal $pre.GovSha -ExitCodeVal $pre.ExitCode
  }

  $baseSha = $pre.BaseSha
  $headSha = $pre.HeadSha
  $govSha = $pre.GovSha
  $gateRule = $pre.GateRule
  $schemaPath = $pre.SchemaPath
  $promptTplPath = $pre.PromptTplPath

  # Verify external evidence paths if supplied
  $extLines = @()
  foreach ($ep in $ExternalEvidencePaths) {
    if ([string]::IsNullOrWhiteSpace($ep)) { continue }
    foreach ($singleEp in ($ep -split ',')) {
      $trimmedEp = $singleEp.Trim()
      if (-not (Test-Path -LiteralPath $trimmedEp)) {
        Record-FailureAndExit -Category 'INSUFFICIENT_EVIDENCE' -Reason "指定之外部查驗證據不存在：$trimmedEp" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 4
      }
      $hash = (Get-FileHash -LiteralPath $trimmedEp -Algorithm SHA256).Hash
      $extLines += ('- `{0}` (SHA256: `{1}`)' -f $trimmedEp, $hash)
    }
  }

  $changedNameStatus = (Invoke-Git @('diff', '--name-status', "$baseSha..$headSha")).StdOut
  $delivBlock = ($gateRule.required_deliverables | ForEach-Object { '- `{0}`' -f $_ }) -join "`n"
  $checkBlock = ($gateRule.checklist | ForEach-Object { "- $_" }) -join "`n"

  $priorFindings = @($gs['finding_history'])
  $priorBlock = if ($priorFindings.Count -eq 0) {
    '本輪為此關卡首次送審（無前輪退件紀錄）。'
  } else {
    ($priorFindings | ConvertTo-Json -Depth 10)
  }
  $extBlock = if ($extLines.Count -eq 0) {
    '無額外工作樹外檔案（所有審查證據位於儲存庫受審 Commit 內）。'
  } else {
    ($extLines -join "`n")
  }

  $promptText = Read-Utf8File $promptTplPath
  $promptText = $promptText.Replace('{{GATE_ID}}', $Gate)
  $promptText = $promptText.Replace('{{GATE_TITLE}}', [string]$gateRule.title)
  $promptText = $promptText.Replace('{{ROUND}}', [string]$round)
  $promptText = $promptText.Replace('{{BASE_SHA}}', $baseSha)
  $promptText = $promptText.Replace('{{HEAD_SHA}}', $headSha)
  $promptText = $promptText.Replace('{{GOVERNANCE_SHA}}', $govSha)
  $promptText = $promptText.Replace('{{CHANGED_FILES}}', $changedNameStatus)
  $promptText = $promptText.Replace('{{REQUIRED_DELIVERABLES}}', $delivBlock)
  $promptText = $promptText.Replace('{{GATE_CHECKLIST}}', $checkBlock)
  $promptText = $promptText.Replace('{{PRIOR_FINDINGS_BLOCK}}', $priorBlock)
  $promptText = $promptText.Replace('{{EXTERNAL_EVIDENCE_BLOCK}}', $extBlock)

  foreach ($fp in @($verdictJsonPath, $eventsJsonlPath, $codexLogPath)) {
    if (Test-Path -LiteralPath $fp) { Remove-Item -LiteralPath $fp -Force }
  }

  if ($StubMode -ne 'None') {
    Write-Utf8File -Path $codexLogPath -Content "STUB_TEST mode invoked: $StubMode"
    Write-Utf8File -Path $eventsJsonlPath -Content '{"type":"stub.test"}'
    switch ($StubMode) {
      'SimulateTimeout' {
        Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason 'Codex CLI 執行逾時（Stub 模擬超時測試）。' -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
      }
      'InvalidJson' {
        Write-Utf8File -Path $verdictJsonPath -Content '{ invalid json payload'
      }
      'WrongSha' {
        $fake = @{
          gate                = $Gate
          round               = $round
          reviewed_base_sha   = $baseSha
          reviewed_head_sha   = ('0' * 40)
          governance_rule_sha = $govSha
          verdict             = 'PASS'
          evidence_status     = 'SUFFICIENT'
          summary             = 'Stub mismatched head SHA test'
          evidence_checked    = @('stub')
          findings            = @()
        } | ConvertTo-Json -Depth 10
        Write-Utf8File -Path $verdictJsonPath -Content $fake
      }
      'ValidBlock' {
        $fake = @{
          gate                = $Gate
          round               = $round
          reviewed_base_sha   = $baseSha
          reviewed_head_sha   = $headSha
          governance_rule_sha = $govSha
          verdict             = 'BLOCK'
          evidence_status     = 'SUFFICIENT'
          summary             = 'Stub BLOCK verdict test'
          evidence_checked    = @('stub-target')
          findings            = @(
            @{
              id              = "G$Gate-001"
              severity        = 'MAJOR'
              blocking        = $true
              status          = 'OPEN'
              file_path       = 'README.md'
              title           = 'Stub simulated defect'
              detail          = 'Simulated blocking defect for state machine test.'
              resolution_note = 'Pending fix.'
            }
          )
        } | ConvertTo-Json -Depth 10
        Write-Utf8File -Path $verdictJsonPath -Content $fake
      }
      'ValidPass' {
        $fake = @{
          gate                = $Gate
          round               = $round
          reviewed_base_sha   = $baseSha
          reviewed_head_sha   = $headSha
          governance_rule_sha = $govSha
          verdict             = 'PASS'
          evidence_status     = 'SUFFICIENT'
          summary             = 'Stub PASS verdict test'
          evidence_checked    = @('stub-target')
          findings            = @(
            @{
              id              = "G$Gate-001"
              severity        = 'MAJOR'
              blocking        = $true
              status          = 'RESOLVED'
              file_path       = 'README.md'
              title           = 'Stub simulated defect'
              detail          = 'Simulated blocking defect for state machine test.'
              resolution_note = 'Verified fixed in new HEAD.'
            }
          )
        } | ConvertTo-Json -Depth 10
        Write-Utf8File -Path $verdictJsonPath -Content $fake
      }
    }
  } else {
    $approvedCodexExe = $pre.CodexBinary
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $approvedCodexExe
    $psi.WorkingDirectory = $resolvedRepo
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = $utf8NoBom
    $psi.StandardErrorEncoding = $utf8NoBom

    $cliArgs = @(
      '-a', 'never',
      '-c', 'mcp_servers={}',
      '-c', 'notify=[]',
      'exec',
      '--sandbox', 'read-only',
      '--ephemeral',
      '--json',
      '--color', 'never',
      '-C', $resolvedRepo,
      '--output-schema', $schemaPath,
      '--output-last-message', $verdictJsonPath,
      '-'
    )
    foreach ($ca in $cliArgs) { $psi.ArgumentList.Add($ca) }

    $startAt = (Get-Date).ToString('o')
    $verStr = (& $approvedCodexExe --version 2>&1 | Out-String).Trim()
    $proc = [System.Diagnostics.Process]::Start($psi)
    $promptBytes = $utf8NoBom.GetBytes($promptText)
    $proc.StandardInput.BaseStream.Write($promptBytes, 0, $promptBytes.Length)
    $proc.StandardInput.BaseStream.Flush()
    $proc.StandardInput.Close()

    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()

    $finished = $proc.WaitForExit($TimeoutSeconds * 1000)
    $endAt = (Get-Date).ToString('o')
    if (-not $finished) {
      try { $proc.Kill($true) } catch {}
      Write-Utf8File -Path $codexLogPath -Content "TIMEOUT after ${TimeoutSeconds}s (started $startAt, killed $endAt)"
      Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason "Codex CLI 執行超過 ${TimeoutSeconds} 秒逾時，已中止程序並禁止開立 PR。" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
    }

    $cOut = $outTask.GetAwaiter().GetResult()
    $cErr = $errTask.GetAwaiter().GetResult()
    Write-Utf8File -Path $eventsJsonlPath -Content $cOut
    $logHeader = @(
      "=== CODEX CLI EXECUTION LOG ===",
      "STARTED_AT: $startAt",
      "COMPLETED_AT: $endAt",
      "CODEX_BINARY: $approvedCodexExe",
      "CODEX_VERSION: $verStr",
      "ARGUMENTS: $($cliArgs -join ' ')",
      "PROMPT_SHA256: $(Get-StringSha256 $promptText)",
      "=== EXIT CODE: $($proc.ExitCode) ===",
      "=== STDERR ===",
      $cErr
    ) -join "`n"
    Write-Utf8File -Path $codexLogPath -Content $logHeader

    if ($proc.ExitCode -ne 0) {
      $cliErrMsg = ('Codex CLI 非零退出碼（Exit {0}）。請檢查日誌：`{1}`' -f $proc.ExitCode, $codexLogPath)
      Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason $cliErrMsg -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
    }
  }

  $telemetryCheck = Test-CodexTelemetryAndVerdict `
    -VerdictJsonPath $verdictJsonPath `
    -EventsJsonlPath $eventsJsonlPath `
    -CodexLogPath $codexLogPath `
    -SchemaPath $schemaPath `
    -ExpectedGate $Gate `
    -ExpectedBaseSha $baseSha `
    -ExpectedHeadSha $headSha `
    -ExpectedGovSha $govSha `
    -RequireRealTelemetry ($StubMode -eq 'None')

  if (-not $telemetryCheck.Ok) {
    Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason $telemetryCheck.Reason -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
  }

  $vObj = $telemetryCheck.VerdictObj
  $threadId = $telemetryCheck.ThreadId

  $returnedIds = @($vObj.findings | ForEach-Object { $_.id })
  $missingPriorIds = @($priorFindings | ForEach-Object { $_['id'] } | Where-Object { $returnedIds -notcontains $_ })
  if ($missingPriorIds.Count -gt 0) {
    Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason ('重審未保留前輪退件編號：' + ($missingPriorIds -join ', ')) -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
  }

  $outcomeCat = if ($vObj.evidence_status -eq 'INSUFFICIENT') {
    'INSUFFICIENT_EVIDENCE'
  } elseif ($vObj.verdict -eq 'PASS') {
    'MODEL_VERDICT_PASS'
  } else {
    'MODEL_VERDICT_BLOCK'
  }

  $findingsTable = if (@($vObj.findings).Count -eq 0) {
    '_本輪無退件或缺陷項目。_'
  } else {
    $header = "| 編號 | 嚴重度 | 阻斷 | 狀態 | 檔案路徑 | 問題與處理紀錄 |`n|---|---|---|---|---|---|"
    $rows = @($vObj.findings | ForEach-Object {
      $cleanDetail = ("**$($_.title)** — $($_.detail) / 處理查驗：$($_.resolution_note)") -replace '\|', '｜' -replace "`r?`n", ' '
      ('| `{0}` | {1} | {2} | **{3}** | `{4}` | {5} |' -f $_.id, $_.severity, $_.blocking, $_.status, $_.file_path, $cleanDetail)
    })
    $header + "`n" + ($rows -join "`n")
  }

  $evCheckedMd = if (@($vObj.evidence_checked).Count -eq 0) {
    '- _無_'
  } else {
    (@($vObj.evidence_checked) | ForEach-Object { '- `{0}`' -f $_ }) -join "`n"
  }

  $modeBanner = if ($execMode -eq 'STUB_TEST') {
    '> ⚠️ **注意：本報告由 `STUB_TEST`（隔離模擬樁）產出，非真實 Codex CLI 裁決，系統嚴格禁止以此開立正式 PR。**' + "`n"
  } else {
    '> ✅ **本報告由真實本機 Codex CLI（唯讀沙盒 `--sandbox read-only`）獨立審查產出。**' + "`n"
  }

  $revTs = (Get-Date).ToString('o')
  $reportMd = @(
    ('# Gate {0} Round {1} 唯讀審查報告' -f $Gate, $round),
    '',
    $modeBanner,
    ('- **VERDICT**: **{0}**' -f $vObj.verdict),
    ('- **Outcome Category**: `{0}`' -f $outcomeCat),
    ('- **Execution Mode**: `{0}`' -f $execMode),
    ('- **Codex Thread ID**: `{0}`' -f $(if ($threadId) { $threadId } else { 'N/A (STUB)' })),
    ('- **Gate**: `Gate {0}` — {1}' -f $Gate, $gateRule.title),
    ('- **Round**: `{0}`' -f $round),
    ('- **Base SHA (`origin/main`)**: `{0}`' -f $baseSha),
    ('- **Reviewed Head SHA**: `{0}`' -f $headSha),
    ('- **Governance Rule SHA**: `{0}`' -f $govSha),
    ('- **Evidence Status**: `{0}`' -f $vObj.evidence_status),
    ('- **Reviewed At**: `{0}`' -f $revTs),
    '',
    '## 一、裁決摘要',
    '',
    $vObj.summary,
    '',
    '## 二、已查驗證據與檔案',
    '',
    $evCheckedMd,
    '',
    '## 三、退件與複核追蹤清單',
    '',
    $findingsTable
  ) -join "`n"

  Write-Utf8File -Path $reportMdPath -Content $reportMd

  $artHashes = @{
    report_sha256  = (Get-FileHash -LiteralPath $reportMdPath -Algorithm SHA256).Hash
    verdict_sha256 = (Get-FileHash -LiteralPath $verdictJsonPath -Algorithm SHA256).Hash
    events_sha256  = (Get-FileHash -LiteralPath $eventsJsonlPath -Algorithm SHA256).Hash
    log_sha256     = (Get-FileHash -LiteralPath $codexLogPath -Algorithm SHA256).Hash
  }

  $newHistory = @()
  foreach ($f in $vObj.findings) {
    $newHistory += @{
      id              = [string]$f.id
      severity        = [string]$f.severity
      blocking        = [bool]$f.blocking
      status          = [string]$f.status
      file_path       = [string]$f.file_path
      title           = [string]$f.title
      detail          = [string]$f.detail
      resolution_note = [string]$f.resolution_note
      last_round      = $round
      last_head_sha   = $headSha
    }
  }

  $gs['round'] = $round
  $gs['base_sha'] = $baseSha
  $gs['head_sha'] = $headSha
  $gs['governance_rule_sha'] = $govSha
  $gs['execution_mode'] = $execMode
  $gs['outcome_category'] = $outcomeCat
  $gs['latest_verdict'] = [string]$vObj.verdict
  $gs['evidence_status'] = [string]$vObj.evidence_status
  $gs['latest_report_path'] = $reportMdPath
  $gs['latest_json_path'] = $verdictJsonPath
  $gs['latest_events_path'] = $eventsJsonlPath
  $gs['latest_log_path'] = $codexLogPath
  $gs['artifact_hashes'] = $artHashes
  $gs['codex_thread_id'] = $threadId
  $gs['finding_history'] = $newHistory
  $gs['rounds'] += @{
    round            = $round
    base_sha         = $baseSha
    head_sha         = $headSha
    governance_sha   = $govSha
    execution_mode   = $execMode
    outcome_category = $outcomeCat
    verdict          = [string]$vObj.verdict
    thread_id        = $threadId
    report_path      = $reportMdPath
    json_path        = $verdictJsonPath
    events_path      = $eventsJsonlPath
    log_path         = $codexLogPath
    artifact_hashes  = $artHashes
    timestamp        = $revTs
  }
  Save-PipelineState $st

  Write-Output "VERDICT: $($vObj.verdict) | Category: $outcomeCat | Mode: $execMode | Thread: $threadId | Head: $headSha | Report: $reportMdPath"
  if ($Action -eq 'Review') {
    if ($vObj.verdict -eq 'PASS' -and $outcomeCat -eq 'MODEL_VERDICT_PASS') {
      exit 0
    } else {
      exit 1
    }
  }

  # For atomic ReviewAndOpenPR, abort immediately if not PASS
  if ($vObj.verdict -ne 'PASS' -or $outcomeCat -ne 'MODEL_VERDICT_PASS') {
    exit 1
  }
  $inMemoryVerifiedPass = [PSCustomObject]@{
    BaseSha    = $baseSha
    HeadSha    = $headSha
    GovSha     = $govSha
    ReportPath = $reportMdPath
    ReportBody = $reportMd
    ThreadId   = $threadId
  }
}

# ============================================================================
# ACTION: OPENPR / REVIEWANDOPENPR
# Never trusts pipeline-state.json strings blindly: independently re-runs full prechecks,
# re-validates verdict JSON against locked schema & live Git SHAs, verifies SHA256 hashes,
# and parses .events.jsonl + .codex.log telemetry to confirm real Codex CLI PASS execution.
# ============================================================================
if ($Action -in @('OpenPR', 'ReviewAndOpenPR')) {
  $prePr = Test-GatePrechecks -GateId $Gate -GovRootDir $govRoot -RequireRealCodexBinary $true
  if (-not $prePr.Ok) {
    throw "PR CREATION BLOCKED [$($prePr.Category)]: $($prePr.Reason)"
  }

  $currentBase = $prePr.BaseSha
  $currentHead = $prePr.HeadSha
  $expectedGov = $prePr.GovSha
  $branchName = (Invoke-Git @('rev-parse', '--abbrev-ref', 'HEAD')).StdOut
  if ($branchName -eq 'main') {
    throw 'PR CREATION BLOCKED: Cannot open PR directly from main branch.'
  }

  $st = Load-PipelineState
  $gs = Ensure-GateState $st $Gate

  $reportContent = ''
  if ($null -ne $inMemoryVerifiedPass) {
    if ($currentHead -ne $inMemoryVerifiedPass.HeadSha -or $currentBase -ne $inMemoryVerifiedPass.BaseSha) {
      throw 'PR CREATION BLOCKED: Git state changed between review completion and PR creation.'
    }
    $reportContent = $inMemoryVerifiedPass.ReportBody
  } else {
    if ($gs['execution_mode'] -ne 'REAL_CODEX_CLI') {
      throw "PR CREATION BLOCKED: Latest verdict for Gate $Gate was NOT produced by REAL_CODEX_CLI (mode=$($gs['execution_mode']))."
    }
    if ($gs['outcome_category'] -ne 'MODEL_VERDICT_PASS' -or $gs['latest_verdict'] -ne 'PASS') {
      throw "PR CREATION BLOCKED: Gate $Gate does not hold a valid PASS verdict (category=$($gs['outcome_category']), verdict=$($gs['latest_verdict']))."
    }
    if ($currentHead -ne $gs['head_sha']) {
      throw "PR CREATION BLOCKED: Current HEAD ($currentHead) differs from reviewed PASS HEAD ($($gs['head_sha'])). Re-run Review first!"
    }
    if ($currentBase -ne $gs['base_sha']) {
      throw "PR CREATION BLOCKED: Remote origin/main ($currentBase) moved from reviewed base ($($gs['base_sha'])). Rebase and re-run Review first!"
    }

    # Verify all 4 review artifacts exist and match recorded SHA256 hashes
    $repPath = [string]$gs['latest_report_path']
    $jsnPath = [string]$gs['latest_json_path']
    $evtPath = [string]$gs['latest_events_path']
    $logPath = [string]$gs['latest_log_path']
    $hashes = $gs['artifact_hashes']

    foreach ($p in @($repPath, $jsnPath, $evtPath, $logPath)) {
      if ([string]::IsNullOrWhiteSpace($p) -or -not (Test-Path -LiteralPath $p)) {
        throw "PR CREATION BLOCKED: Missing mandatory review artifact '$p'."
      }
    }
    if ($null -eq $hashes -or
        (Get-FileHash -LiteralPath $repPath -Algorithm SHA256).Hash -ne $hashes['report_sha256'] -or
        (Get-FileHash -LiteralPath $jsnPath -Algorithm SHA256).Hash -ne $hashes['verdict_sha256'] -or
        (Get-FileHash -LiteralPath $evtPath -Algorithm SHA256).Hash -ne $hashes['events_sha256'] -or
        (Get-FileHash -LiteralPath $logPath -Algorithm SHA256).Hash -ne $hashes['log_sha256']) {
      throw 'PR CREATION BLOCKED: Review artifact SHA256 mismatch detected (tampered state or report file)!'
    }

    # Independently re-validate verdict JSON against locked schema + live SHAs + real Codex JSONL telemetry
    $recheck = Test-CodexTelemetryAndVerdict `
      -VerdictJsonPath $jsnPath `
      -EventsJsonlPath $evtPath `
      -CodexLogPath $logPath `
      -SchemaPath $prePr.SchemaPath `
      -ExpectedGate $Gate `
      -ExpectedBaseSha $currentBase `
      -ExpectedHeadSha $currentHead `
      -ExpectedGovSha $expectedGov `
      -RequireRealTelemetry $true

    if (-not $recheck.Ok) {
      throw "PR CREATION BLOCKED: Independent telemetry & verdict verification failed: $($recheck.Reason)"
    }
    if ($recheck.VerdictObj.verdict -ne 'PASS' -or $recheck.VerdictObj.evidence_status -ne 'SUFFICIENT') {
      throw 'PR CREATION BLOCKED: Re-parsed verdict JSON is not a valid SUFFICIENT PASS!'
    }

    # ZERO-TRUST IN DISK STATE ALONE: Even when on-disk artifacts pass hash & telemetry checks,
    # standalone OpenPR performs a live in-process REAL_CODEX_CLI verification via ReviewAndOpenPR
    # so forged local files in RunnerDataDir can NEVER authorize git push or gh pr create!
    Write-Output "Standalone OpenPR passed disk precheck; delegating to live in-process ReviewAndOpenPR so forged disk state can never authorize a PR..."
    $pwshSelf = (Get-Process -Id $PID).Path
    $liveArgs = @(
      '-NoProfile',
      '-File', $PSCommandPath,
      '-Action', 'ReviewAndOpenPR',
      '-Gate', $Gate,
      '-RepoDir', $resolvedRepo,
      '-RunnerDataDir', $resolvedRunner,
      '-TimeoutSeconds', $TimeoutSeconds,
      '-StubMode', 'None'
    )
    if ($ExternalEvidencePaths.Count -gt 0) {
      $liveArgs += '-ExternalEvidencePaths'
      $liveArgs += ($ExternalEvidencePaths -join ',')
    }
    if (-not [string]::IsNullOrWhiteSpace($PRTitle)) {
      $liveArgs += @('-PRTitle', $PRTitle)
    }
    if (-not [string]::IsNullOrWhiteSpace($PRExtraNotes)) {
      $liveArgs += @('-PRExtraNotes', $PRExtraNotes)
    }
    & $pwshSelf @liveArgs
    exit $LASTEXITCODE
  }

  # Push candidate branch to origin
  [void](Invoke-Git @('push', '-u', 'origin', $branchName))

  $prBodyPath = Join-Path $reportsDir ("gate-{0}-pr-body.md" -f $Gate)
  $bodyParts = @()
  if (-not [string]::IsNullOrWhiteSpace($PRExtraNotes)) {
    $bodyParts += $PRExtraNotes
    $bodyParts += "`n---`n"
  }
  $bodyParts += $reportContent
  Write-Utf8File -Path $prBodyPath -Content ($bodyParts -join "`n")

  $effectiveTitle = if (-not [string]::IsNullOrWhiteSpace($PRTitle)) {
    $PRTitle
  } else {
    "Gate ${Gate}: 通過 Codex 唯讀審查候選提交 ($($currentHead.Substring(0, 7)))"
  }

  $existingJson = (& gh pr list --head $branchName --base main --state open --json number,url 2>&1 | Out-String).Trim()
  $existingList = $existingJson | ConvertFrom-Json
  if (@($existingList).Count -gt 0) {
    $prNum = $existingList[0].number
    & gh pr edit $prNum --title $effectiveTitle --body-file $prBodyPath | Out-Null
  } else {
    & gh pr create --base main --head $branchName --title $effectiveTitle --body-file $prBodyPath | Out-Null
  }

  $prViewRaw = (& gh pr view $branchName --json number,url,headRefOid,baseRefOid,state 2>&1 | Out-String).Trim()
  $prMeta = $prViewRaw | ConvertFrom-Json
  if ($prMeta.headRefOid -ne $currentHead) {
    throw "REMOTE PR SHA MISMATCH: Remote PR headRefOid ($($prMeta.headRefOid)) != reviewed HEAD ($currentHead)!"
  }
  if ($prMeta.baseRefOid -ne $currentBase) {
    throw "REMOTE PR BASE MISMATCH: Remote PR baseRefOid ($($prMeta.baseRefOid)) != reviewed BASE ($currentBase)!"
  }

  $gs['pr_number'] = $prMeta.number
  $gs['pr_url'] = $prMeta.url
  $gs['pr_head_sha'] = $prMeta.headRefOid
  $gs['pr_base_sha'] = $prMeta.baseRefOid
  Save-PipelineState $st

  Write-Output "PR_READY: #$($prMeta.number) $($prMeta.url) (verified remote headRefOid=$($prMeta.headRefOid), baseRefOid=$($prMeta.baseRefOid))"
  exit 0
}

# ============================================================================
# ACTION: SYNCMERGE
# Independently re-verifies that THIS gate holds an authentic REAL_CODEX_CLI PASS
# (re-checking SHA256 hashes, locked JSON Schema, and JSONL telemetry), verifies that
# the GitHub PR matches THIS gate's branch naming, exact reviewed headRefOid and baseRefOid,
# and confirms origin/main contains both the merge commit and all gate deliverables.
# ============================================================================
if ($Action -eq 'SyncMerge') {
  $dirty = (Invoke-Git @('status', '--porcelain')).StdOut
  if (-not [string]::IsNullOrWhiteSpace($dirty)) {
    throw "SYNCMERGE BLOCKED: Working tree has uncommitted changes:`n$dirty"
  }

  $rulesPath = Join-Path $govRoot 'scripts\gate-rules.json'
  $schemaPath = Join-Path $govRoot 'schemas\review-verdict.schema.json'
  if (-not (Test-Path -LiteralPath $rulesPath) -or -not (Test-Path -LiteralPath $schemaPath)) {
    throw "SYNCMERGE BLOCKED: Missing governance rules or schema in $govRoot."
  }
  $rulesConfig = Read-Utf8File $rulesPath | ConvertFrom-Json -Depth 15
  $gateRule = $rulesConfig.gates.$Gate

  if (-not [string]::IsNullOrWhiteSpace($NextGate)) {
    $expectedNextInt = [int]$Gate + 1
    if ($expectedNextInt -gt 7 -or [int]$NextGate -ne $expectedNextInt) {
      throw "SYNCMERGE BLOCKED: NextGate ($NextGate) must sequentially follow Gate ($Gate)."
    }
    if (-not [string]::IsNullOrWhiteSpace($NextBranchName) -and $NextBranchName -notmatch ("^gate-{0}-.+" -f $NextGate)) {
      throw "SYNCMERGE BLOCKED: NextBranchName ($NextBranchName) must match convention 'gate-$NextGate-*'."
    }
  }

  $st = Load-PipelineState
  $gs = Ensure-GateState $st $Gate
  if (-not $gs['pr_number']) {
    throw "SYNCMERGE BLOCKED: Gate $Gate has no recorded PR number in pipeline-state.json."
  }
  if ($gs['execution_mode'] -ne 'REAL_CODEX_CLI' -or $gs['outcome_category'] -ne 'MODEL_VERDICT_PASS' -or $gs['latest_verdict'] -ne 'PASS') {
    throw "SYNCMERGE BLOCKED: Gate $Gate does not hold a verified REAL_CODEX_CLI PASS state."
  }

  $reviewedBase = [string]$gs['base_sha']
  $reviewedHead = [string]$gs['head_sha']
  $expectedGovForSync = if ($Gate -eq '00') { $reviewedHead } else { $reviewedBase }
  if ([string]::IsNullOrWhiteSpace($reviewedBase) -or [string]::IsNullOrWhiteSpace($reviewedHead)) {
    throw "SYNCMERGE BLOCKED: Gate $Gate is missing reviewed base_sha or head_sha."
  }
  if ([string]$gs['governance_rule_sha'] -ne $expectedGovForSync) {
    throw "SYNCMERGE BLOCKED: governance_rule_sha ($($gs['governance_rule_sha'])) does not match expected governance anchor ($expectedGovForSync)."
  }

  # Verify reviewedBase..reviewedHead in Git actually contains this gate's required deliverables and only allowed paths
  $syncChangedRaw = (Invoke-Git @('diff', '--name-only', "$reviewedBase..$reviewedHead")).StdOut
  $syncChanged = @($syncChangedRaw -split "`r?`n" | Where-Object { $_ -ne '' })
  foreach ($scp in $syncChanged) {
    $okPat = $false
    foreach ($pat in $gateRule.allowed_path_patterns) {
      if ($scp -match $pat) { $okPat = $true; break }
    }
    if (-not $okPat) {
      throw "SYNCMERGE BLOCKED: Reviewed commit range contains path '$scp' outside Gate $Gate allowlist."
    }
  }
  $reviewedTree = @(((Invoke-Git @('ls-tree', '-r', '--name-only', $reviewedHead)).StdOut) -split "`r?`n" | Where-Object { $_ -ne '' })
  foreach ($reqDel in $gateRule.required_deliverables) {
    if ($reviewedTree -notcontains $reqDel) {
      throw "SYNCMERGE BLOCKED: Reviewed commit ($reviewedHead) is missing Gate $Gate required deliverable '$reqDel'."
    }
  }
  foreach ($rf in $reviewedTree) {
    foreach ($fpat in $gateRule.forbidden_existing_at_head_patterns) {
      if ($rf -match $fpat) {
        throw "SYNCMERGE BLOCKED: Reviewed commit ($reviewedHead) contains forbidden file '$rf' for Gate $Gate."
      }
    }
  }
  $reviewedGov = $expectedGovForSync

  # Re-verify all 4 PASS review artifacts on disk (SHA256 + schema + JSONL telemetry)
  $repPath = [string]$gs['latest_report_path']
  $jsnPath = [string]$gs['latest_json_path']
  $evtPath = [string]$gs['latest_events_path']
  $logPath = [string]$gs['latest_log_path']
  $hashes  = $gs['artifact_hashes']

  foreach ($p in @($repPath, $jsnPath, $evtPath, $logPath)) {
    if ([string]::IsNullOrWhiteSpace($p) -or -not (Test-Path -LiteralPath $p)) {
      throw "SYNCMERGE BLOCKED: Missing mandatory review artifact '$p'."
    }
  }
  if ($null -eq $hashes -or
      (Get-FileHash -LiteralPath $repPath -Algorithm SHA256).Hash -ne $hashes['report_sha256'] -or
      (Get-FileHash -LiteralPath $jsnPath -Algorithm SHA256).Hash -ne $hashes['verdict_sha256'] -or
      (Get-FileHash -LiteralPath $evtPath -Algorithm SHA256).Hash -ne $hashes['events_sha256'] -or
      (Get-FileHash -LiteralPath $logPath -Algorithm SHA256).Hash -ne $hashes['log_sha256']) {
    throw 'SYNCMERGE BLOCKED: Review artifact SHA256 mismatch detected (tampered state or report file)!'
  }

  $recheck = Test-CodexTelemetryAndVerdict `
    -VerdictJsonPath $jsnPath `
    -EventsJsonlPath $evtPath `
    -CodexLogPath $logPath `
    -SchemaPath $schemaPath `
    -ExpectedGate $Gate `
    -ExpectedBaseSha $reviewedBase `
    -ExpectedHeadSha $reviewedHead `
    -ExpectedGovSha $reviewedGov `
    -RequireRealTelemetry $true

  if (-not $recheck.Ok -or $recheck.VerdictObj.verdict -ne 'PASS' -or $recheck.VerdictObj.evidence_status -ne 'SUFFICIENT') {
    throw "SYNCMERGE BLOCKED: Independent PASS telemetry verification failed for Gate ${Gate}: $($recheck.Reason)"
  }

  # Query GitHub PR metadata and verify it belongs to THIS gate and THIS exact reviewed PASS SHA!
  $prViewRaw = (& gh pr view $gs['pr_number'] --json number,url,state,mergedAt,mergeCommit,headRefName,headRefOid,baseRefName,baseRefOid 2>&1 | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) {
    throw "SYNCMERGE BLOCKED: Failed to query GitHub PR #$($gs['pr_number']): $prViewRaw"
  }
  $prMeta = $prViewRaw | ConvertFrom-Json

  if ($prMeta.baseRefName -ne 'main') {
    throw "SYNCMERGE BLOCKED: PR #$($prMeta.number) baseRefName ($($prMeta.baseRefName)) is not 'main'."
  }
  if ($prMeta.headRefName -notmatch ("^gate-{0}(-|$)" -f $Gate)) {
    throw "SYNCMERGE BLOCKED: PR #$($prMeta.number) headRefName ($($prMeta.headRefName)) does not belong to Gate $Gate ('gate-$Gate-*')."
  }
  if ($prMeta.headRefOid -ne $reviewedHead) {
    throw "SYNCMERGE BLOCKED: PR #$($prMeta.number) headRefOid ($($prMeta.headRefOid)) does not match Gate $Gate reviewed PASS head_sha ($reviewedHead)!"
  }

  if ($prMeta.state -ne 'MERGED') {
    if ($prMeta.baseRefOid -ne $reviewedBase) {
      throw "SYNCMERGE BLOCKED: Open PR #$($prMeta.number) baseRefOid ($($prMeta.baseRefOid)) moved from reviewed PASS base_sha ($reviewedBase); re-review required!"
    }
    Write-Output "PR_STATUS: $($prMeta.state) (PR #$($prMeta.number) for Gate $Gate is verified at headRefOid=$reviewedHead, awaiting PM merge)"
    exit 10
  }

  if ($null -eq $prMeta.mergeCommit -or [string]::IsNullOrWhiteSpace($prMeta.mergeCommit.oid)) {
    throw "SYNCMERGE BLOCKED: PR #$($prMeta.number) reports MERGED without a valid mergeCommit.oid."
  }

  [void](Invoke-Git @('fetch', 'origin', 'main'))
  $remoteMain = (Invoke-Git @('rev-parse', 'origin/main')).StdOut
  $mergeOid = [string]$prMeta.mergeCommit.oid

  # Verify fixed original reviewedBase and mergeCommit git ancestry (do NOT compare mutable post-merge PR baseRefOid!)
  $baseAncHead = Invoke-Git @('merge-base', '--is-ancestor', $reviewedBase, $reviewedHead) -AllowFail
  if ($baseAncHead.ExitCode -ne 0) {
    throw "SYNCMERGE BLOCKED: Fixed reviewedBase ($reviewedBase) is not an ancestor of reviewedHead ($reviewedHead)."
  }
  $baseAncMerge = Invoke-Git @('merge-base', '--is-ancestor', $reviewedBase, $mergeOid) -AllowFail
  if ($baseAncMerge.ExitCode -ne 0 -or $reviewedBase -eq $mergeOid) {
    throw "SYNCMERGE BLOCKED: PR #$($prMeta.number) mergeCommit ($mergeOid) does not descend from fixed reviewedBase ($reviewedBase)!"
  }
  $anc = Invoke-Git @('merge-base', '--is-ancestor', $mergeOid, $remoteMain) -AllowFail
  if ($anc.ExitCode -ne 0) {
    throw "SYNCMERGE BLOCKED: PR #$($prMeta.number) mergeCommit ($mergeOid) is not an ancestor of origin/main ($remoteMain)."
  }

  # Confirm every required deliverable of Gate $Gate exists on origin/main after merge
  foreach ($deliv in $gateRule.required_deliverables) {
    $delivCheck = Invoke-Git @('cat-file', '-e', "${remoteMain}:${deliv}") -AllowFail
    if ($delivCheck.ExitCode -ne 0) {
      throw "SYNCMERGE BLOCKED: Required Gate $Gate deliverable '$deliv' is missing on origin/main ($remoteMain)!"
    }
  }

  $gs['pr_url'] = [string]$prMeta.url
  $gs['pr_head_sha'] = [string]$prMeta.headRefOid
  $gs['pr_base_sha'] = [string]$prMeta.baseRefOid
  $gs['merged'] = $true
  $gs['merged_commit_sha'] = $mergeOid

  [void](Invoke-Git @('checkout', 'main'))
  [void](Invoke-Git @('merge', '--ff-only', 'origin/main'))

  if (-not [string]::IsNullOrWhiteSpace($NextBranchName)) {
    [void](Invoke-Git @('checkout', '-B', $NextBranchName, 'origin/main'))
    if (-not [string]::IsNullOrWhiteSpace($NextGate)) {
      $st['current_gate'] = $NextGate
      [void](Ensure-GateState $st $NextGate)
    }
  }

  Save-PipelineState $st
  Write-Output "MERGED_VERIFIED: Gate $Gate PR #$($prMeta.number) (headRefOid=$reviewedHead) merged at $mergeOid (origin/main=$remoteMain)"
  exit 0
}
