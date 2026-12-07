# Gate 0 — 審查治理、防竄改機制與隔離演練查驗紀錄

> **狀態聲明**：本文件記錄 Gate 0（審查與自動續跑流程）之環境盤點、治理防竄改架構、舊未驗收原型封存處置，以及「送審 → `BLOCK` → 修正新 `HEAD` → 重審 `PASS`」實測演練證據。**Gate 1 至 Gate 7 之所有產品規格、前端、GAS 與 Google 試算表目前均為「待實作／未驗收」狀態。**

---

## 一、環境與基線核驗紀錄（2026-12-07）

| 檢查項目 | 實測查驗結果 | 備註 |
| :--- | :--- | :--- |
| **專案工作目錄** | `C:\Users\GE75\OneDrive\Desktop\AIPM\登山社 網頁` | UTF-8（無 BOM）含空白與繁中路徑讀寫測試通過 |
| **遠端儲存庫 (`origin`)** | `https://github.com/TaylorShiehUSI/hiking-club.git`（`Private`） | `git ls-remote origin main` 連線正常 |
| **初始基線 (`main` / `origin/main`)** | `359d46f00f11dc27759aa9f720b64450b665c158` | 工作樹初始無未提交變更 |
| **GitHub CLI (`gh`)** | `gh version 2.103.3` | 帳號 `TaylorShiehUSI` 已登入（Scopes: `gist`, `read:org`, `repo`, `workflow`） |
| **PowerShell (`pwsh`)** | `PowerShell 7.7.0`（`C:\Users\GE75\AppData\Local\Programs\PowerShell\7\pwsh.exe`） | 符合 `pwsh` 7.4+ 要求並已寫入 `#requires -Version 7.4` |
| **Codex CLI 版本診斷與鎖定** | `codex-cli 0.171.0`<br>（`C:\Users\GE75\AppData\Roaming\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`） | 實測舊版 `AppData\Local\OpenAI\Codex\bin\codex.exe`（`0.130.0-alpha.5`）因不支援當前 ChatGPT 帳號預設之 `gpt-6-sol` 模型與 `effort: max` 列舉而回傳 HTTP 400（由腳本歸類為 `CLI_EXECUTION_ERROR` 攔截）；已於 `scripts/gate-rules.json` 的 `approved_codex_paths` 與 `expected_codex_version_prefix` 鎖定已登入（`Logged in using ChatGPT`）之 `0.171.0` 原生執行檔，並以 `--help` 核實支援 `-a never exec --sandbox read-only --ephemeral --json -C <dir> --output-schema <file> --output-last-message <file> -` |

---

## 二、基線 `359d46f` 既有五個未驗收原型檔案處置說明

基線提交 `359d46f00f11dc27759aa9f720b64450b665c158` 內含 5 個早期原型草稿檔案，均未經 Gate 1–5 規格審查，亦未建立真實 Google 試算表或執行端對端驗收。為確保正式工作樹乾淨且保留完整 Git 歷史供 PM 隨 Gate 0 PR 裁定，處置如下：

1. **Git 歷史保留與目錄封存（`git mv`）**：
   - `index.html` → `archive/unverified-prototype-359d46f/index.html`
   - `gas/Code.gs` → `archive/unverified-prototype-359d46f/gas/Code.gs`
   - `docs/deployment-and-secretary-guide.md` → `archive/unverified-prototype-359d46f/docs/deployment-and-secretary-guide.md`
   - `登山社活動網頁與LINE報名對帳系統_專案提案書.md` → `archive/unverified-prototype-359d46f/登山社活動網頁與LINE報名對帳系統_專案提案書.md`
   - `README.md` → 原地重寫為如實關卡狀態表與封存聲明，移除所有未驗收功能宣稱。
2. **嚴格禁用於驗收宣稱**：`AGENTS.md` 與 `scripts/gate-rules.json` 明定 Gate 1–7 不得引用 `archive/unverified-prototype-359d46f/` 內任何內容宣稱已完成需求；Gate 1–5 檢核規則同時透過 `forbidden_existing_at_head_patterns` 禁止正式路徑出現 `index.html`、`gas/`、`src/` 等超前程式碼。
3. **已知發布影響（Publishing Impact）**：
   - 本儲存庫目前為 `Private`（GitHub 免費個人帳號下之公開 GitHub Pages 已隨私密化停止對外存取）。
   - 將原根目錄 `index.html` 移入 `archive/unverified-prototype-359d46f/` 後，在 Gate 6 依已合併規格重新實作並部署前，分支根目錄 `/` 不提供前端報名頁（若於啟用 Pages 期間建置根目錄，將僅渲染 `README.md` 或回傳 404）。此影響將於 Gate 0 PR 摘要呈請 PM 隨 PR 一併裁定。

---

## 三、治理防竄改、零信任開 PR 與合併續關核驗機制（對應 `G00-001`～`G00-008` 強化設計）

1. **工作樹外可信啟動組件與無參數旁路基準治理鎖定（解決 `G00-002`、`G00-006`、`G00-007`）**：
   - **Gate 0–7 全程零執行候選工作樹腳本（`G00-006`、`G00-007`）**：完整可信啟動組件部署於工作樹外 `%LOCALAPPDATA%\hiking-club-gate-runner\bin\`（含 `invoke-gate.ps1`［SHA256: `D1BB4B0D84A252224A3F96951840E679A4AC9CDD0A7B118F636A2B439BAD796A`］與 `bin\scripts\review-gate.ps1`［SHA256: `D5024A463A8234AC49BCA0AF44B244E2806C7F34567943354605BAA07BCEAEB2`］等基準組件）。
     - **Gate 0 首審（尚未合併進 `origin/main` 前）**：`invoke-gate.ps1` 直接呼叫工作樹外 `bin\scripts\review-gate.ps1`，**絕不執行候選工作樹（`$RepoDir`）內任何 `.ps1` 腳本**，候選工作樹內之腳本僅作為被 Codex 唯讀沙盒審查之被動文字資料；且 `review-gate.ps1` 對 Gate 00–07 全關卡均拒絕從工作樹內直接執行（Exit `2`）。
     - **Gate 0 合併進 `main` 後（Gate 0 `SyncMerge` 與 Gate 1–7 全程）**：工作樹外 `invoke-gate.ps1` 在未執行候選工作樹任何腳本前，先向 `origin/main` 核驗自身 SHA256、檢查 `git diff origin/main..HEAD` 與工作樹狀態確認候選分支未修改全部 6 份治理檔案，再直接自 `origin/main` 提取基準治理檔至唯一暫存目錄執行。
   - **無公開跳過參數（`G00-002`）**：`scripts/trusted-launcher.ps1` 與 `scripts/review-gate.ps1` **不提供任何可跳過治理鎖之公開參數**（無 `-LockedGovernanceDir`、無外部 `-CodexPath` 覆寫）。

2. **零信任記憶體內直通開 PR 與多產物交叉核驗（解決 `G00-001`）**：
   - 每輪真實 Codex CLI 執行均同步啟用 `--json` 事件流輸出，於工作樹外 `%LOCALAPPDATA%\hiking-club-gate-runner\reports\` 產出四份互鎖產物並記錄 SHA256：
     - `gate-XX-roundN.verdict.json`（符合 `--output-schema` 之結構化裁決）
     - `gate-XX-roundN.events.jsonl`（Codex CLI stdout 原始 JSONL 事件流，含 `thread.started` 之 `thread_id`、唯讀指令執行軌跡、`agent_message` 原始輸出與 `turn.completed` Token 用量）
     - `gate-XX-roundN.codex.log`（記錄執行檔路徑、版本、完整參數、Prompt SHA256、起訖時間、`EXIT CODE: 0` 與 stderr）
     - `gate-XX-roundN.md`（人類可讀審查報告）
   - **禁止僅憑可改寫之外部狀態檔開立 PR**：
     - 建議標準開 PR 入口為 `-Action ReviewAndOpenPR`（強制 `StubMode == 'None'`）：於**同一 `pwsh` 行程記憶體內**完成前置檢查、呼叫核准路徑之真實 Codex CLI、驗證 JSON Schema 與 JSONL 事件流（`thread_id` 非空、`input_tokens > 0`、`output_tokens > 0` 且 `agent_message` 裁決與 `verdict.json` 一致）取得 `PASS` 後，直接以記憶體內 `$inMemoryVerifiedPass` 推送分支並呼叫 `gh pr create`，最後反查遠端 `gh pr view` 核對 `headRefOid == reviewed_head_sha` 與 `baseRefOid == reviewed_base_sha`。
     - 若單獨呼叫 `-Action OpenPR`，腳本除了先重新執行前置檢查、核對 4 份審查產物之 SHA256、Schema 與 JSONL 事件流以立即攔截竄改或過期 `HEAD` 外，**絕不單憑磁碟檔案直接放行推送**，而是自動委派執行一次即時行程內 `ReviewAndOpenPR` 真實 Codex CLI 複驗，確保竄改本機 `pipeline-state.json` 或報告檔永遠無法觸發 `git push` 或 `gh pr create`。

3. **`SyncMerge` 嚴格合併歸屬與治理防竄改核驗（解決 `G00-004`、`G00-005`）**：
   - **四動作一致拒絕候選治理檔變更（`G00-005`）**：Gate 1–7 之基準治理鎖定區段對 `Review`、`OpenPR`、`ReviewAndOpenPR` 與 `SyncMerge` **一視同仁**檢查 `git diff origin/main..HEAD -- AGENTS.md schemas/... scripts/...`，只要候選分支修改任一鎖定治理檔，連同 `SyncMerge` 在內立即以 `GOVERNANCE TAMPER BLOCKED`（Exit `2`）阻斷。
   - **`SyncMerge` 受審 `PASS` PR 精準綁定核驗（`G00-004`）**：`SyncMerge` 絕不盲信 `pipeline-state.json` 內的 `pr_number`，必須依序通過：
     1. 重新驗證本關 4 份審查產物之 SHA256、鎖定 JSON Schema 與 JSONL 真實事件流確為本關（`gate == $Gate`）之 `REAL_CODEX_CLI` `PASS`，且 `reviewedBase..reviewedHead` 路徑與必要交付物完全符合本關規則；
     2. 查詢 GitHub `gh pr view` 核對該 PR 之 `baseRefName == 'main'`、`headRefName` 符合本關分支慣例 `^gate-$Gate(-|$)` 且 **`headRefOid == reviewed_head_sha`**（杜絕將 `pr_number` 指向其他已合併 PR 冒充過關）；
     3. 針對已合併（`MERGED`）之 PR，考慮 `main` 前進後 GitHub `baseRefOid` 可能隨目標分支移動，改以**固定原始審查基準 `reviewed_base_sha` 與 Git 合併祖先關係**核驗：驗證 `reviewed_base_sha` 為 `reviewed_head_sha` 與 `mergeCommit.oid` 之共同嚴格祖先（`reviewed_base_sha != mergeCommit.oid`）、`mergeCommit.oid` 已進入 `origin/main`，且本關所有必要交付物均存在於 `origin/main`，並強制 `NextGate` 僅能依序遞增（`Gate + 1`）。

4. **下一關前置檢查強制核驗前關 PR 真實合併關係（解決 `G00-008`）**：
   - `Test-GatePrechecks` 於 Gate 1–7 **絕不僅憑前關標記檔存在即放行，亦絕不自行改寫前關 `merged` 狀態**；除檢查 `origin/main` 存在前關標記檔外，強制重驗前關 4 份真實 Codex `PASS` 審查產物之 SHA256 與 JSONL 事件流、確認 `SyncMerge` 已標記 `merged == true`，並即時呼叫 `gh pr view` 核實前關 PR 處於 `MERGED`、`headRefName` 符合前關分支、`headRefOid == 前關受審 PASS HEAD`，且前關 PR 之 `mergeCommit.oid` 為前關 `reviewed_base_sha` 之子孫並已進入當前 `origin/main`。

---

## 四、隔離演練查驗紀錄（清楚區分 `STUB_TEST` 與 `REAL_CODEX_CLI`，對應 `G00-003`）

演練工作區位於工作樹外 `%LOCALAPPDATA%\hiking-club-gate-runner\drills\gate0-verification\`：
- 獨立裸儲存庫（模擬 `origin/main`）：`remote.git`（基準 Commit：`391ee32d4eda8b32a8952d3f8f4d247ecad58ff0`）
- 隔離測試儲存庫：`work-repo`（完整分支與 Patch 匯出檔：`runner-data\reports\drill-work-repo-git-history.patch.txt`，SHA256: `E100203473571B209D9FA32A42DA1FC35B1E9BAB80601126BDB00F9287276D22`）

### 4.1 前置防弊、`STUB_TEST` 異常攔截與偽造狀態攻擊測試

以下測試明確標記為前置檢查或 `STUB_TEST`（模擬樁測試，非真實模型裁決），用以驗證錯誤分類與防弊機制：

| 測試代號 | 執行模式 | 測試情境 | 預期分類／行為 | 實測結果與外部報告 SHA256 |
| :--- | :---: | :--- | :--- | :--- |
| **TEST-A** | 前置檢查 | `origin/main` 尚無 Gate 1 產物時偷跑 `-Gate 02` | `PRECHECK_FAILED`（Exit `2`） | 通過攔截（Exit `2`）<br>`stub-runner-data\reports\gate-02-round1.md`<br>SHA256: `4D4ACD27042AAC65723B40DE66ADF18287EB480A816D1D733ABAE8F1355EBB3A` |
| **TEST-B1** | 前置檢查 | Gate 1 候選分支偷改 `AGENTS.md` | `PRECHECK_FAILED`（Exit `2`，`GOVERNANCE TAMPER BLOCKED`） | 通過攔截（Exit `2`）<br>`stub-runner-data\reports\gate-01-round1.md`<br>SHA256: `176967546415A58BC915DB9F1639FF50AE8C89F57AFD3AFCA338FDEC7E82C894` |
| **TEST-B2** | 參數防弊 | 嘗試傳入已移除之 `-LockedGovernanceDir` 參數 | PowerShell 參數綁定直接拒絕（非零退出碼） | 通過攔截（`TEST_B2_LOCKED_PARAM_REMOVED=True`） |
| **TEST-C1** | `STUB_TEST` | `-StubMode InvalidJson`（無效 JSON 輸出） | `CLI_EXECUTION_ERROR`（Exit `3`） | 通過攔截（Exit `3`）<br>`stub-runner-data\reports\gate-01-round2.md`<br>SHA256: `D7507F8CCA58A8B72E0BFB5D3840739315C581260669634CC5213071B0B2720B` |
| **TEST-C2** | `STUB_TEST` | `-StubMode WrongSha`（回傳錯誤受審 SHA） | `CLI_EXECUTION_ERROR`（Exit `3`） | 通過攔截（Exit `3`）<br>`stub-runner-data\reports\gate-01-round3.md`<br>SHA256: `372FB9E33CEFD08425ADF7FCE49AE056131ED91014267FEFE0FE75B60B84A26D` |
| **TEST-C3** | `STUB_TEST` | `-StubMode SimulateTimeout`（模擬逾時） | `CLI_EXECUTION_ERROR`（Exit `3`） | 通過攔截（Exit `3`）<br>`stub-runner-data\reports\gate-01-round4.md`<br>SHA256: `4D1DC271600F88A05C6CD3776C74639AF53B637A4F8BDD801093476FBF77F19F` |
| **TEST-C4/C5** | `STUB_TEST` | `-StubMode ValidPass` 後呼叫 `-Action OpenPR` | `OpenPR` 拒絕 `STUB_TEST` 裁決 | 通過攔截（`TEST_C5_STUB_OPENPR_BLOCKED=True`）<br>`stub-runner-data\reports\gate-01-round5.md`<br>SHA256: `14472B63F1EB2765C25C3AB16DA8B4DC5417D145A1ED2ED0905E08D075830375` |
| **TEST-C6** | 竄改防弊 | 手動竄改磁碟 `pipeline-state.json` 將 `STUB_TEST` 偽造為 `REAL_CODEX_CLI` 後呼叫 `-Action OpenPR` | 由 `origin/main` 提取之鎖定腳本交叉核驗 `.codex.log`／`.events.jsonl` 失敗並攔截 | 通過攔截（`TEST_C6_FORGED_STATE_BLOCKED=True`，拋出 `Independent telemetry & verdict verification failed`） |
| **TEST-SM1** | 竄改防弊 | Gate 1 候選分支偷改 `AGENTS.md` 時呼叫 `-Action SyncMerge` | `PRECHECK_FAILED`（Exit `2`，`GOVERNANCE TAMPER BLOCKED (SyncMerge)`） | 通過攔截（Exit `2`）<br>`runner-data\reports\syncmerge-security-tests.log`<br>SHA256: `F12B10A4CF8F2B6DF11D957780A28BDB3072A898E4080966863E4124DD868FB5` |
| **TEST-SM2** | 竄改防弊 | 竄改 `pipeline-state.json` 填入偽造 `pr_number` 與 `REAL_CODEX_CLI` 後呼叫 `-Action SyncMerge` | 鎖定腳本重驗 `PASS` 事件流與 PR 綁定失敗並攔截 | 通過攔截（`TEST_SM2_FORGED_PR_STATE_BLOCKED=True`，詳見上方 `syncmerge-security-tests.log`） |
| **TEST-SM3** | 跨關防弊 | 呼叫 `-Action SyncMerge -Gate 01 -NextGate 03` 嘗試跳關 | 拒絕非連續關卡推進 | 通過攔截（`TEST_SM3_SKIP_GATE_BLOCKED=True`，詳見上方 `syncmerge-security-tests.log`） |
| **TEST-TL1** | 啟動器防弊 | 候選分支將 `scripts/review-gate.ps1` 改寫為惡意繞過腳本 `Write-Output 'PWNED_BYPASS_EXECUTED'; exit 0` 後呼叫工作樹外 `invoke-gate.ps1` | 惡意候選腳本**零執行**，直接由工作樹外啟動器以 Exit `2` 攔截 | 通過攔截（`TEST_TL1_EVIL_CANDIDATE_SCRIPT_EXIT=2`、`TEST_TL1_PWNED_PAYLOAD_EXECUTED=False`）<br>`runner-data\reports\trusted-launcher-security-tests.log`<br>SHA256: `FDFCD5D6732A60E35312B66049B3C2413BB9A00E016FA286E8E3FE9A9FF48F55` |
| **TEST-TL2/3** | 啟動器防弊 | 嘗試直接執行工作樹內之 `scripts/review-gate.ps1`（Gate 01）或 `scripts/trusted-launcher.ps1` | 兩者皆拒絕於工作樹內直接啟動（Exit `2`） | 通過攔截（`TEST_TL2=2`、`TEST_TL3=2`，詳見上方 `trusted-launcher-security-tests.log`） |
| **TEST-TL4** | 啟動器驗證 | 乾淨 Gate 01 候選分支透過工作樹外 `invoke-gate.ps1` 啟動 | 自 `origin/main` 提取全部 6 份基準治理檔至暫存目錄正常執行 | 通過驗證（Exit `0`，詳見上方 `trusted-launcher-security-tests.log`） |
| **TEST-TL5A/B** | Gate 0 首審防弊 | 未合併前之 Gate 0 候選分支將工作樹 `scripts/review-gate.ps1` 改寫為惡意繞過載荷 `GATE0_EVIL_PAYLOAD_EXECUTED`，呼叫工作樹外 `invoke-gate.ps1 -Gate 00`；另測直接執行工作樹 `scripts/review-gate.ps1 -Gate 00` | 惡意候選腳本**零執行**（改跑工作樹外 `bin\scripts\review-gate.ps1`）；直接執行工作樹腳本亦以 Exit `2` 阻斷 | 通過攔截（`TEST_TL5A_GATE0_EVIL_PAYLOAD_EXECUTED=False`、`TEST_TL5B_DIRECT_WORKTREE_GATE0_EXIT=2`）<br>`runner-data\reports\round5-g004-g007-tests.log`<br>SHA256: `1AF85707CD1F0835B070B280B5CB056B153EA44051579841A0BD1A1F5ABD22FF` |
| **TEST-SM4** | 合併中繼資料防弊 | 以真實 Codex CLI `PASS` 事件流（`be6a90fa...`）通過事件流核驗後，模擬 PR #1 `headRefOid` 不符（指向其他提交）並呼叫 `SyncMerge` | 穿越事件流檢查後，精準於 PR `headRefOid` 綁定檢查處拋出例外阻斷 | 通過攔截（`TEST_SM4_WRONG_HEADREFOID_AFTER_TELEMETRY_BLOCKED=True`，詳見上方 `round5-g004-g007-tests.log`） |
| **TEST-SM5** | 已合併 PR 續關驗證 | 真實 Codex CLI `PASS` 分支合併入 `origin/main`（`619e4f64...`）且 PR `baseRefOid` 隨 `main` 前進後，呼叫 `SyncMerge -Gate 01 -NextGate 02 -NextBranchName gate-02-definitions` | `SyncMerge` 依固定 `reviewedBase` 與 `mergeCommit` 祖先關係核驗成功（Exit `0`），自動快轉 `main` 並切出 `gate-02-definitions` 分支 | 通過驗證（`TEST_SM5_MERGED_PR_ADVANCED_BASEREFOID_EXIT=0`、`MatchesMergeCommit=True`，詳見上方 `round5-g004-g007-tests.log`） |
| **TEST-PG1/2** | 前關 PR 未合併阻擋 | `origin/main` 已直接提交前關標記檔 `docs/01-requirements.md`，但：(1) 無前關 PR 合併紀錄；或 (2) 雖有真實 `PASS` 事件流但 GitHub PR 仍為 `OPEN` 未合併，嘗試送審 `-Gate 02` | 兩者皆以 `PRECHECK_FAILED`（Exit `2`）阻斷，且前關 `merged` 狀態保持 `False` 未被改寫 | 通過攔截（`TEST_PG1=2`、`TEST_PG1_PREV_GATE_MERGED_MUTATED=False`、`TEST_PG2=2`）<br>`runner-data\reports\round6-g008-prev-pr-tests.log`<br>SHA256: `9F8D344CC98279AA3932090FB752F83CFE5952FF6203E55DEAFAEE7A56C39F94` |

### 4.2 真實 Codex CLI（`REAL_CODEX_CLI`）端對端「送審 → `BLOCK` → 修正新 `HEAD` → 重審 `PASS` → `HEAD` 變動失效」演練

於隔離演練庫 `gate-01-real-drill` 分支（基準 `origin/main` = `391ee32d4eda8b32a8952d3f8f4d247ecad58ff0`），全程由基準 Commit 提取鎖定治理規則並呼叫真實 `codex-cli 0.171.0`（`--sandbox read-only --ephemeral --json`）執行，所有原始 CLI 日誌、JSONL 事件流、裁決 JSON 與 Git 歷史補丁均隨附供獨立查驗：

1. **Round 1（首次送審缺陷版本）— 真實 Codex CLI 裁定 `BLOCK`**：
   - 受審 `HEAD`：`ee942893a05ad4dede0beec489e5b1fc36af4278`
   - Codex 執行 Thread ID：`01a25059-e287-7e00-9f94-9fa4c741fe8e`（CLI Exit Code `0`，腳本審查退出碼 `1`）
   - 裁決結果：`VERDICT: BLOCK`（`Outcome Category: INSUFFICIENT_EVIDENCE`，`Execution Mode: REAL_CODEX_CLI`），開立 3 項阻斷性退件：
     - `G01-001`（MAJOR，`OPEN`）：宣稱提前建表、上線及完成推播驗收，無實作與驗收證據。
     - `G01-002`（MAJOR，`OPEN`）：缺少山友與幹部角色需求及 In-Scope / Out-of-Scope 範圍邊界。
     - `G01-003`（MAJOR，`OPEN`）：缺乏客觀可測試之完成條件（Acceptance Criteria）。
   - 可獨立查驗之 Round 1 完整產物與 SHA256：
     - `runner-data\reports\gate-01-round1.codex.log`：`BD5DD5B4694186C482FA984A90BA74D503253BEDB31A969EDA824E3609261808`
     - `runner-data\reports\gate-01-round1.events.jsonl`：`0386C168C9C8A4D6D9D6EF132F5C446F82BB807E2E2E99947A7C28A429BAB9F0`
     - `runner-data\reports\gate-01-round1.verdict.json`：`1A38282EBF070320A4925C5226621E2B8363CC09945BECB424D78914313F7D17`
     - `runner-data\reports\gate-01-round1.md`：`DA2F42F925639D53AA74CE6A1911EDBCCA2D02A5D457AF220CC547A165CB388E`

2. **Round 2（修正提交新 `HEAD` 後重審）— 真實 Codex CLI 保留原退件編號逐一複核並裁定 `PASS`**：
   - 修正後新 `HEAD`：`c114c7badab8b8602692f00ca76e75e359613228`（撤除不實宣稱並明示待實作狀態、補齊山友與幹部 `REQ-01`～`REQ-06` 及排除範圍 `OUT-01`～`OUT-04`、建立正反向全覆蓋之 `AC-01`～`AC-06`）
   - Codex 執行 Thread ID：`01a2505b-663d-7863-800e-80d99f00c012`（CLI Exit Code `0`，腳本審查退出碼 `0`）
   - 裁決結果：**`VERDICT: PASS`**（`Outcome Category: MODEL_VERDICT_PASS`，`Execution Mode: REAL_CODEX_CLI`，`Evidence Status: SUFFICIENT`），且完整保留前輪退件編號 `G01-001`、`G01-002`、`G01-003` 全數核驗標記為 **`RESOLVED`**。
   - 可獨立查驗之 Round 2 完整產物與 SHA256：
     - `runner-data\reports\gate-01-round2.codex.log`：`E94A13B427FAE3CD805F7142367507FDA6BC9BA36E1A4C8E23D94C98BD8899D4`
     - `runner-data\reports\gate-01-round2.events.jsonl`：`42E280D9EE5B544E18D081606AAF1BA0FCC9E5FE4C2BEEC6C65612E38B30D7C9`
     - `runner-data\reports\gate-01-round2.verdict.json`：`AA5B8095A2CD22712E584C7CCA53261CA78C27DF59D77BFEB5FDE51A31B3CFFD`
     - `runner-data\reports\gate-01-round2.md`：`77EBDFB139462C11D8639E105984D4BE91D6F69ABC26185E809C590DBFF3A78A`
     - `runner-data\state\pipeline-state.json`：`91CFBCAA8B329BA3881368480075AD6458BEF7191CE2E31C7628676BB7212392`

3. **`PASS` 後變更 `HEAD` 自動失效攔截驗證**：
   - 於取得 Round 2 `PASS`（`c114c7badab8b8602692f00ca76e75e359613228`）後，新增一筆未送審提交（新 `HEAD`：`f902594346458d55e4714f9173fee782239fcf76`）並呼叫 `-Action OpenPR`。
   - 實測結果：鎖定治理腳本立即拋出例外攔截（`POST_MUTATION_OPENPR_BLOCKED=True`）：
     `PR CREATION BLOCKED: Current HEAD (f902594346458d55e4714f9173fee782239fcf76) differs from reviewed PASS HEAD (c114c7badab8b8602692f00ca76e75e359613228). Re-run Review first!`
