#requires -Version 7.4
<#
.SYNOPSIS
  Stage-Gate Read-Only Codex Review, Anti-Tamper Precheck, PR Opener & Resume State Runner.
.DESCRIPTION
  Enforces Gate 0..7 workflow for TaylorShiehUSI/hiking-club:
  - Uses pwsh 7.4+ and strict UTF-8 (no BOM) across Chinese paths, stdin prompts, and reports.
  - Stores pipeline-state.json and gate-XX-roundN.md outside the Git working tree so reports never mutate HEAD SHA.
  - For Gate 01..07, loads governance rules, prompt template, JSON schema, and runner script directly from approved base_sha (origin/main).
  - Separately classifies MODEL_VERDICT_PASS, MODEL_VERDICT_BLOCK, INSUFFICIENT_EVIDENCE, PRECHECK_FAILED, and CLI_EXECUTION_ERROR.
#>
[CmdletBinding()]
param(
  [ValidateSet('Review', 'OpenPR', 'SyncMerge', 'Status')]
  [string]$Action = 'Review',

  [ValidateSet('00', '01', '02', '03', '04', '05', '06', '07')]
  [string]$Gate = '00',

  [string]$RepoDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,

  [string]$RunnerDataDir = (Join-Path $env:LOCALAPPDATA 'hiking-club-gate-runner'),

  [string]$CodexPath = 'C:\Users\GE75\AppData\Roaming\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe',

  [int]$TimeoutSeconds = 480,

  [string[]]$ExternalEvidencePaths = @(),

  [string]$PRTitle = '',

  [string]$PRExtraNotes = '',

  [string]$NextGate = '',

  [string]$NextBranchName = '',

  [ValidateSet('None', 'ValidBlock', 'ValidPass', 'InvalidJson', 'SimulateTimeout', 'WrongSha')]
  [string]$StubMode = 'None',

  [string]$LockedGovernanceDir = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8NoBom
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom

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

# Ensure out-of-worktree runner directories exist and verify they are OUTSIDE RepoDir
$resolvedRepo = (Resolve-Path -LiteralPath $RepoDir).Path.TrimEnd('\')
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
    repo_dir      = $resolvedRepo
    current_gate  = $Gate
    updated_at    = (Get-Date).ToString('o')
    gates         = @{}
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
# GOVERNANCE LOCK: For Gate 01..07 in Review mode, execute locked governance from origin/main
# ============================================================================
if ($Action -eq 'Review' -and $Gate -ne '00' -and [string]::IsNullOrWhiteSpace($LockedGovernanceDir)) {
  [void](Invoke-Git @('fetch', 'origin', 'main'))
  $approvedBaseSha = (Invoke-Git @('rev-parse', 'origin/main')).StdOut
  $candidateHeadSha = (Invoke-Git @('rev-parse', 'HEAD')).StdOut

  $govPaths = @(
    'AGENTS.md',
    'schemas/review-verdict.schema.json',
    'scripts/gate-rules.json',
    'scripts/review-prompt-template.md',
    'scripts/review-gate.ps1'
  )

  # Verify candidate branch did NOT alter any governance file relative to origin/main
  $govDiff = (Invoke-Git (@('diff', '--name-only', "$approvedBaseSha..$candidateHeadSha", '--') + $govPaths)).StdOut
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
    Write-Utf8File -Path $repPath -Content "# Gate $Gate Round $($gs['round']) — PRECHECK_FAILED`n`nCandidate branch modified locked governance files:`n$govDiff"
    $gs['latest_report_path'] = $repPath
    Save-PipelineState $st
    [Console]::Error.WriteLine("GOVERNANCE TAMPER BLOCKED: Candidate branch modified locked governance files:`n$govDiff")
    exit 2
  }

  $tempGovDir = Join-Path ([System.IO.Path]::GetTempPath()) "hiking-locked-gov-$approvedBaseSha"
  New-Item -ItemType Directory -Force -Path (Join-Path $tempGovDir 'scripts'), (Join-Path $tempGovDir 'schemas') | Out-Null
  foreach ($gp in $govPaths) {
    $blob = (Invoke-Git @('show', "${approvedBaseSha}:${gp}")).StdOut
    Write-Utf8File -Path (Join-Path $tempGovDir ($gp -replace '/', '\')) -Content $blob
  }

  $pwshExe = (Get-Process -Id $PID).Path
  $reArgs = @(
    '-NoProfile',
    '-File', (Join-Path $tempGovDir 'scripts\review-gate.ps1'),
    '-Action', 'Review',
    '-Gate', $Gate,
    '-RepoDir', $resolvedRepo,
    '-RunnerDataDir', $resolvedRunner,
    '-CodexPath', $CodexPath,
    '-TimeoutSeconds', $TimeoutSeconds,
    '-StubMode', $StubMode,
    '-LockedGovernanceDir', $tempGovDir
  )
  if ($ExternalEvidencePaths.Count -gt 0) {
    $reArgs += '-ExternalEvidencePaths'
    $reArgs += ($ExternalEvidencePaths -join ',')
  }
  & $pwshExe @reArgs
  exit $LASTEXITCODE
}

# ============================================================================
# ACTION: REVIEW
# ============================================================================
if ($Action -eq 'Review') {
  $st = Load-PipelineState
  $st['current_gate'] = $Gate
  $gs = Ensure-GateState $st $Gate
  $round = [int]$gs['round'] + 1
  $execMode = if ($StubMode -eq 'None') { 'REAL_CODEX_CLI' } else { 'STUB_TEST' }

  $reportMdPath = Join-Path $reportsDir ("gate-{0}-round{1}.md" -f $Gate, $round)
  $verdictJsonPath = Join-Path $reportsDir ("gate-{0}-round{1}.verdict.json" -f $Gate, $round)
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
    $gs['rounds'] += @{
      round            = $round
      base_sha         = $BaseShaVal
      head_sha         = $HeadShaVal
      execution_mode   = $execMode
      outcome_category = $Category
      verdict          = 'BLOCK'
      report_path      = $reportMdPath
      timestamp        = (Get-Date).ToString('o')
    }
    Save-PipelineState $st
    Write-Output "[$Category] Gate $Gate Round $round -> BLOCK. Report: $reportMdPath"
    exit $ExitCodeVal
  }

  # 1. Working tree must be completely clean so HEAD SHA matches disk 100%
  $dirty = (Invoke-Git @('status', '--porcelain')).StdOut
  $headSha = (Invoke-Git @('rev-parse', 'HEAD')).StdOut
  if (-not [string]::IsNullOrWhiteSpace($dirty)) {
    $dirtyMsg = ('工作樹存在未提交或未追蹤變更，受審 HEAD 無法固定：{0}```text{0}{1}{0}```' -f "`n", $dirty)
    Record-FailureAndExit -Category 'PRECHECK_FAILED' -Reason $dirtyMsg -BaseShaVal 'UNKNOWN' -HeadShaVal $headSha -GovShaVal 'UNKNOWN' -ExitCodeVal 2
  }

  # 2. Fetch and verify remote origin/main baseline
  $fetchRes = Invoke-Git @('fetch', 'origin', 'main') -AllowFail
  if ($fetchRes.ExitCode -ne 0) {
    Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason "無法同步遠端 origin/main：$($fetchRes.StdErr)" -BaseShaVal 'UNKNOWN' -HeadShaVal $headSha -GovShaVal 'UNKNOWN' -ExitCodeVal 3
  }
  $baseSha = (Invoke-Git @('rev-parse', 'origin/main')).StdOut
  $govRoot = if ([string]::IsNullOrWhiteSpace($LockedGovernanceDir)) { $resolvedRepo } else { $LockedGovernanceDir }
  $govSha = if ($Gate -eq '00') { $headSha } else { $baseSha }

  if ($baseSha -eq $headSha) {
    Record-FailureAndExit -Category 'PRECHECK_FAILED' -Reason "受審 HEAD ($headSha) 與基準 origin/main 相同，尚無候選變更提交。" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 2
  }

  $ancRes = Invoke-Git @('merge-base', '--is-ancestor', $baseSha, $headSha) -AllowFail
  if ($ancRes.ExitCode -ne 0) {
    Record-FailureAndExit -Category 'PRECHECK_FAILED' -Reason "候選分支未基於最新 origin/main ($baseSha)，請先同步基線後重新提交。" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 2
  }

  # 3. Load gate-rules.json and schema from governance root
  $rulesPath = Join-Path $govRoot 'scripts\gate-rules.json'
  $schemaPath = Join-Path $govRoot 'schemas\review-verdict.schema.json'
  $promptTplPath = Join-Path $govRoot 'scripts\review-prompt-template.md'
  foreach ($reqGov in @($rulesPath, $schemaPath, $promptTplPath)) {
    if (-not (Test-Path -LiteralPath $reqGov)) {
      Record-FailureAndExit -Category 'PRECHECK_FAILED' -Reason "缺少必要治理檔案：$reqGov" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 2
    }
  }
  $rulesConfig = Read-Utf8File $rulesPath | ConvertFrom-Json -Depth 15
  $gateRule = $rulesConfig.gates.$Gate

  # 4. Verify previous gate merged into origin/main
  if ($null -ne $gateRule.required_prev_gate -and $gateRule.required_prev_gate -ne '') {
    $prevGateId = [string]$gateRule.required_prev_gate
    $prevMarker = [string]$gateRule.required_prev_marker_file
    $markerCheck = Invoke-Git @('cat-file', '-e', "${baseSha}:${prevMarker}") -AllowFail
    if ($markerCheck.ExitCode -ne 0) {
      $prevMsg = ('前關（Gate {0}）交付物 `{1}` 尚未合併進入遠端 origin/main ({2})，禁止偷跑 Gate {3}！' -f $prevGateId, $prevMarker, $baseSha, $Gate)
      Record-FailureAndExit -Category 'PRECHECK_FAILED' -Reason $prevMsg -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 2
    }
    $prevState = Ensure-GateState $st $prevGateId
    if (-not $prevState['merged']) {
      $prevState['merged'] = $true
      $prevState['merged_commit_sha'] = $baseSha
    }
  }

  # 5. Verify changed paths match allowed_path_patterns and HEAD has no forbidden files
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
    Record-FailureAndExit -Category 'PRECHECK_FAILED' -Reason ("變更檔案超出 Gate $Gate 允許範圍：`n- " + ($outOfScope -join "`n- ")) -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 2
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
    Record-FailureAndExit -Category 'PRECHECK_FAILED' -Reason ("HEAD 工作樹包含本關禁止存在之超前檔案：`n- " + ($forbiddenFound -join "`n- ")) -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 2
  }

  # 6. Verify required deliverables exist at HEAD
  $missingDeliverables = @()
  foreach ($deliv in $gateRule.required_deliverables) {
    if ($headFiles -notcontains $deliv) {
      $missingDeliverables += $deliv
    }
  }
  if ($missingDeliverables.Count -gt 0) {
    Record-FailureAndExit -Category 'INSUFFICIENT_EVIDENCE' -Reason ("缺少 Gate $Gate 必要交付物：`n- " + ($missingDeliverables -join "`n- ")) -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 4
  }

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

  # 7. Verify Codex CLI binary & version (when in REAL_CODEX_CLI mode)
  if ($StubMode -eq 'None') {
    if (-not (Test-Path -LiteralPath $CodexPath)) {
      Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason "找不到 Codex CLI 執行檔：$CodexPath" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
    }
    $verOut = (& $CodexPath --version 2>&1 | Out-String).Trim()
    if (-not $verOut.StartsWith([string]$rulesConfig.expected_codex_version_prefix)) {
      Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason "Codex CLI 版本不符預期前綴（預期 $($rulesConfig.expected_codex_version_prefix)*，實際：$verOut）" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
    }
  }

  # 8. Build UTF-8 Review Prompt
  $changedNameStatus = (Invoke-Git @('diff', '--name-status', "$baseSha..$headSha")).StdOut
  $delivBlock = ($gateRule.required_deliverables | ForEach-Object { '- `{0}`' -f $_ }) -join "`n"
  $checkBlock = ($gateRule.checklist | ForEach-Object { "- $_" }) -join "`n"

  $priorFindings = @($gs['finding_history'])
  $priorBlock = if ($priorFindings.Count -eq 0) {
    "本輪為此關卡首次送審（無前輪退件紀錄）。"
  } else {
    ($priorFindings | ConvertTo-Json -Depth 10)
  }
  $extBlock = if ($extLines.Count -eq 0) {
    "無額外工作樹外檔案（所有審查證據位於儲存庫受審 Commit 內）。"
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

  if (Test-Path -LiteralPath $verdictJsonPath) { Remove-Item -LiteralPath $verdictJsonPath -Force }

  # 9. Invoke Codex CLI (or deterministic StubMode for failure-mode tests)
  if ($StubMode -ne 'None') {
    Write-Utf8File -Path $codexLogPath -Content "STUB_TEST mode invoked: $StubMode"
    switch ($StubMode) {
      'SimulateTimeout' {
        Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason "Codex CLI 執行逾時（Stub 模擬超時測試）。" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
      }
      'InvalidJson' {
        Write-Utf8File -Path $verdictJsonPath -Content "{ invalid json payload"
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
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $CodexPath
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
      '--color', 'never',
      '-C', $resolvedRepo,
      '--output-schema', $schemaPath,
      '--output-last-message', $verdictJsonPath,
      '-'
    )
    foreach ($ca in $cliArgs) { $psi.ArgumentList.Add($ca) }

    $proc = [System.Diagnostics.Process]::Start($psi)
    $promptBytes = $utf8NoBom.GetBytes($promptText)
    $proc.StandardInput.BaseStream.Write($promptBytes, 0, $promptBytes.Length)
    $proc.StandardInput.BaseStream.Flush()
    $proc.StandardInput.Close()

    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()

    $finished = $proc.WaitForExit($TimeoutSeconds * 1000)
    if (-not $finished) {
      try { $proc.Kill($true) } catch {}
      Write-Utf8File -Path $codexLogPath -Content "TIMEOUT after ${TimeoutSeconds}s"
      Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason "Codex CLI 執行超過 ${TimeoutSeconds} 秒逾時，已中止程序並禁止開立 PR。" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
    }

    $cOut = $outTask.GetAwaiter().GetResult()
    $cErr = $errTask.GetAwaiter().GetResult()
    Write-Utf8File -Path $codexLogPath -Content "=== EXIT CODE: $($proc.ExitCode) ===`n=== STDOUT ===`n$cOut`n=== STDERR ===`n$cErr"

    if ($proc.ExitCode -ne 0) {
      $cliErrMsg = ('Codex CLI 非零退出碼（Exit {0}）。請檢查日誌：`{1}`' -f $proc.ExitCode, $codexLogPath)
      Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason $cliErrMsg -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
    }
  }

  # 10. Parse and strictly validate JSON verdict output
  if (-not (Test-Path -LiteralPath $verdictJsonPath)) {
    Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason "Codex CLI 未產出裁決 JSON 檔案：$verdictJsonPath" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
  }

  $rawJsonText = Read-Utf8File $verdictJsonPath
  $schemaText = Read-Utf8File $schemaPath
  if (-not ($rawJsonText | Test-Json -Schema $schemaText -ErrorAction SilentlyContinue)) {
    $schemaErrMsg = ('Codex 輸出未通過 JSON Schema 驗證。原始內容：{0}```json{0}{1}{0}```' -f "`n", $rawJsonText)
    Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason $schemaErrMsg -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
  }

  $vObj = $rawJsonText | ConvertFrom-Json -Depth 15
  if ($vObj.reviewed_base_sha -ne $baseSha -or $vObj.reviewed_head_sha -ne $headSha -or $vObj.governance_rule_sha -ne $govSha) {
    Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason "Codex 回傳之受審 SHA 與實際送審座標不符（預期 base=$baseSha, head=$headSha, gov=$govSha；實際 base=$($vObj.reviewed_base_sha), head=$($vObj.reviewed_head_sha), gov=$($vObj.governance_rule_sha)）。" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
  }

  # Check consistency between findings, evidence_status, and verdict
  $openBlocking = @($vObj.findings | Where-Object {
    ($_.status -in @('OPEN', 'REOPENED')) -and ($_.blocking -eq $true -or $_.severity -in @('CRITICAL', 'MAJOR'))
  })

  if ($vObj.verdict -eq 'PASS' -and ($vObj.evidence_status -ne 'SUFFICIENT' -or $openBlocking.Count -gt 0)) {
    Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason "Codex 輸出邏輯矛盾：存在未解決之阻斷性退件或證據不足，卻回傳 PASS，系統自動攔截並拒絕採認。" -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
  }

  # Check that all prior round finding IDs were preserved
  $returnedIds = @($vObj.findings | ForEach-Object { $_.id })
  $missingPriorIds = @($priorFindings | ForEach-Object { $_['id'] } | Where-Object { $returnedIds -notcontains $_ })
  if ($missingPriorIds.Count -gt 0) {
    Record-FailureAndExit -Category 'CLI_EXECUTION_ERROR' -Reason ("重審未保留前輪退件編號：" + ($missingPriorIds -join ', ')) -BaseShaVal $baseSha -HeadShaVal $headSha -GovShaVal $govSha -ExitCodeVal 3
  }

  $outcomeCat = if ($vObj.evidence_status -eq 'INSUFFICIENT') {
    'INSUFFICIENT_EVIDENCE'
  } elseif ($vObj.verdict -eq 'PASS') {
    'MODEL_VERDICT_PASS'
  } else {
    'MODEL_VERDICT_BLOCK'
  }

  # 11. Render out-of-worktree gate-XX-roundN.md report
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

  # 12. Persist pipeline-state.json outside worktree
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
  $gs['finding_history'] = $newHistory
  $gs['rounds'] += @{
    round            = $round
    base_sha         = $baseSha
    head_sha         = $headSha
    governance_sha   = $govSha
    execution_mode   = $execMode
    outcome_category = $outcomeCat
    verdict          = [string]$vObj.verdict
    report_path      = $reportMdPath
    json_path        = $verdictJsonPath
    log_path         = $codexLogPath
    timestamp        = (Get-Date).ToString('o')
  }
  Save-PipelineState $st

  Write-Output "VERDICT: $($vObj.verdict) | Category: $outcomeCat | Mode: $execMode | Head: $headSha | Report: $reportMdPath"
  if ($vObj.verdict -eq 'PASS' -and $outcomeCat -eq 'MODEL_VERDICT_PASS') {
    exit 0
  } else {
    exit 1
  }
}

# ============================================================================
# ACTION: OPENPR
# ============================================================================
if ($Action -eq 'OpenPR') {
  $st = Load-PipelineState
  $gs = Ensure-GateState $st $Gate

  if ($gs['execution_mode'] -ne 'REAL_CODEX_CLI') {
    throw "PR CREATION BLOCKED: Latest verdict for Gate $Gate was NOT produced by REAL_CODEX_CLI (mode=$($gs['execution_mode']))."
  }
  if ($gs['outcome_category'] -ne 'MODEL_VERDICT_PASS' -or $gs['latest_verdict'] -ne 'PASS') {
    throw "PR CREATION BLOCKED: Gate $Gate does not hold a valid PASS verdict (category=$($gs['outcome_category']), verdict=$($gs['latest_verdict']))."
  }

  $dirty = (Invoke-Git @('status', '--porcelain')).StdOut
  if (-not [string]::IsNullOrWhiteSpace($dirty)) {
    throw "PR CREATION BLOCKED: Working tree is dirty; refusing to push."
  }

  [void](Invoke-Git @('fetch', 'origin', 'main'))
  $currentHead = (Invoke-Git @('rev-parse', 'HEAD')).StdOut
  $currentBase = (Invoke-Git @('rev-parse', 'origin/main')).StdOut
  $branchName = (Invoke-Git @('rev-parse', '--abbrev-ref', 'HEAD')).StdOut

  if ($branchName -eq 'main') {
    throw "PR CREATION BLOCKED: Cannot open PR directly from main branch."
  }
  if ($currentHead -ne $gs['head_sha']) {
    throw "PR CREATION BLOCKED: Current HEAD ($currentHead) differs from reviewed PASS HEAD ($($gs['head_sha'])). Re-run Review first!"
  }
  if ($currentBase -ne $gs['base_sha']) {
    throw "PR CREATION BLOCKED: Remote origin/main ($currentBase) moved from reviewed base ($($gs['base_sha'])). Rebase and re-run Review first!"
  }
  if (-not (Test-Path -LiteralPath $gs['latest_report_path'])) {
    throw "PR CREATION BLOCKED: Missing out-of-worktree report at $($gs['latest_report_path'])."
  }

  # Push candidate branch to origin
  [void](Invoke-Git @('push', '-u', 'origin', $branchName))

  $reportContent = Read-Utf8File $gs['latest_report_path']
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

  # Check if open PR already exists for this branch
  $existingJson = (& gh pr list --head $branchName --base main --state open --json number,url 2>&1 | Out-String).Trim()
  $existingList = $existingJson | ConvertFrom-Json
  if (@($existingList).Count -gt 0) {
    $prNum = $existingList[0].number
    & gh pr edit $prNum --title $effectiveTitle --body-file $prBodyPath | Out-Null
  } else {
    & gh pr create --base main --head $branchName --title $effectiveTitle --body-file $prBodyPath | Out-Null
  }

  # Re-verify remote PR headRefOid and baseRefOid against reviewed SHAs!
  $prViewRaw = (& gh pr view $branchName --json number,url,headRefOid,baseRefOid,state 2>&1 | Out-String).Trim()
  $prMeta = $prViewRaw | ConvertFrom-Json
  if ($prMeta.headRefOid -ne $gs['head_sha']) {
    throw "REMOTE PR SHA MISMATCH: Remote PR headRefOid ($($prMeta.headRefOid)) != reviewed HEAD ($($gs['head_sha']))!"
  }

  $gs['pr_number'] = $prMeta.number
  $gs['pr_url'] = $prMeta.url
  $gs['pr_head_sha'] = $prMeta.headRefOid
  $gs['pr_base_sha'] = $prMeta.baseRefOid
  Save-PipelineState $st

  Write-Output "PR_READY: #$($prMeta.number) $($prMeta.url) (verified remote headRefOid=$($prMeta.headRefOid))"
  exit 0
}

# ============================================================================
# ACTION: SYNCMERGE
# ============================================================================
if ($Action -eq 'SyncMerge') {
  $st = Load-PipelineState
  $gs = Ensure-GateState $st $Gate
  if (-not $gs['pr_number']) {
    throw "Gate $Gate has no recorded PR number in pipeline-state.json."
  }

  $prViewRaw = (& gh pr view $gs['pr_number'] --json number,url,state,mergedAt,mergeCommit,headRefOid 2>&1 | Out-String).Trim()
  $prMeta = $prViewRaw | ConvertFrom-Json
  if ($prMeta.state -ne 'MERGED') {
    Write-Output "PR_STATUS: $($prMeta.state) (PR #$($prMeta.number) is not merged yet)"
    exit 10
  }

  [void](Invoke-Git @('fetch', 'origin', 'main'))
  $remoteMain = (Invoke-Git @('rev-parse', 'origin/main')).StdOut
  $mergeOid = $prMeta.mergeCommit.oid
  $anc = Invoke-Git @('merge-base', '--is-ancestor', $mergeOid, $remoteMain) -AllowFail
  if ($anc.ExitCode -ne 0) {
    throw "PR #$($prMeta.number) reports MERGED ($mergeOid), but $mergeOid is not yet in origin/main ($remoteMain)."
  }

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
  Write-Output "MERGED_VERIFIED: Gate $Gate PR #$($prMeta.number) merged at $mergeOid (origin/main=$remoteMain)"
  exit 0
}
