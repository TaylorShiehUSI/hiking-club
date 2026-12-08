# Gate 6 — 系統實作、自動化契約／故障注入測試與隔離雲端測試環境開發實測紀錄

> **目前專案狀態聲明**：本文件記錄依已合併入 `main`（Gate 5 基線 `16b515d6a6077e7cf3c466a673f0acd7791e5992` 及前次 Gate 6 PR #8 合併點 `76ed35093cbf7a7bdda09fc1deb05e109a05a989`）之規格所完成之前後端與試算表建表程式實作、於 Gate 7 雙 Google 帳號實測發現並依 `AGENTS.md` 第 2 節退回 Gate 6 修復之硬保護範圍「事後新增共用編輯者權限剝除、8 組唯一規則名稱／分頁／座標／零豁免洞一對一 Fail-Closed 檢核（`G06-007`）與擁有者私密脫敏巡檢軌跡輸出（`G06-008`）」及 `Registrations` 列舉欄位 Fail-Closed 檢核強化、自動化測試結果，以及真實隔離雲端測試環境（GAS Web App 部署 `@12`）開發實測紀錄。**截至本文件提交時，Gate 6 修正分支處於「程式碼修復與雲端 `@12` 驗證完成、送審中」狀態；Gate 7（合併後正式版本之最終端對端驗收）仍屬「待重驗／未結案」狀態**。全儲存庫、測試夾具、隨附工作樹外證據與本報告均 **100% 使用合成測試資料或經完整脫敏遮罩，不含任何真實個資、密鑰、`line_sub`、`bind_sig` 或 Access Token**，亦未修改任何鎖定之治理檔案。

---

## 一、Gate 1–5 規格對照、實作交付物與版本雜湊綁定

### 1.1 實作檔案與模組一對一追溯及 SHA-256 清單

本修正分支程式碼定版提交為 `CODE_COMMIT_SHA = 414e146314bae4715d92a1e20807df8c1f1efd7e`（後續提交僅更新本說明文件 `docs/06-implementation-and-dev-test.md`，執行 `git diff 414e146314bae4715d92a1e20807df8c1f1efd7e..HEAD -- index.html assets/ gas/ tests/ package.json .gitignore` 為完全空差異，確保工作樹受審 `HEAD` 內所有程式碼與測試檔之 SHA-256 與雲端線上運行版本 `@12` `100%` 逐位元一致）：

| 交付檔案路徑 | 對應 Gate 4–5 模組 | 工作樹 `HEAD` 檔案 LF SHA-256 | 雲端部署對應核驗結果 |
| :--- | :--- | :--- | :--- |
| `gas/Code.gs` | `GAS-01` ～ `GAS-10` 權威後端與雙安裝型觸發器 | `008654ea5c708ba4d52528064c76ee55dac8a9de7b57f3e5152905ff191baded` | 與 GAS API `GET /v1/projects/.../content?versionNumber=12` 及 `GET /v1/projects/.../content`（`HEAD`／`上端`）之 `Code.gs` LF SHA-256 **完全一致**；線上 `backend_version` 回傳 `gas-008654ea5c70-v12`。 |
| `gas/appsscript.json` | GAS V8 執行環境、Advanced `Sheets` v4 與最小權限宣告 | `37855f043534cab13c3e5ef5d33e1309c3683b60c6b54b266248af7581651347` | 與 GAS API `versionNumber=12` 及 `HEAD` 之 `appsscript.json` LF SHA-256 **完全一致**。 |
| `index.html` | `FE-01` ～ `FE-05` 單頁視圖結構（無自助取消鈕） | `31346be5eb3288bf75e72559b7a901f2c20289c5af5e2646a133383e6b445415` | 與線上 GitHub Pages `GET /hiking-club/index.html` LF SHA-256 **完全一致**。 |
| `assets/app.js` | `FE-01` ～ `FE-05` LIFF 啟動、API 通訊、純文字防 XSS 與表單清敏控制器 | `5b479ee79e9ba374181dc3a9a15f5aec4a5452721838fca4bf2ca03fade343f4` | 與線上 GitHub Pages `GET /hiking-club/assets/app.js` LF SHA-256 **完全一致**。 |
| `assets/styles.css` | 手機優先響應式樣式表 | `ea673e302165af4ca3321aca0e8ad14fb71dbe4274dcb8a3711ab9ae3c640100` | 與線上 GitHub Pages `GET /hiking-club/assets/styles.css` LF SHA-256 **完全一致**。 |
| `assets/config.js` | `FE-01` 公開端點與前端複合內容雜湊常數 | `b061cd57d051f4bbd3185f622a5c4f0a468863474a431c4a8d7c1b8c1a0363a1` | 與線上 GitHub Pages `GET /hiking-club/assets/config.js` **完全一致**；`FRONTEND_BUILD_SHA = "fe-sha256-7ee3d744375723b4"` 取自 LF 正規化 `SHA256(index.html \|\| assets/app.js \|\| assets/styles.css)` 前 16 碼。 |
| `package.json`、`tests/gas-mock-harness.mjs`、`tests/*.test.mjs` | 零外部相依之單元、Schema 無漂移與跨儲存區故障注入測試套件 | 詳見隨附 `cloud-dev-test-results.json` 之 `worktree_file_hashes` | 於離線唯讀沙盒直接執行 `npm test` `10 / 10` 全數通過。 |

### 1.2 核心模組規格符合性與 Round 1 退件（`G06-001` ～ `G06-004`）逐項修復查驗表

| 退件編號 | Round 1 退件問題摘要 | 修復內容與雙重查驗紀錄（本機測試 ＋ 真實雲端 `@7` 實測） |
| :--- | :--- | :--- |
| **`G06-001`** | `gas/Code.gs` 以普通物件 `{}` 建立 `stripSet`／`allowSet` 等查找表，導致 `{"action":"public_query","constructor":"unexpected"}` 因繼承 `Object.prototype.constructor` 被靜默剝除而非回傳 `INVALID_INPUT`。 | **已修復（`RESOLVED`）**：將 `gas/Code.gs` 內全部 11 處查找字典（含 `stripSet`、`allowSet`、`FORBIDDEN_KEY_SET`、`existingLogKeys`、`boundSubs` 等）與剝除後之 `req` 物件全面改為無原型物件 `Object.create(null)`，並以 `Object.defineProperty` 賦值避免 `__proto__` setter 觸發。<br>• **本機測試**：於 `tests/backend-ac-and-contracts.test.mjs` 新增 `constructor`、`toString`、`__proto__` 原型鏈鍵名測試斷言通過。<br>• **雲端 `@7` 實測**：線上呼叫 `POST /exec` 送出 `{"action":"public_query","constructor":"unexpected"}`（`CLOUD-07`）與 `{"action":"public_query","toString":"unexpected"}`（`CLOUD-08`），均回傳 `status: "error"`, `error.code: "INVALID_INPUT"`，而合法剝除 4 鍵 `{"userId","line_sub","role","price"}`（`CLOUD-06`）正常剝除並回傳 `success`。 |
| **`G06-002`** | `initializeSpreadsheetAndTriggers()` 捕捉並吞掉 `setSharing(PRIVATE, NONE)` 例外且未做後置驗證，仍回傳 `initialized: true`。 | **已修復（`RESOLVED`）**：改為嚴格 Fail-Closed：若 `DriveApp` 服務缺漏、`setSharing(PRIVATE, NONE)` 拋錯、或後置核驗 `getSharingAccess() !== PRIVATE \|\| getSharingPermission() !== NONE` 不成立，立即拋出 `AppError("STORAGE_OR_INTERNAL_ERROR", ...)` 中止初始化。<br>• **本機測試**：於 `tests/backend-ac-and-contracts.test.mjs` 注入分享設定失敗與後置權限不符兩組故障測試通過。<br>• **雲端核驗**：Google Drive API v3 `files.get` 實測回傳 `shared: false`、僅單一 `owner` 權限項目，且無憑證匿名存取 `/edit` 與 `/export?format=csv` 均回傳 **HTTP `401`**。 |
| **`G06-003`** | `initializeSpreadsheetAndTriggers()` 吞掉 `ScriptApp` 觸發器建立例外，失敗時僅回 `installed_triggers: 0` 仍宣稱 `initialized: true`。 | **已修復（`RESOLVED`）**：改為嚴格 Fail-Closed：刪除舊觸發器並安裝 `onSpreadsheetEditInstalled` 與 `onCompensationTick` 後，強制重新呼叫 `getProjectTriggers()` 後置核驗 `length === 2` 且兩支處理函式皆存在，否則拋出 `STORAGE_OR_INTERNAL_ERROR` 中止初始化。<br>• **本機測試**：於 `tests/backend-ac-and-contracts.test.mjs` 注入觸發器安裝失敗故障測試通過。<br>• **雲端核驗**：隨附 Apps Script 觸發條件介面實機截圖 `triggers-verified.png`（SHA-256 `c9d1dd70...`）確認僅此 2 支觸發器運行，且線上試算表實測已實際觸發 `onCompensationTick`（`04:14:54Z`）與 `onSpreadsheetEditInstalled`（`04:17:03Z` 完成收款對帳與 LINE 推播）。 |
| **`G06-004`** | 隨附雲端證據僅有摘要、`backend_version` 與 `FRONTEND_BUILD_SHA` 為通用字串、缺 GAS 部署版本與原始碼對應、LIFF 設定查驗、四分頁與雙觸發器前後狀態，且無已驗章綁定／報名／末五碼真實寫入紀錄。 | **已修復（`RESOLVED`）**：<br>1. `FRONTEND_BUILD_SHA` 定版為 `fe-sha256-7ee3d744375723b4`，雲端 `APP_BUILD_VERSION` 更新為 `gas-5cbe2b11c40e-v7`，全部 16 項線上端點回應均帶出 `backend_version: "gas-5cbe2b11c40e-v7"`。<br>2. 隨附 `cloud-dev-test-results.json` 完整收錄 Google Apps Script API `/deployments`（`versionNumber: 7`）與 `/content?versionNumber=7` 原始碼 SHA-256 對照、GitHub Pages 4 個靜態檔線上 SHA-256 對照、以及 `https://liff.line.me/2013051274-JUk5VG8s` 線上 `liffEndpointUrl` 對照。<br>3. 透過擁有者 Drive `.xlsx` 匯出完整記錄寫入前（`before_4_tabs_state`）與寫入後脫敏（`after_4_tabs_state_redacted`）四張分頁全部非空列狀態，並由手機 LINE 開啟真實 LIFF 完成 **社員綁定（`M001`／`K9P4X2`）→ 報名（`#1`／會員價 `500`／`葷`）→ 前導零末五碼（`"01234"`）→ 試算表 `確認收款已繳` 觸發器 CAS 執行與真實 LINE 官方帳號收款推播（HTTP `200`）→ `public_query` 公開讀回（`confirmed_count: 1`、`林Ｏ豪`、`已繳`）** 全鏈路雲端實證。 |

### 1.3 靜態前端公開 HTTPS 託管平台之 PM 裁決紀錄（`AGENTS.md` 第 1.3 節）

- 於 Gate 3 規劃時因儲存庫 `TaylorShiehUSI/hiking-club` 當時為 `Private`，故在維持前端為「純標準靜態單頁資源（零平台專屬 Serverless Function / Middleware）」前提下選用 Vercel Static。
- 進入 Gate 6 部署階段時（`2026-12-08`），經全儲存庫 Git 歷史掃描確認零密鑰、零真實個資後，**PM 依 `AGENTS.md` 第 1.3 節決策權限裁決**：將 `TaylorShiehUSI/hiking-club` 轉為 `Public`，直接啟用 **GitHub Pages（`https://taylorshiehusi.github.io/hiking-club/`）** 託管同一份零密鑰純靜態前端（目前已指向 `main` 正式分支）。

### 1.4 Gate 7 實測回饋退回 Gate 6 修復紀錄（`AGENTS.md` 第 2 節：硬保護「僅限擁有者」鎖定與權威列舉 Fail-Closed）

於執行 Gate 7 雙 Google 帳號（擁有者主帳號 ＋ 第 2 個會務幹部 Gmail `writer` 帳號）實測 `AC-06a(3)` 時，發現真實 Google Sheets 平台底層行為差異並立即依 `AGENTS.md` 第 2 節退回 Gate 6 開立修正 PR：
1. **問題根因**：當試算表於 `shared: false`（尚未加入任何協作者）狀態下單純以 Sheets API v4 `addProtectedRange` 建立保護範圍並傳入 `editors: { users: [ownerEmail] }` 時，Google 試算表內部將該範圍視為「允許全體檔案編輯者」，導致**事後**透過「共用」新加入的會務幹部編輯者（`writer`）自動繼承該保護範圍之編輯權。
2. **雙層修復（`enforceOwnerOnlyHardProtectionsOrThrow` ＋ 觸發器巡檢自癒）**：
   - 於 `GAS-10` 初始化及每次觸發器巡檢（`runFullPatrolInsideLock` 偵測 `needsHardProtectionHeal` 或定時補償）時，同時於原生 `SpreadsheetApp`（依分頁 `getSheetByName(tab).getProtections(RANGE / SHEET)`）與 Sheets API v4（`getSpreadsheetMeta`）雙層逐一核對 Gate 5 規定之 **8 組唯一規範保護規格（`getCanonicalHardProtectionSpecs`：精確比對唯一 `description`、所屬 `tabTitle`/`sheetId`、`RANGE` vs `SHEET` 類型、起始／結束列欄座標、整頁保護 `unprotectedRanges.length === 0` 零豁免洞、`isWarningOnly() === false`、`canDomainEdit() === false` 及 `editors` 僅含 `ownerEmail`，且每組唯一規格計數嚴格 `=== 1`、總數嚴格 `=== 8`）**，杜絕以重複規則掩蓋缺失範圍（**徹底解決 `G06-007`**）。
   - 同步於 `loadRegistrationsTable` 補強 `role`、`meal`、`pay_status`、`notify_state` 四項權威列舉白名單檢核：縱使擁有者本人誤改儲存格為非法字串（如 `"fefefe"`），API 亦立即 Fail-Closed 回傳 `STORAGE_OR_INTERNAL_ERROR`（由本機 `tests/backend-ac-and-contracts.test.mjs` Suite 1 決定性故障注入測試驗證通過），絕不外洩違反 JSON Schema 之非法列舉值。
3. **雙重驗證通過（回應 `G06-005`、`G06-006`、`G06-007`）**：
   - 本機 `tests/gas-mock-harness.mjs` 與 `tests/backend-ac-and-contracts.test.mjs` 已模擬事後新增協作者之權限繼承行為、擁有者誤寫非法列舉字串 `"fefefe"` 之 Fail-Closed 攔截，以及 **`G06-007` 六組故障注入（缺 `getSheetByName`、缺 `removeEditors`、少於 8 組、移除 `Registrations_Authority_P_U` 並複製 `Activities_Header` 湊足 8 組、竄改 `Registrations_Authority_P_U` 結束欄座標、於 `Notifications_WholeSheet` 插入 `unprotectedRanges` 豁免洞）均嚴格拋錯中止**，`npm test` `10 / 10` 全數通過；
   - 雲端部署 **`@12`（`gas-008654ea5c70-v12`，部署更新時間 `2026-12-08T09:00:18Z`）** 同試算表修復前後對照、同版本 `onCompensationTick` 鎖內結構化巡檢執行軌跡 JSON 雲端讀回（`v12-live-patrol-trace.json`）與受邀 `writer` 八組規則阻擋實證（**100% 完整回應 `G06-008`**）：
     1. **同試算表修復前缺陷狀態基線（`pre-fix-writer-editable-p6-defect.png`，`2026-12-08T06:12Z`）**：於套用原生 `SpreadsheetApp` `removeEditors` 鎖定修復前，同一張隔離測試試算表 `1riwalb46RhtFiNJgTw5SZCLw9VxIhfd0xT2M2GVLuls` 雖已建立 8 組 `addProtectedRange` 規則，但事後受邀之會務幹部 `writer`（`t***01@gmail.com`）仍具備保護範圍編輯權，實測可將受保護欄位 `Registrations!P6` 改寫為 `"fefefe"`。
     2. **`@12`（`gas-008654ea5c70-v12`）同版本 `onCompensationTick` 鎖內結構化巡檢執行軌跡與 8 組原生／Sheets API v4 前後讀回（`v12-live-patrol-trace.json`，`2026-12-08T09:41:53.116Z ～ 09:42:40.435Z`）**：
        - 為徹底消除僅憑「執行項目：`已完成`」無法區分提前返回或完整執行之疑慮，`gas/Code.gs`（`@12`）於鎖內 `runFullPatrolInsideLock` 與 `enforceOwnerOnlyHardProtectionsOrThrow` 完成巡檢後，將經信箱脫敏遮罩（`maskEmailForDiagnosticTrace`，零原始信箱／零個資）之完整巡檢軌跡寫入預建之擁有者私密 Drive 診斷檔 `hiking-club-patrol-trace-1riwalb46RhtFiNJgTw5SZCLw9VxIhfd0xT2M2GVLuls.json`（Drive File ID `1h_hDXoJKCdvi8PKUhhSDc59iKFWJ1fCA`，Drive API 核驗 `shared: false`、僅單一 `owner` 權限、`modifiedTime: "2026-12-08T09:42:42.287Z"`、`sha256Checksum: "1ee83b1531b9baf17035e80e859b5b0e7ae328f51398c712982efcfd638ec738"`）。
        - 隨附雲端直讀之 **`v12-live-patrol-trace.json`** 逐欄證實當次 `@12` `onCompensationTick` 執行：
          - **未提前返回且版本完全吻合**：`appBuildVersion: "gas-008654ea5c70-v12"`、`acquiredGlobalLock: true`、`scriptPropertiesLoaded: true`、`spreadsheetId: "1riwalb46RhtFiNJgTw5SZCLw9VxIhfd0xT2M2GVLuls"`、`triggerEntrypoint: "onCompensationTick"`、`isCompensationTick: true`、`enteredHardProtectionPatrol: true`，並依序完成全部 6 項巡檢步驟 `["step0_recovery_and_self_heal", "enforce_8_canonical_hard_protections", "audit_activities_table", "audit_members_table_and_commands", "consume_registrations_commands", "ensure_blank_buffer_rows"]`。
          - **同次巡檢前／後全部 8 組原生 `SpreadsheetApp` 與 `Sheets.Spreadsheets.get`（API v4）完整屬性讀回**：`beforeNativeProtections`（8 組）、`beforeSheetsApiProtectedRanges`（8 組）、`afterNativeProtections`（8 組）與 `afterSheetsApiProtectedRanges`（8 組）逐筆記錄真實 `protectedRangeId` 與 `sheetId`（與瀏覽器截圖網址 `gid=1020294600`、`gid=2135318706` 完全吻合）：
            1. `protectedRangeId: 306571192` — `HIKING_CLUB_HARD_PROTECT:Activities_Header`（`sheetId: 1020294600`, `Activities`, rows `0..1`, cols `0..22`, `unprotectedRangesCount: 0`, `warningOnly: false`, `domainUsersCanEdit: false`, `canDomainEdit: false`, `editorsMasked: ["t***eh@gmail.com"]`, `nonOwnerEditorCount: 0`）
            2. `protectedRangeId: 73783243` — `HIKING_CLUB_HARD_PROTECT:Activities_Authority_K_V`（`sheetId: 1020294600`, `Activities`, rows `1..501`, cols `10..22`, `unprotectedRangesCount: 0`, `warningOnly: false`, `domainUsersCanEdit: false`, `canDomainEdit: false`, `editorsMasked: ["t***eh@gmail.com"]`, `nonOwnerEditorCount: 0`）
            3. `protectedRangeId: 1030814726` — `HIKING_CLUB_HARD_PROTECT:Members_Authority_I_U`（`sheetId: 1663015368`, `Members`, rows `1..501`, cols `8..21`, `unprotectedRangesCount: 0`, `warningOnly: false`, `domainUsersCanEdit: false`, `canDomainEdit: false`, `editorsMasked: ["t***eh@gmail.com"]`, `nonOwnerEditorCount: 0`）
            4. `protectedRangeId: 221294022` — `HIKING_CLUB_HARD_PROTECT:Members_Header`（`sheetId: 1663015368`, `Members`, rows `0..1`, cols `0..21`, `unprotectedRangesCount: 0`, `warningOnly: false`, `domainUsersCanEdit: false`, `canDomainEdit: false`, `editorsMasked: ["t***eh@gmail.com"]`, `nonOwnerEditorCount: 0`）
            5. `protectedRangeId: 1786542753` — `HIKING_CLUB_HARD_PROTECT:Registrations_Authority_P_U`（`sheetId: 2135318706`, `Registrations`, rows `1..501`, cols `15..21`, `unprotectedRangesCount: 0`, `warningOnly: false`, `domainUsersCanEdit: false`, `canDomainEdit: false`, `editorsMasked: ["t***eh@gmail.com"]`, `nonOwnerEditorCount: 0`）
            6. `protectedRangeId: 1937485372` — `HIKING_CLUB_HARD_PROTECT:Registrations_Authority_A_N`（`sheetId: 2135318706`, `Registrations`, rows `1..501`, cols `0..14`, `unprotectedRangesCount: 0`, `warningOnly: false`, `domainUsersCanEdit: false`, `canDomainEdit: false`, `editorsMasked: ["t***eh@gmail.com"]`, `nonOwnerEditorCount: 0`）
            7. `protectedRangeId: 35696373` — `HIKING_CLUB_HARD_PROTECT:Registrations_Header`（`sheetId: 2135318706`, `Registrations`, rows `0..1`, cols `0..21`, `unprotectedRangesCount: 0`, `warningOnly: false`, `domainUsersCanEdit: false`, `canDomainEdit: false`, `editorsMasked: ["t***eh@gmail.com"]`, `nonOwnerEditorCount: 0`）
            8. `protectedRangeId: 1481683858` — `HIKING_CLUB_HARD_PROTECT:Notifications_WholeSheet`（`sheetId: 1349969971`, `Notifications`, `wholeSheet: true`, `unprotectedRangesCount: 0`, `warningOnly: false`, `domainUsersCanEdit: false`, `canDomainEdit: false`, `editorsMasked: ["t***eh@gmail.com"]`, `nonOwnerEditorCount: 0`）
     3. **受邀 `writer`（`t***01@gmail.com`）介面八組「僅供檢視」與 `Registrations!P6` 寫入阻擋視覺交叉印證**：Drive API `files.get` 核實試算表同時存在受邀幹部 `t***01@gmail.com`（`writer`, ID `12071303807910641806`）；隨附 `v11-writer-account-card.png`、`v11-all8-protections-part1.png`、`v11-all8-protections-part2.png` 與 `v11-registrations-p6-blocked-and-sidebar.png` 呈現受邀 `writer` 視角下全部 8 組規則均為 `🔒 僅供檢視` 且點選 `Registrations!P6`（`已繳`）編輯即遭阻擋。

---

## 二、本機自動化單元、JSON Schema 契約無漂移與故障注入測試結果

執行指令：`npm test`（`node --test tests/*.test.mjs`，零外部 npm 相依套件，`10 / 10` 全數通過）：

1. **`GAS-10, AC-06a & G05-002/006 + G06-002/003`**：四分頁標題／格式／硬保護範圍初始化、雙觸發器去重、**分享收緊失敗或觸發器安裝失敗嚴格 Fail-Closed 中止初始化**、幹部手改硬保護欄遭阻擋、`GET ?mode=health` 與網址帶憑證阻斷。
2. **`AC-01a, AC-01b, AC-04a, AC-04b & G05-003`**：空表回 `NO_ACTIVE_ACTIVITY`、浮點名額 `1.6` 拒絕、10 項活動欄位與 4 項統計、1～4 字姓名遮罩與罕用字代理對不切裂、全文零個資／零他人末五碼外洩、`Closed` 回退顯示最後一筆並阻斷寫入。
3. **`AC-02a, G05-001/008 & G06-001`**：4 類需驗章動作 × 2 類憑證異常共 8 組請求、`public_query` 帶非 `null` `id_token` 回 `INVALID_ID_TOKEN`、**`Object.prototype` 鍵名（`constructor`、`toString`、`__proto__`）嚴格回傳 `INVALID_INPUT` 不被靜默剝除**、未綁定未報名 `me_query` 完整 `null` 回應。
4. **`AC-02b..e`**：錯碼冒綁與跨列重複綁定攔截、三種解綁配碼順序、以及 **三大跨儲存區崩潰故障注入**（解綁半提交 Fail-Closed 自癒、綁定半落盤自動回滾允許原碼重試、清碼前崩潰後解綁絕不重啟舊碼）。
5. **`STORE-01 & STORE-02`**：第 5／10 筆綁定碼熱冷分層切換、單筆 `<= 705` B 斷言、孤兒冷檔 GC、`cold_sha256` 竄改 Fail-Closed 攔截。
6. **`AC-03a..d, AC-05a..b, AC-06b..d, AC-07a..c & G05-009`**：社員缺身分證與非會員缺欄攔截、前導零 `"0900222333"`／`"01234"` → `"00508"` 純文字保存、公式防注入、`AC-05b` 12 種末五碼異常與越權覆寫攔截、名額下調防超額、取消防插隊與 FIFO 第 1 順位遞補、至多一次推播、`HTTP 400` 外部敏感錯誤原文完全丟棄不落盤（`G05-009`）、`HTTP 502` 鎖定 `UNKNOWN_LOCKED` 零重送。
7. **`AC-03c(2) & AC-03d`**：取消後重報取新序號、最後 1 名額 3 帳號併發精準 `1` 正取 + `2` 候補。
8. **`Contract Drift Proof`**：動態提取 `docs/05-interfaces.md` 全部 Draft 2020-12 JSON Schema 逐欄校驗 `gas/Code.gs` 全部成功／錯誤回應與內部快照零漂移。
9. **`CMD-C1 Crash Recovery & 300-Member Cap`**：鏡像自癒、`360s` 硬終止殘留 `SENDING` 零外呼收斂 `UNKNOWN_LOCKED`、推播期間併發改單 `CAS-CLEAR` 回 `0` 保留新指令同鎖接續執行、`300` 名會員上限 Fail-Closed。
10. **`FE-01..FE-05 Frontend-to-GAS Integration`**：零 `innerHTML`、零 `getProfile`、無自助取消按鈕、過期 Token 不阻斷首屏公開查詢、綁定碼與非會員個資即時清空、前導零 `"01234"` 字串直通後端。

---

## 三、隔離雲端測試環境部署綁定與真實 LINE 端對端合成資料實測紀錄

### 3.1 隔離雲端環境識別與原始碼加密雜湊綁定核驗

| 雲端元件 | 線上端點／識別碼 | 線上核驗方式與實測綁定結果（完整原始 JSON 載於工作樹外 `cloud-dev-test-results.json`） |
| :--- | :--- | :--- |
| **GitHub Pages 純靜態前端** | `https://taylorshiehusi.github.io/hiking-club/` | 實測 `GET` 下載線上 `index.html`、`assets/config.js`、`assets/styles.css`、`assets/app.js` 4 檔計算 SHA-256，與工作樹 `HEAD` **4/4 完全吻合**（`FRONTEND_BUILD_SHA = "fe-sha256-7ee3d744375723b4"`）。 |
| **LINE Login & LIFF** | Channel ID: `2013051274`<br>LIFF URL: `https://liff.line.me/2013051274-JUk5VG8s` | 實測 `GET https://liff.line.me/2013051274-JUk5VG8s` 回傳 HTTP `200`，HTML 內嵌 `og:url = "https://liff.line.me/2013051274-JUk5VG8s"` 且 `liffEndpointUrl === "https://taylorshiehusi.github.io/hiking-club/"` 精準指向線上靜態前端。 |
| **LINE Messaging API 官方帳號** | Channel ID: `2013051910`（`@209feeqm`，同屬 `HikingClubTest` Provider） | `Use webhook` 關閉；長效 Channel Access Token 僅存於 GAS `ScriptProperties`，已由雲端實測成功送達收款確認推播（HTTP `200`）。 |
| **GAS Web App 正式部署 `@12`** | Script ID: `1t8KJ7Gz6ez7XKUpv79HPPNqMVPB0J1mOKtDQBwZLoe2__t-9LGe_CLVX`<br>Deployment ID: `AKfycbwz4IGvyYZjoDn6gMV6mBsq8StcoF-uqw5MdJLBb2-ean0GhD2zlLSI1LGY4e3B9O6TCQ` | 透過 Google Apps Script REST API 查驗：<br>1. `GET /deployments` 確認該 Deployment ID 指向 **`versionNumber: 12`**（`USER_DEPLOYING` + `ANYONE_ANONYMOUS`）；<br>2. `GET /content?versionNumber=12` 與 `GET /content`（`HEAD`）取回雲端第 `12` 版原始碼，`Code.gs` LF SHA-256 為 `008654ea5c70...`、`appsscript.json` LF SHA-256 為 `37855f043534...`，與工作樹 `HEAD` **100% 相同**；<br>3. 全部線上回應與巡檢軌跡均帶出 `backend_version` / `appBuildVersion`: `"gas-008654ea5c70-v12"`。 |
| **受限私密測試 Google 試算表** | `SPREADSHEET_ID`: `1riwalb46RhtFiNJgTw5SZCLw9VxIhfd0xT2M2GVLuls` | Drive API v3 `files.get` 實測維持受限私密（僅擁有者與單一明確授權測試幹部 `writer`，無公開連結權限）；無憑證匿名 `GET /edit` 與 `/export?format=csv` 均回傳 **HTTP `401`**，且授權幹部手改 `Registrations!P6` 實測遭硬保護阻擋（見 `officer-hard-protected-cell-blocked.png`）。 |
| **雙安裝型觸發器** | `onSpreadsheetEditInstalled`、`onCompensationTick` | Apps Script 觸發條件實機截圖 `triggers-verified.png`（SHA-256 `c9d1dd700d5672ef9b11fb152ab76f8c1d5ff32c8cb6c9e9f63614a697de026c`）與下方四分頁自動核准／對帳推播時間戳雙重證實。 |

### 3.2 真實手機 LINE LIFF 驗章寫入、四分頁前後狀態變遷與收款推播實測（`2026-12-08T04:14Z ～ 04:20Z`）

透過手機 LINE 開啟 `https://liff.line.me/2013051274-JUk5VG8s` 取得真實 LINE OIDC `id_token`，以合成社員 `M001`（`林志豪`／`0900123456`／綁定碼 `K9P4X2`）依序執行首次綁定、社員報名、前導零末五碼回報與試算表幹部確認收款推播，並由擁有者 Drive API 匯出前後完整 `.xlsx` 四分頁（每分頁 `501` 列）比對核實（`line_sub` 與 `bind_sig` 於記憶體內即完成格式核驗與脫敏遮罩後始寫盤）：

| 步驟與時間戳（UTC） | 執行動作 | 四分頁前後狀態變遷與雲端讀回查驗結果 |
| :--- | :--- | :--- |
| **寫入前基線（`Before`）** | 預置合成活動 `2026-12-TEST-YMS` 與合成名冊 `M001`、`M002` | • `Activities` 第 2 列：由觸發器寫入 `effective_snapshot_json`（`v1`、`effective_max_people: 2`、`member_price: 500`、`guest_price: 1100`、`Open`）與 `APPROVED v1 @ 2026-12-08T03:38:56.838Z`。<br>• `Members` 第 2 列（`M001`）：`G2 = "K9P4X2"`、`P2 = "K9P4X2"`、`Q2..T2` 全空（未綁定）。<br>• `Registrations` 與 `Notifications`：僅第 1 列標題列（`0` 筆報名、`0` 筆推播紀錄）。 |
| **1. 社員首次綁定**<br>`2026-12-08T04:14:38.778Z` | 手機 LINE LIFF 送出 `POST bind_member`（真實 `id_token` + `林志豪` + `0900123456` + `K9P4X2`） | GAS 鎖外通過 LINE 官方 `/oauth2/v2.1/verify` 驗章後，於 `Members` 第 2 列透過 `CODE-CAS-CLEAR` **自動將 `G2`（`configured_bind_code`）與 `P2`（`effective_bind_code`）清空為 `""`**，寫入 `Q2`（`33` 字元合規 `line_sub`，已脫敏）、`R2 = "2026-12-08T04:14:38.778Z"`、`S2`（`44` 字元 Base64 `HMAC-SHA256` `bind_sig`，已脫敏）；定時觸發器隨後於 `04:14:54.193Z` 複核寫入 `U2 = "APPROVED v1 ..."`。 |
| **2. 社員本人報名**<br>`2026-12-08T04:15:15.201Z` | 手機 LINE LIFF 送出 `POST register`（真實 `id_token` + `meal: "葷"`） | `Registrations` 新增第 2 列：`A2 = "2026-12-TEST-YMS"`、`B2 (seq_no) = 1`、`E2 (role) = "會員"`、`F2 (amount) = 500`（伺服器端權威計價）、`G2 (meal) = "葷"`，並將 `M001` 生效合成資料快照寫入 `H2:L2`。 |
| **3. 回報前導零末五碼**<br>`2026-12-08T04:15:47.518Z` | 手機 LINE LIFF 送出 `POST report_last5`（真實 `id_token` + `last5: "01234"`） | `Registrations` 第 2 列寫入 **`M2 (last5) = "01234"`**（匯出 `.xlsx` 驗證為純文字字串，前導零 `0` 完整保留未遭轉數值截斷）、`N2 = "2026-12-08T04:15:47.518Z"`。 |
| **4. 試算表對帳與 LINE 推播**<br>`2026-12-08T04:17:03.472Z` | 於試算表 `Registrations!O2` 下拉選取 `確認收款已繳` | 安裝型觸發器 `onSpreadsheetEditInstalled` 透過 `CMD-C1` 原子認領並執行：<br>• `Registrations` 第 2 列：`O2` 清空為 `""`、`P2 = "已繳"`、`Q2 = "SENT"`、`R2 = "d591508f-1570-4e56-b72f-d0fca1b5c72b"`、`S2 = "2026-12-08T04:17:03.472Z"`、`T2 (cmd_epoch) = 1`、`U2 = "核准：已確認收款已繳並完成收款通知推播（HTTP 200）"`；<br>• `Notifications` 新增第 2 列：`A2 = "2026-12-08T04:17:03.706Z"`、`B2 = "2026-12-TEST-YMS"`、`C2 = 1`、`D2 = 1`、`E2 = "d591508f-..."`、`F2 = "SUCCESS"`、`G2 = "200"`、`H2 = "LINE push accepted (HTTP 200, valid JSON ack)"`；<br>• 手機 LINE 實際收到 `@209feeqm` 推播（見脫敏截圖 `line-push-verified-redacted.png`，SHA-256 `0d6e7768...`）：`【登山社收款確認】活動：12月大屯主峰連走（隔離合成測試場） / 報名序號：#1（林Ｏ豪） / 確認金額：NT$ 500 / 對帳狀態：已繳費完成，感謝您的報名！`。 |
| **5. 公開名單讀回與個資隔離** | `GET /exec` 與 `POST public_query`（`CLOUD-01`、`CLOUD-06`） | 回傳 `backend_version: "gas-5cbe2b11c40e-v7"`、`stats: {confirmed_count: 1, waitlist_count: 0, confirmed_meat_count: 1, confirmed_veg_count: 0}`、`participants: [{seq_no: 1, masked_name: "林Ｏ豪", role: "會員", meal: "葷", pay_status: "已繳"}]`，**全文零真實姓名、零電話、零身分證、零生日、零緊急聯絡人、零 `last5`、零 `line_sub` 外洩**。 |

### 3.3 線上 GAS `@12` 契約與安全邊界 16 項自動化實測結果摘要

全部 16 項線上實測完整請求／回應均載於工作樹外 `cloud-dev-test-results.json` 之 `live_gas_endpoint_checks`（每筆均回傳 `backend_version: "gas-008654ea5c70-v12"`）：

- **`CLOUD-01` ～ `CLOUD-05`（`doGet` 路由與 URL 憑證阻斷）**：無參數公開讀回（`confirmed_count: 1`）、`?mode=health` 健康檢查通過；`?id_token=...`、`?bind_code=K9P4X2`、`?foo=bar` 全數回傳 `CREDENTIAL_IN_URL_FORBIDDEN`。
- **`CLOUD-06` ～ `CLOUD-10`（`doPost` 白名單剝除、原型鏈防禦與協定邊界）**：4 項合法剝除鍵正常剝除；`{"action":"public_query","constructor":"unexpected"}` 與 `{"action":"public_query","toString":"unexpected"}` 均精準回傳 `INVALID_INPUT`（`G06-001` 線上驗證通過）；非法 JSON、內部建表函式名 `initializeSpreadsheetAndTriggers` 與 `> 32 KB` 超大請求（`CLOUD-16`）全數回傳 `INVALID_JSON_PAYLOAD`。
- **`CLOUD-11` ～ `CLOUD-15`（`GAS-02` 憑證閘門與真實 LINE OIDC 驗章拒絕）**：`me_query`、`bind_member`、`register`、`report_last5` 缺憑證全數回 `AUTH_REQUIRED`；偽造 JWT 送往真實 LINE `/oauth2/v2.1/verify` 拒絕回 `INVALID_ID_TOKEN`。

---

## 四、資安、脫敏與治理合規最終自檢

1. **零真實個資與零密鑰入庫**：經全樹與工作樹外隨附證據掃描（`has_unredacted_gmail: false`、`has_real_line_sub: false`、`has_bearer_or_ya29: false`），儲存庫與隨附證據均無任何真實個人資料、真實 `line_sub`、`bind_sig`、`id_token`、Channel Secret、`LINE_MESSAGING_CHANNEL_ACCESS_TOKEN`、`BIND_HMAC_SECRET` 或 `.clasprc.json`。
2. **治理檔案零變更**：`AGENTS.md`、`schemas/review-verdict.schema.json`、`scripts/gate-rules.json`、`scripts/review-prompt-template.md`、`scripts/review-gate.ps1`、`scripts/trusted-launcher.ps1` 共 6 份鎖定治理檔案維持 `0` 修改。
3. **待進入 Gate 7 之界線**：待本 Gate 6 PR 通過 Codex CLI 唯讀審查並由 PM 合併入 `main` 後，將於 Gate 7 把 GitHub Pages 來源切換至正式 `main` 分支，並依 `scripts/gate-rules.json` Gate 07 全項驗收清單完成最終合併版本之端對端實測驗收（產出 `docs/07-verification.md` 與脫敏證據）。
