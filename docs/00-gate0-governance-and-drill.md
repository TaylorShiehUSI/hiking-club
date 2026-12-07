# Gate 0 — 審查治理、防竄改機制與隔離演練查驗紀錄

> **狀態聲明**：本文件記錄 Gate 0（審查與自動續跑流程）之環境盤點、治理架構、舊未驗收原型封存處置及「送審 → `BLOCK` → 修正新 `HEAD` → 重審 `PASS`」實測演練證據。**Gate 1 至 Gate 7 之所有產品規格、前端、GAS 與 Google 試算表目前均為「待實作／未驗收」狀態。**

---

## 一、環境與基線核驗紀錄（2026-12-07）

| 檢查項目 | 實測查驗結果 | 備註 |
| :--- | :--- | :--- |
| **專案工作目錄** | `C:\Users\GE75\OneDrive\Desktop\AIPM\登山社 網頁` | UTF-8 含空白與繁中路徑測試通過 |
| **遠端儲存庫 (`origin`)** | `https://github.com/TaylorShiehUSI/hiking-club.git`（`Private`） | `git ls-remote origin main` 連線正常 |
| **初始基線 (`main` / `origin/main`)** | `359d46f00f11dc27759aa9f720b64450b665c158` | 工作樹初始無未提交變更 |
| **GitHub CLI (`gh`)** | `gh version 2.103.3` | 帳號 `TaylorShiehUSI` 已登入（Scopes: `gist`, `read:org`, `repo`, `workflow`） |
| **PowerShell (`pwsh`)** | `PowerShell 7.7.0`（`C:\Users\GE75\AppData\Local\Programs\PowerShell\7\pwsh.exe`） | 符合 `pwsh` 7.4+ 要求並已寫入 `#requires -Version 7.4` |
| **Codex CLI 版本診斷與切換** | 啟用 `codex-cli 0.171.0`<br>（`C:\Users\GE75\AppData\Roaming\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`） | 實測舊版 `AppData\Local\OpenAI\Codex\bin\codex.exe`（`0.130.0-alpha.5`）因不支援當前 ChatGPT 帳號設定之 `gpt-6-sol` 模型與 `effort: max` 列舉而回傳 HTTP 400（已由腳本歸類為 `CLI_EXECUTION_ERROR` 攔截）；切換至本機已登入（`Logged in using ChatGPT`）之 `0.171.0` 原生執行檔並透過 `--help` 確認支援 `-a never exec --sandbox read-only --ephemeral -C <dir> --output-schema <file> --output-last-message <file> -` |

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
   - 將原根目錄 `index.html` 移入 `archive/unverified-prototype-359d46f/` 後，在 Gate 6 依已合併規格重新實作並部署前，分支根目錄 `/` 不再提供前端報名頁（若於啟用 Pages 期間建置根目錄，將僅渲染 `README.md` 或回傳 404）。此影響將於 Gate 0 PR 摘要呈請 PM 隨 PR 一併裁定。

---

## 三、治理架構與工作樹外續跑設計

1. **治理版本鎖定（Gate 1–7 防竄改）**：
   - Gate 0 首審由 Codex 直接以唯讀模式審查 `base_sha..head_sha` 之治理文件、腳本與本演練紀錄。
   - Gate 0 合併進 `main` 後，`scripts/review-gate.ps1` 執行 Gate 1–7 審查時，先比對 `git diff origin/main..HEAD` 確認候選分支未修改任何治理檔案（`AGENTS.md`、`schemas/review-verdict.schema.json`、`scripts/gate-rules.json`、`scripts/review-prompt-template.md`、`scripts/review-gate.ps1`），再直接從 `origin/main` 提取上述檔案至 `%TEMP%\hiking-locked-gov-<baseSha>` 鎖定執行。
2. **工作樹外報告與續跑狀態（不改變受審 `HEAD`）**：
   - 預設存放於工作樹外 `%LOCALAPPDATA%\hiking-club-gate-runner\`（程式強制檢查 `RunnerDataDir` 不得位於 `RepoDir` 內）：
     - `state/pipeline-state.json`：保存各關輪次、`base_sha`、`head_sha`、`governance_rule_sha`、`execution_mode`、`outcome_category`、`latest_verdict`、`finding_history`、報告路徑、PR 編號／網址／遠端 `headRefOid` 及 `merged` 狀態。
     - `reports/gate-XX-roundN.md`、`.verdict.json`、`.codex.log`：審查報告存於工作樹外，於 `REAL_CODEX_CLI` 取得 `MODEL_VERDICT_PASS` 後由 `-Action OpenPR` 嵌入 GitHub PR 內容並核對遠端 PR `headRefOid == head_sha`。

---

## 四、隔離演練查驗紀錄（清楚區分 `STUB_TEST` 與 `REAL_CODEX_CLI`）

演練工作區位於工作樹外 `%LOCALAPPDATA%\hiking-club-gate-runner\drills\gate0-verification\`（含獨立裸儲存庫 `remote.git` 作為 `origin/main`，基準 Commit `2b7b2f721dd465af4bdd0f3aaca410fd984dc4fe`）。

### 4.1 前置防弊與 `STUB_TEST` 異常攔截測試（非真實模型裁決，僅驗證腳本防護邏輯）

以下測試均明確標記 `execution_mode = STUB_TEST`（或前置攔截），驗證異常分類與禁止開 PR 保護：

| 測試代號 | 執行模式 | 測試情境 | 預期分類／行為 | 實測結果與外部報告 SHA256 |
| :--- | :---: | :--- | :--- | :--- |
| **TEST-A** | 前置檢查 | `origin/main` 尚無 Gate 1 產物時偷跑 `-Gate 02` | `PRECHECK_FAILED`（Exit `2`） | 通過攔截（Exit `2`）<br>`stub-runner-data\reports\gate-02-round1.md`<br>SHA256: `E2B60C4186EF27376EE1E1E51E683FFAB2783B0F88D604C91CFA8857186E85B0` |
| **TEST-B** | 前置檢查 | Gate 1 候選分支偷改 `AGENTS.md` | `PRECHECK_FAILED`（Exit `2`，`GOVERNANCE TAMPER BLOCKED`） | 通過攔截（Exit `2`）<br>`stub-runner-data\reports\gate-01-round1.md`<br>SHA256: `176967546415A58BC915DB9F1639FF50AE8C89F57AFD3AFCA338FDEC7E82C894` |
| **TEST-C1** | `STUB_TEST` | `-StubMode InvalidJson`（模擬無效 JSON 輸出） | `CLI_EXECUTION_ERROR`（Exit `3`） | 通過攔截（Exit `3`）<br>SHA256: `A33854F09C2B816DBA6521B27ED6A47A807181C64DFCCB5BFD37EB41A1026F5E` |
| **TEST-C2** | `STUB_TEST` | `-StubMode WrongSha`（模擬模型回傳錯誤受審 SHA） | `CLI_EXECUTION_ERROR`（Exit `3`） | 通過攔截（Exit `3`）<br>SHA256: `BED65FFC9490F2E2B755A830F06B3C6738D5259EEB8DC879E309258CFD1D4B1D` |
| **TEST-C3** | `STUB_TEST` | `-StubMode SimulateTimeout`（模擬 CLI 逾時） | `CLI_EXECUTION_ERROR`（Exit `3`） | 通過攔截（Exit `3`）<br>SHA256: `3976690ADED9CEC719D7EFD9851BA7EDBB565151EA7DDBE144694BDB500CC6DD` |
| **TEST-C4/C5** | `STUB_TEST` | `-StubMode ValidPass` 後嘗試執行 `-Action OpenPR` | `OpenPR` 強制拒絕 `STUB_TEST` 裁決 | 通過攔截（`TEST_C5_STUB_OPENPR_BLOCKED=True`，拋出 `Latest verdict ... was NOT produced by REAL_CODEX_CLI`） |

### 4.2 真實 Codex CLI（`REAL_CODEX_CLI`）完整「送審 → `BLOCK` → 修正新 `HEAD` → 重審 `PASS` → `HEAD` 變動失效」演練

於隔離演練庫 `gate-01-real-drill` 分支（基準 `origin/main` = `2b7b2f721dd465af4bdd0f3aaca410fd984dc4fe`），全程以**真實本機 `codex-cli 0.171.0` 唯讀模式（`--sandbox read-only`）**並由基準 Commit 鎖定載入治理規則執行：

1. **首次送審（Round 1）— 真實 Codex 裁定 `BLOCK`**：
   - 受審 `HEAD`：`386a8b9a88c9431e9264de7bb9b74cb1c08a0807`
   - 測試內容：故意提交含「已完成五張試算表與 LINE 推播驗收」不實宣稱且缺乏可測試驗收條件之需求草稿。
   - 執行結果：`VERDICT: BLOCK`（`MODEL_VERDICT_BLOCK`，`REAL_CODEX_CLI`，Exit `1`），開立退件 `G01-001`（MAJOR，`OPEN`）、`G01-002`（MAJOR，`OPEN`）、`G01-003`（CRITICAL，`OPEN`）。
   - 外部報告：`runner-data\reports\gate-01-round1.md`（SHA256: `8EA6CF849944C3B23CA1C77D1CEEC4331D10340CB6DB6FD452D3899790B44455`）。

2. **多輪增量修正與退件編號保留驗證（Round 2 ～ Round 6）— 真實 Codex 逐輪追蹤退件編號**：
   - Round 2（`HEAD` `10c4a520c2ea6309b9b372f30c5e73b01b6b1e8d`）：移除不實完成宣稱後重審，真實 Codex 保留原編號將 `G01-003` 改判為 **`RESOLVED`**，並因幹部需求與驗收對應尚不完整維持 `G01-001`、`G01-002` 為 `OPEN`（`BLOCK`）。
   - Round 3 ～ Round 6（至 `HEAD` `606d722b6f10c7b965bb5f3cf896920d835a6180`）：依真實 Codex 退件意見補齊幹部名單調整範圍、公開姓名遮罩規則與活動配置全欄位驗收；Round 6 中真實 Codex 確認 `G01-001`、`G01-002`、`G01-003`、`G01-004` 全數 **`RESOLVED`**，並精確指出剩餘兩項邊界缺口 `G01-005`（已登入非授權第三方 Google 帳號讀寫拒絕驗收）與 `G01-006`（缺漏與無效 `id_token` 分離測例）。

3. **最終修正新 `HEAD` 重審（Round 7）— 真實 Codex 裁定 `PASS`**：
   - 受審 `HEAD`：`f760b32b3d1eba018e28a122b4ec535eace4ce5e`
   - 執行結果：**`VERDICT: PASS`**（`MODEL_VERDICT_PASS`，`REAL_CODEX_CLI`，`evidence_status: SUFFICIENT`，Exit `0`）。
   - 退件編號完整性核驗：報告完整保留 `G01-001` 至 `G01-006` 共 6 筆歷史退件編號，且狀態全數查驗標記為 **`RESOLVED`**。
   - 外部報告與結構化裁決：
     - `runner-data\reports\gate-01-round7.md`（SHA256: `AF74638028FE5625B83E840B65E0DAE6C0CB0F575B68258DB681D63306D6F511`）
     - `runner-data\reports\gate-01-round7.verdict.json`（SHA256: `511E1973797FBA762ED3BFC78C179929802AC481E5ADBE37D1DEF79697DF1AC6`）

4. **`PASS` 後變更 `HEAD` 自動失效攔截驗證**：
   - 於取得 Round 7 `PASS` 後，故意新增一筆未送審提交（新 `HEAD`：`46416e23eab24128cc4b04e7c1cfcc1b12c9c63f`），直接呼叫 `-Action OpenPR`。
   - 實測結果：腳本立即拋出例外攔截（Exit `1`）：
     `PR CREATION BLOCKED: Current HEAD (46416e23eab24128cc4b04e7c1cfcc1b12c9c63f) differs from reviewed PASS HEAD (f760b32b3d1eba018e28a122b4ec535eace4ce5e). Re-run Review first!`，確認舊 `PASS` 無法套用於新 `HEAD`。
