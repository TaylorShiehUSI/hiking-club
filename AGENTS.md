# AGENTS.md — 雙 AI 協作與 Stage-Gate 審查治理規範

本文件定義「登山社活動網頁與 LINE 報名對帳系統」（`TaylorShiehUSI/hiking-club`）從 **Gate 0** 至 **Gate 7** 的強制執行規範。所有參與代理（Antigravity 與 Codex CLI）均須嚴格遵守。

---

## 1. 角色權責與邊界

1. **Antigravity（執行者／苦工）**
   - 依序撰寫各關規格文件、於 Gate 6 實作程式與部署隔離測試環境、蒐集可查證證據、依 `BLOCK` 報告修正並提交新 `HEAD`、透過 `pwsh`（7.4+）呼叫**工作樹外可信啟動器** `%LOCALAPPDATA%\hiking-club-gate-runner\bin\invoke-gate.ps1`（基準原始碼納管於 `scripts/trusted-launcher.ps1`）送交 Codex CLI 審查、在取得當前 `HEAD` 之 `PASS` 後推送候選分支並開立 GitHub PR，以及追蹤遠端 `main` 合併狀態以啟動下一關。
   - **禁止事項**：**Gate 0–7 全程嚴禁直接執行候選工作樹內之 `scripts/review-gate.ps1` 或 `scripts/trusted-launcher.ps1`**；不得自行合併 PR 至 `main`；不得竄改 Codex 裁決輸出；不得拿舊 `HEAD` 的 `PASS` 套用於新 `HEAD`；不得在 Gate 1–5 提前撰寫應用程式碼、建立試算表或部署環境；不得將未經實測驗收之設計宣稱為已完成。

2. **Codex CLI（獨立唯讀審查者／監工）**
   - 由 `scripts/review-gate.ps1` 以非互動唯讀模式呼叫：
     `codex.exe -a never exec --sandbox read-only --ephemeral -C <repo> --output-schema <schema> --output-last-message <out> -`
   - 僅依據固定 `base_sha`、`head_sha`、已核准治理規則與隨附證據進行審查，輸出符合 `schemas/review-verdict.schema.json` 之結構化裁決（`PASS` 或 `BLOCK`）。
   - **禁止事項**：絕不直接修改工作樹檔案（避免球員兼裁判）；若證據不足、變更超出當前關卡允許路徑、存在未解決之阻斷性缺陷，或受審 SHA 與實際工作樹不符，一律裁定 `BLOCK`。

3. **PM（人類簽核與決策者）**
   - 僅審閱已取得當前 `HEAD` 真實 Codex `PASS` 之 GitHub PR 並決定是否合併至 `main`。
   - 處理必須本人操作之帳號登入／手機授權，以及裁決兩位 AI 無法自行收斂之業務需求取捨。

---

## 2. 關卡順序與嚴格前置條件（Gate 0 – Gate 7）

| 關卡 | 分支命名慣例 | 唯一允許產出範圍 | 進入前置條件 |
| :--- | :--- | :--- | :--- |
| **Gate 0** | `gate-00-*` | `AGENTS.md`、`README.md`、`scripts/**`、`schemas/**`、`docs/00-*`、`archive/unverified-prototype-359d46f/**`（封存基線 `359d46f` 原型） | 基線 `359d46f00f11dc27759aa9f720b64450b665c158` |
| **Gate 1** | `gate-01-*` | `docs/01-requirements.md`、`README.md`（僅進度表更新） | Gate 0 PR 已合併入遠端 `origin/main` |
| **Gate 2** | `gate-02-*` | `docs/02-definitions.md`、`README.md` | Gate 1 PR 已合併入遠端 `origin/main` |
| **Gate 3** | `gate-03-*` | `docs/03-architecture.md`、`README.md` | Gate 2 PR 已合併入遠端 `origin/main` |
| **Gate 4** | `gate-04-*` | `docs/04-modules.md`、`README.md` | Gate 3 PR 已合併入遠端 `origin/main` |
| **Gate 5** | `docs/05-interfaces.md`（分支 `gate-05-*`） | `docs/05-interfaces.md`、`README.md` | Gate 4 PR 已合併入遠端 `origin/main` |
| **Gate 6** | `gate-06-*` | 應用程式碼（前端、`gas/`、自動化測試、`docs/06-*`、`README.md`）；**嚴禁修改治理腳本與 Schema** | Gate 5 PR 已合併入遠端 `origin/main` |
| **Gate 7** | `gate-07-*` | `docs/07-verification.md`、`README.md`（若發現程式缺陷，須退回 Gate 6 開修正 PR 後再重驗） | Gate 6 PR 已合併入遠端 `origin/main` |

---

## 3. 防竄改、工作樹外報告與自動續跑機制

1. **治理版本鎖定與工作樹外可信啟動器（Governance Root of Trust）**
   - **Gate 0 首審（尚未合併進 `origin/main` 前）**：由部署於工作樹外 `%LOCALAPPDATA%\hiking-club-gate-runner\bin\` 之獨立啟動組件（`invoke-gate.ps1` 與工作樹外 `bin\scripts\review-gate.ps1`、`bin\schemas\review-verdict.schema.json` 等）執行審查；**絕不執行候選工作樹（`$RepoDir`）內任何 `.ps1` 腳本**，候選工作樹內之 `scripts/review-gate.ps1` 僅作為被 Codex 唯讀沙盒審查之純文字資料（若嘗試直接執行工作樹內 `scripts/review-gate.ps1` 一律以 Exit `2` 拒絕）。
   - **Gate 0 合併進 `main` 後（Gate 0 `SyncMerge` 與 Gate 1–7 全程）**：強制以工作樹外 `%LOCALAPPDATA%\hiking-club-gate-runner\bin\invoke-gate.ps1` 為唯一啟動入口。工作樹外啟動器在**尚未載入或執行候選工作樹任何腳本前**，先向 `origin/main`（`approvedBaseSha`）核驗自身 SHA256、檢查 `git diff origin/main..HEAD` 與工作樹狀態確認候選分支未修改全部 6 份治理檔案（`AGENTS.md`、`schemas/review-verdict.schema.json`、`scripts/gate-rules.json`、`scripts/review-prompt-template.md`、`scripts/review-gate.ps1`、`scripts/trusted-launcher.ps1`），再直接從 `origin/main` 提取上述 6 份檔案至獨立暫存目錄執行 `Review`、`OpenPR`、`ReviewAndOpenPR`、`SyncMerge` 或 `Status`，從根本杜絕候選分支透過改寫腳本繞過審查或私自推送開 PR。

2. **工作樹外儲存狀態與審查報告（避免污染受審 `HEAD`）**
   - 預設儲存根目錄為工作樹外之 `%LOCALAPPDATA%\hiking-club-gate-runner\`（演練或隔離測試可透過 `-RunnerDataDir` 指定獨立外部路徑）：
     - `state/pipeline-state.json`：持久化記錄當前關卡、輪次、`base_sha`、`head_sha`、治理規則 SHA、最新裁決、錯誤分類、報告路徑、退件追蹤清單、PR 編號／網址／遠端 `headRefOid` 及合併狀態，供跨工作階段無縫續跑。
     - `reports/gate-XX-roundN.md`、`gate-XX-roundN.verdict.json`、`gate-XX-roundN.events.jsonl`、`gate-XX-roundN.codex.log`：每輪審查報告與 CLI JSONL 執行事件軌跡先寫於工作樹外，取得 `PASS` 後直接附入 GitHub PR 內容，絕不反向提交回候選分支以免改變受審 `head_sha`。

3. **退件追蹤與 SHA 失效鐵律**
   - 退件編號格式為 `G<Gate>-<三位序號>`（例如 `G0-001`、`G1-002`）。重審時系統自動將前輪退件清單注入審查上下文，Codex 必須沿用原編號逐項標示 `RESOLVED`、`OPEN` 或 `REOPENED` 並附上處理查驗紀錄。
   - 只要候選分支 `HEAD` 或遠端 `origin/main` 基線發生任何變動，舊輪次之 `PASS` 立即失效，必須針對新 SHA 重新執行完整唯讀審查；開立 PR 後亦須再次核對 GitHub 遠端 PR `headRefOid` 與受審 `head_sha` 完全一致。

4. **錯誤分類與停止開 PR 條件**
   - 審查腳本嚴格區分五類結果：`MODEL_VERDICT_PASS`、`MODEL_VERDICT_BLOCK`、`INSUFFICIENT_EVIDENCE`、`PRECHECK_FAILED`、`CLI_EXECUTION_ERROR`。
   - 僅當由已核准路徑之真實 Codex CLI 於同一行程記憶體內完成審查並取得 `MODEL_VERDICT_PASS`（`-Action ReviewAndOpenPR`，或由 `-Action OpenPR` 先核驗磁碟產物 SHA256／JSONL 事件流後委派即時行程內 `ReviewAndOpenPR` 複驗通過）時，才允許推送並開立 PR，絕不單憑可改寫之外部狀態檔放行開 PR；凡遇 CLI 超時、非零退出碼、JSON Schema 驗證失敗、Codex 版本不符、證據不足或 `STUB_TEST` 模式，一律禁止開立正式 PR。

---

## 4. 資安、脫敏與既有原型處置規範

1. **嚴禁真實個資與密鑰入庫**：真實會員名冊、身分證字號、生日、電話、銀行真實帳號、LINE Channel Secret / Access Token / ID Token 等敏感資訊，一律不得寫入 Git 歷史、測試夾具或審查報告輸出。Gate 6–7 僅能使用合成測試資料或經完整遮罩脫敏之查驗證據。
2. **封存原型禁用於驗收**：`archive/unverified-prototype-359d46f/` 僅作歷史封存留底，Gate 1–7 不得引用其中未驗收實作宣稱已完成任何需求。
