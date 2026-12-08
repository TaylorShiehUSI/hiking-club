# Gate 6 — 系統實作、自動化契約／故障注入測試與隔離雲端測試環境開發實測紀錄

> **目前專案狀態聲明**：本文件記錄依已合併入 `main`（基線 `16b515d6a6077e7cf3c466a673f0acd7791e5992`）之 Gate 1–5 規格所完成之前後端與試算表建表程式實作、自動化單元／JSON Schema 契約無漂移／跨儲存區故障注入測試結果，以及真實隔離雲端測試環境（LINE 測試 LIFF、GAS Web App 部署與受限私密測試 Google 試算表）合成資料開發測試紀錄。**截至本文件提交時，Gate 6 處於「程式碼與隔離測試環境開發測試完成、送審中」狀態；Gate 7（合併後正式版本之雲端與手機 LINE 端對端實測驗收）仍屬「待執行／未驗收」狀態**，絕不宣稱已完成最終生產驗收。全儲存庫、測試夾具與本報告均 **100% 使用合成測試資料，不含任何真實個資、密鑰或 Access Token**，亦未修改任何鎖定之治理檔案。

---

## 一、Gate 1–5 規格對照與實作交付物清單

### 1.1 實作檔案與模組一對一追溯表

| 交付檔案路徑 | 對應 Gate 4–5 模組與合約 | 核心實作重點與規格符合性 |
| :--- | :--- | :--- |
| `gas/appsscript.json` | GAS V8 執行環境、Advanced `Sheets` v4 與最小權限宣告 | 啟用內建 Google Sheets API v4 進階服務（`userSymbol: "Sheets"`）、宣告 `USER_DEPLOYING` + `ANYONE_ANONYMOUS` Web App 入口與必要 OAuth Scopes。 |
| `gas/Code.gs` | `GAS-01` ～ `GAS-10` 完整權威後端與雙安裝型觸發器 | 1. **`GAS-01`**：`doGet` 嚴格僅允許無參數、`?action=public_query` 與無鎖 `?mode=health`（其餘查詢參數一律回 `CREDENTIAL_IN_URL_FORBIDDEN`）；`doPost` 依 `Step P1 → P4` 決定性順序檢查 `<= 32,768` B、記錄越權覆寫標記後剝除 4 項不可信鍵 `{"userId","line_sub","role","price"}`、優先執行 `GAS-02` 憑證閘門，並以 `additionalProperties: false` 攔截未定義額外欄位；<br>2. **`GAS-02`**：鎖外呼叫 `POST https://api.line.me/oauth2/v2.1/verify` 核驗 `LineIdTokenVerifySuccessResponse`、`aud === LINE_LOGIN_CHANNEL_ID`、未過期與零跳脫 `sub`（`^[A-Za-z0-9._-]{1,64}$`），僅提取 `sub` 並丟棄其餘 OIDC 屬性；<br>3. **`GAS-03`**：封裝 `LockService.getScriptLock().waitLock(30000)`（處理 GAS `waitLock` 成功回傳 `void`／逾時拋例外之平台語意，逾時回 `LOCK_TIMEOUT_BUSY` `retryable: true`），所有讀取走 `Sheets.Spreadsheets.Values.get`（純文字 `@` 採 `FORMATTED_VALUE`，整數檢核採 `UNFORMATTED_VALUE` 拒絕浮點小數），寫入走原子 `Spreadsheets.batchUpdate`（純文字 `stringValue` + `TEXT "@"` 防前導零遺失與防公式注入，整數 `numberValue` + `NUMBER "0"`）；<br>4. **`GAS-04`**：唯一雙安裝型觸發器 `onSpreadsheetEditInstalled` 與每 5 分鐘 `onCompensationTick`（不使用簡單觸發器 `onEdit`）；實作 `CMD-C1`（`< 50` 預誌准入、`PRE_CAS` + 同批次 `[FindReplaceRequest, AddProtectedRangeRequest("CAS_LOCK")]`、`CLAIMED` 落盤後解鎖、`cmd_epoch = pre_epoch + 1` 同批次置尾提交、唯一權杖 `CAS-CLEAR` 回 `0` 同鎖迴圈接續認領）、步驟 0 崩潰復原（含中斷 `SENDING` 無外呼收斂 `UNKNOWN_LOCKED`）及索引化 `DriveApp.searchFiles` 孤兒冷檔 GC；<br>5. **`GAS-05` & `GAS-06`**：單格 `effective_snapshot_json` 與 `effective_member_snapshot_json`（附 Base64 `SHA-256`）原子提交點、`ACT-H1`／`MEM-H1` 自癒、`STORE-01`（`< 300` 會員准入／單筆 `<= 705` B 硬斷言、`Store01SystemConfig` `<= 4,096` B 與 `APP_BUILD_VERSION` `1..128` 字元閉包）與 `STORE-02`（第 5 筆熱雜湊切換每會員私密冷檔 `<= 200 KB`）、`CODE-CAS-CLEAR` 條件式清碼；<br>6. **`GAS-07` & `GAS-08`**：社員／非會員分流報名、防插隊（`INV-03`）、FIFO 第 1 順位候補遞補（`INV-04`）、前導零 5 碼字串 `last5`、先佔位 `SENDING` + `X-Line-Retry-Key` 至多一次推播（`INV-07`）、`TAB-04` `notify_retry_key` 主鍵防重附加與**固定白名單常數稽核模板（零外部錯誤原文落盤，`G05-009`）**；<br>7. **`GAS-09`**：Unicode Code Point 陣列 `maskNameUnicode`（保護罕用字代理對不切裂）、純白名單投影與禁止鍵名／遮罩格式／本人 `last5` 遞迴斷言；<br>8. **`GAS-10`**：`initializeSpreadsheetAndTriggers` 與 `configureScriptProperties`（嚴禁暴露於 `doGet`/`doPost`），建立四張分頁、無列數上限整欄硬保護範圍與去重雙觸發器。 |
| `index.html`、`assets/config.js`、`assets/styles.css`、`assets/app.js` | `FE-01` ～ `FE-05` 純靜態前端模組 | 首屏先發無憑證 `public_query` 免強制登入跳轉、有非空 `id_token` 時另呼 `me_query`（過期自動清狀態提示重登、永不呼叫 `liff.getProfile()`）；統一 `POST text/plain;charset=utf-8`（`redirect: "follow"`，零 URL Query 憑證、在途鎖定防連點）；全畫面 `textContent` 渲染防 XSS；綁定送出瞬間清空 `#bind-code`、非會員報名成功立即清空 5 項個資輸入框；`#input-last5` 採 `type="text" inputmode="numeric" maxlength="5"` 純字串保護 `"01234"`／`"00508"` 前導零；不提供自助取消按鈕（`OUT-03`）。 |
| `package.json`、`tests/gas-mock-harness.mjs`、`tests/*.test.mjs` | 零外部相依之自動化單元、JSON Schema 契約與故障注入測試套件 | 使用 Node.js 內建 `node:test`、`node:assert/strict` 與 `node:crypto` 直接載入真實 `gas/Code.gs` 與 `assets/app.js` 驗證（離線唯讀沙盒亦可直接執行 `npm test`）。 |

### 1.2 靜態前端公開 HTTPS 託管平台之 PM 裁決紀錄（`AGENTS.md` 第 1.3 節）

- 於 Gate 3（`docs/03-architecture.md` 第 1.1.1 節）規劃時，因儲存庫 `TaylorShiehUSI/hiking-club` 當時設為 `Private`（GitHub 免費個人帳號不支援私密庫啟用 GitHub Pages），故在維持前端為**「純標準靜態單頁資源（不依賴任何平台專屬 Serverless Function 或 Edge Middleware）」**之前提下選用 Vercel Static。
- 進入 Gate 6 部署階段時（`2026-12-08 10:20+08:00`），經全儲存庫 Git 歷史掃描確認零密鑰、零真實個資後，**PM 依 `AGENTS.md` 第 1.3 節決策權限明確裁決**：將 `TaylorShiehUSI/hiking-club` 轉為 `Public`，並直接啟用 **GitHub Pages（`https://taylorshiehusi.github.io/hiking-club/`）** 託管同一份零密鑰純靜態前端（`index.html` + `assets/*`），免除額外第三方託管帳號依賴。
- 依 `scripts/gate-rules.json` 關卡路徑鎖定規則，Gate 6 不反向改動已合併之 `docs/03-architecture.md`／`docs/04-modules.md`；前端 `TB-1` 不可信純靜態邊界、HTTPS 傳輸、CORS Simple POST 協定與零密鑰約束與 Gate 3–5 規格 100% 等價一致。（註：Gate 6 審查期間 GitHub Pages 來源分支指向 `gate-06-implementation` `/` 供隔離實測；待 Gate 6 PR 合併入 `main` 後，於 Gate 7 驗收前即切換為 `main` `/` 正式分支。）

---

## 二、本機自動化單元、JSON Schema 契約無漂移與故障注入測試結果

執行指令：`npm test`（即 `node --test tests/*.test.mjs`，Node.js `v24.11.1`，零外部 npm 相依套件）。

### 2.1 測試套件覆蓋矩陣與執行結果（`10 / 10` 全數通過）

| 測試檔案與套件名稱 | 涵蓋規格、驗收條件與故障注入場景 | 結果 |
| :--- | :--- | :---: |
| `backend-ac-and-contracts.test.mjs`<br>1. `GAS-10, AC-06a & G05-002/006` | 四分頁標題／格式／硬保護範圍初始化、雙觸發器去重、幹部手改任一硬保護欄遭 `PERMISSION_DENIED` 阻擋（`AC-06a(3)`）、Drive 受限權限、`GET ?mode=health` 成功與 129 字元超長版本號回 `STORAGE_OR_INTERNAL_ERROR` + `"unconfigured"` 閉包、`doGet` 網址帶憑證回 `CREDENTIAL_IN_URL_FORBIDDEN`。 | **PASS** |
| 2. `AC-01a, AC-01b, AC-04a, AC-04b & G05-003` | 空表回 `NO_ACTIVE_ACTIVITY`、`configured_max_people = 1.6` 浮點數由 `UNFORMATTED_VALUE` 拒絕、10 項活動欄位與 4 項統計（`confirmed=2, waitlist=2, meat=1, veg=1`、`取消` 不計入）、1～4 字姓名遮罩（`Ｏ`、`王Ｏ`、`林Ｏ豪`、`歐Ｏ修明`）、全文零個資與零他人末五碼外洩、全部設 `Closed` 回退顯示最後一筆並阻斷報名／末五碼（`ACTIVITY_CLOSED`）。 | **PASS** |
| 3. `AC-02a & G05-001` | 4 類需驗章動作 × 2 類憑證異常共 8 組請求（含偽造 `userId` + 無效 `id_token`）、LINE Verify 非 JSON／斷線防禦、`public_query` 帶非 `null` `id_token`（含 `""`）回 `INVALID_ID_TOKEN`、`additionalProperties: false` 攔截 `register` 額外 `seq_no`/`pay_status` 及 `report_last5` 非整數 `seq_no`、未綁定未報名 `me_query` 完整 `null` 回應（`G05-008`）。 | **PASS** |
| 4. `AC-02b, AC-02c, AC-02d & AC-02e` | 第三人無碼／錯碼冒綁攔截、跨列重複綁定攔截、三種解綁配碼順序（先填新碼再解綁、先解綁後補碼、同步填碼解綁），以及 **`AC-02e` 三大跨儲存區崩潰故障注入**（解綁半提交 Fail-Closed 降非會員並自癒啟用預置碼、綁定部分落盤 `line_sub` 自動回滾清殘留並允許持同碼 `V6K2M4` 重試成功、清碼前崩潰後解綁絕不重啟已消費舊碼）。 | **PASS** |
| 5. `STORE-01 & STORE-02` | 連續消費 10 組綁定碼觸發第 5 筆建立私密冷檔 `v1`、第 10 筆切換 `v2` 並清空熱陣列、單筆 `BIND_REG` `<= 705` UTF-8 B 斷言、`CMD-H1` 清理孤兒冷檔 `v1`、竄改冷檔內容觸發 `cold_sha256` Fail-Closed 攔截。 | **PASS** |
| 6. `AC-03a..d, AC-05a..b, AC-06b..d & AC-07a..c + G05-009` | 非會員缺 6 欄與社員缺身分證（`INCOMPLETE_MEMBER_PROFILE`）全攔截、前導零手機 `"0900222333"` 與末五碼 `"01234"` → `"00508"` 純文字 `@` + `stringValue` 保存、公式字串 `=IMPORTRANGE(...)` 純文字防注入、**`AC-05b` 全部 12 種末五碼異常與越權目標覆寫攔截**、名額下調低於有效正取整筆拒絕、觸發器執行前零超額視窗（`AC-06c`）、取消防插隊與 H 搶先取鎖仍由第 1 順位 D 遞補（`AC-06d`）、至多一次收款推播、`HTTP 400` 含敏感 `Authorization: Bearer ...` 原文完全丟棄不落盤至 `TAB-04`（`G05-009`）並支援加好友後重試成功、`HTTP 502` 永久鎖定 `UNKNOWN_LOCKED` 零重送、`LOCK_TIMEOUT_BUSY` `retryable: true`。 | **PASS** |
| 7. `AC-03c(2) & AC-03d` | `標記取消` 後重新報名取得全新更大 `seq_no` 與新餐飲；僅剩最後 1 名額時 3 帳號併發報名精準產出 `1` 正取 `未繳` + `2` `候補` 零超收。 | **PASS** |
| `cas-and-schema-exhaustive.test.mjs`<br>8. `Contract Drift Proof` | **動態提取 `docs/05-interfaces.md` 內全部 Draft 2020-12 JSON Schema**，對 `gas/Code.gs` 實際產出之 `HealthSuccessResponse`、`ErrorResponse`、`ActivityEffectiveSnapshot`、`MemberEffectiveSnapshot`、`BindRegistryRecord`、`PublicQuerySuccessResponse`、`MeQuerySuccessResponse`（含 `null` 與非 `null`）、`BindMemberSuccessResponse`（含罕用字代理對 `"𠮷野家"` → `"𠮷Ｏ家"`）、`RegisterSuccessResponse`、`ReportLast5SuccessResponse` 逐欄校驗零漂移。 | **PASS** |
| 9. `CMD-C1 Crash Recovery & 300-Member Cap` | `ACT-H1` 單格快照落盤後鏡像崩潰自癒、GAS `360s` 推播中途硬終止殘留 `(CLAIMED, pre_epoch, SENDING)` 於步驟 0 零外呼收斂 `UNKNOWN_LOCKED`、推播期間幹部併發改選 `標記取消` 使 `CAS-CLEAR` 回 `0` 保留新指令並同鎖接續執行、以及 `300` 名會員滿額時第 `301` 名新會員 Fail-Closed 拒絕。 | **PASS** |
| `frontend.test.mjs`<br>10. `FE-01..FE-05 Frontend-to-GAS Integration` | 驗證 `index.html` 無自助取消按鈕、`#input-last5` 為文字輸入框、`assets/app.js` 零 `innerHTML` 與零 `getProfile`；串接真實 `Code.gs` 驗證過期 LIFF Token 不阻斷首屏公開查詢、XSS 字串純文字呈現、綁定送出即刻清空 `#bind-code`、非會員報名成功清空 5 項個資 DOM、前導零 `"01234"` 以 JSON 字串送達後端。 | **PASS** |

---

## 三、隔離雲端測試環境配置與合成資料開發實測紀錄

### 3.1 隔離雲端測試環境識別清單（零真實個資、零密鑰入庫）

| 元件 | 隔離測試環境識別碼／公開端點（機密屬性僅存於雲端私密區） | 權限與隔離狀態驗證 |
| :--- | :--- | :--- |
| **公開靜態前端（GitHub Pages）** | `https://taylorshiehusi.github.io/hiking-club/` | 純靜態 HTML/CSS/JS，僅含公開 `LIFF_ID`、`GAS_EXEC_URL` 與 `FRONTEND_BUILD_SHA`（零密鑰）。 |
| **LINE Developers 測試 Provider** | `HikingClubTest`（同 Provider 雙 Channel 架構） | 確保 `id_token` 驗章之 `line_sub` 與 Messaging Push `to` 命名空間一致。 |
| **LINE Login 測試 Channel & LIFF** | `LINE_LOGIN_CHANNEL_ID`: `2013051274`<br>`LIFF_ID`: `2013051274-JUk5VG8s`（`https://liff.line.me/2013051274-JUk5VG8s`） | Scope 勾選 `openid`，Endpoint URL 指向上述 HTTPS 前端網址，狀態 `Published`。 |
| **LINE Messaging API 測試官方帳號** | Channel ID: `2013051910`（Bot Basic ID: `@209feeqm`） | 同屬 `HikingClubTest` Provider；**`Use webhook` 已關閉**（符合 Gate 3 決策）；長效 Access Token 僅存於 GAS `ScriptProperties`（未曾進入對話或 Git）。 |
| **受限私密測試 Google 試算表** | `SPREADSHEET_ID`: `1riwalb46RhtFiNJgTw5SZCLw9VxIhfd0xT2M2GVLuls`<br>名稱：`HikingClub-Isolated-Test-Gate06-07` | 擁有者為 GAS 系統權威帳號（`t***h@gmail.com`），Drive 共用屬性 `shared: false`（受限 `Restricted`）；已由 `GAS-10` 建立 `Activities`、`Members`、`Registrations`、`Notifications` 四分頁與硬保護範圍。 |
| **GAS Web App 部署版本** | Script ID: `1t8KJ7Gz6ez7XKUpv79HPPNqMVPB0J1mOKtDQBwZLoe2__t-9LGe_CLVX`<br>Deployment ID: `AKfycbwz4IGvyYZjoDn6gMV6mBsq8StcoF-uqw5MdJLBb2-ean0GhD2zlLSI1LGY4e3B9O6TCQ`（版本 `@6`）<br>`GAS_EXEC_URL`: `https://script.google.com/macros/s/AKfycbwz4IGvyYZjoDn6gMV6mBsq8StcoF-uqw5MdJLBb2-ean0GhD2zlLSI1LGY4e3B9O6TCQ/exec` | `Execute as: Me (USER_DEPLOYING)`、`Who has access: Anyone (ANYONE_ANONYMOUS)`、`backend_version: "git-gate06-v1"`；雙安裝型觸發器 `onSpreadsheetEditInstalled` 與 `onCompensationTick` 已安裝生效。 |

### 3.2 雲端實測發現並即時修復之兩項真實平台差異紀錄

透過真實 Google Apps Script V8 雲端部署實測（而非僅跑本機模擬），於 Gate 6 階段即提前捕獲並修正兩項關鍵平台行為差異：
1. **`LockService.Lock.waitLock(ms)` 回傳值語意**：GAS 官方環境中 `lock.waitLock(30000)` 成功取得鎖時回傳 `undefined`（`void`），僅於逾時拋出例外（與回傳布林值之 `tryLock` 不同）。初期 `Boolean(lock.waitLock(...))` 將 `undefined` 誤判為 `false` 導致誤回 `LOCK_TIMEOUT_BUSY`；已修正為 `waitRes !== false` 並將本機模擬器對齊真實 GAS `void`／拋例外行為。
2. **`DriveApp` 孤兒冷檔巡檢索引化**：定時補償觸發器 `onCompensationTick` 若呼叫 `DriveApp.getFiles()` 會逐頁列舉擁有者整個個人 Google Drive 造成長時間佔鎖；已修正為「無會員鍵時 `0` 次呼叫，有會員鍵時採伺服器端索引查詢 `DriveApp.searchFiles("title contains 'member-consumed-' and trashed = false")` 並限制單輪掃描上限」，使雲端 API 回應穩定降至 `1.0s ～ 1.7s`。

### 3.3 真實雲端端點與私密試算表合成資料開發實測結果（`2026-12-08T03:38:49Z ～ 03:39:19Z`）

於隔離私密測試試算表寫入合成活動（`2026-12-TEST-YMS`、`effective_max_people = 2`、`member_price = 500`、`guest_price = 1100`、`Open`）與合成測試社員名冊（`M001` 完整合成資料、`M002` 缺身分證合成資料）後，由雲端安裝型觸發器自動完成單格 `effective_snapshot_json`／`effective_member_snapshot_json` 核准與投影，並對正式部署 `/exec` 網址與試算表網址執行以下 17 項實測全數通過：

| 實測項目 | 實際請求目標與參數 | 雲端實測 HTTP／JSON 回應摘要（含耗時） | 判定 |
| :--- | :--- | :--- | :---: |
| **1. 無鎖系統設定健康檢查** | `GET <GAS_EXEC_URL>?mode=health` | HTTP `200`（`1,609 ms`）：`{"status":"success","backend_version":"git-gate06-v1","service":"hiking-club-gas","checked_at":"2026-12-08T03:38:49.055Z"}` | **PASS** |
| **2. URL Query 憑證阻斷** | `GET <GAS_EXEC_URL>?id_token=forged` | HTTP `200`（`1,736 ms`）：`status: "error"`, `error.code: "CREDENTIAL_IN_URL_FORBIDDEN"`, `retryable: false` | **PASS** |
| **3. 空表／核准前查詢保護（`AC-01b(2)`）** | `GET <GAS_EXEC_URL>?action=public_query`（觸發器核准前） | HTTP `200`（`3,605 ms`）：`status: "error"`, `error.code: "NO_ACTIVE_ACTIVITY"`, `retryable: false`（無堆疊或 ID 外洩） | **PASS** |
| **4. 觸發器核准後公開活動查詢（`REQ-01`）** | `POST <GAS_EXEC_URL>` `{"action":"public_query"}` | HTTP `200`：`status: "success"`, 完整回傳 `2026-12-TEST-YMS` 全部 10 項生效欄位（`effective_max_people: 2`, `member_price: 500`, `guest_price: 1100`, `status: "Open"`）、4 項 `0` 初始統計與空陣列 `participants: []` | **PASS** |
| **5. `public_query` 夾帶非 `null` 憑證防降級** | `POST <GAS_EXEC_URL>` `{"action":"public_query","id_token":""}` | HTTP `200`（`1,324 ms`）：`status: "error"`, `error.code: "INVALID_ID_TOKEN"` | **PASS** |
| **6. 額外未定義欄位攔截（`G05-001`）** | `POST <GAS_EXEC_URL>` `{"action":"public_query","seq_no":1}` | HTTP `200`（`998 ms`）：`status: "error"`, `error.code: "INVALID_INPUT"` | **PASS** |
| **7. 非法 JSON 本體攔截** | `POST <GAS_EXEC_URL>` `"{bad_json"` | HTTP `200`（`1,158 ms`）：`status: "error"`, `error.code: "INVALID_JSON_PAYLOAD"` | **PASS** |
| **8–15. 4 類需驗章動作 × 2 類憑證異常（`AC-02a` 全 8 組）** | `me_query`、`bind_member`、`register`、`report_last5` 分別測「缺 `id_token`」與「偽造 `id_token` + 偽造 `userId`」（真實外呼 LINE `/oauth2/v2.1/verify`） | 4 組缺憑證全數於 `1,095～1,364 ms` 回 `AUTH_REQUIRED`；4 組偽造憑證＋偽造 `userId` 全數於 `1,306～1,558 ms` 遭真實 LINE 官方端點拒絕回 `INVALID_ID_TOKEN`，試算表 `0` 寫入 | **PASS（8/8）** |
| **16–17. 未登入直連私密試算表與 CSV 匯出阻斷（`AC-06a(1)`）** | 無憑證 `GET https://docs.google.com/spreadsheets/d/1riwalb46.../edit` 與 `/export?format=csv` | 兩者皆直接回傳 **HTTP `401 Unauthorized`**，完全阻擋未授權檢視與 CSV 匯出 | **PASS（2/2）** |

---

## 四、資安、脫敏與治理合規最終自檢

1. **零真實個資與零密鑰入庫**：經全樹掃描，`index.html`、`assets/*`、`gas/*`、`tests/*` 與本文件均無任何真實姓名／身分證／電話／銀行帳號，亦無 `LINE_MESSAGING_CHANNEL_ACCESS_TOKEN`、Channel Secret、`BIND_HMAC_SECRET`、真實 `id_token` 或 `.clasp.json`／`.clasprc.json`。
2. **治理檔案零變更**：`AGENTS.md`、`schemas/review-verdict.schema.json`、`scripts/gate-rules.json`、`scripts/review-prompt-template.md`、`scripts/review-gate.ps1`、`scripts/trusted-launcher.ps1` 共 6 份鎖定治理檔案維持 `0` 修改。
3. **待進入 Gate 7 之界線**：待本 Gate 6 PR 通過 Codex CLI 唯讀審查並由 PM 合併入 `main` 後，將於 Gate 7 把 GitHub Pages 切換至正式 `main` 分支，並執行包含手機 LINE LIFF 真機開頁、社員綁定、正候補報名、前導零末五碼、幹部試算表對帳與手機 LINE 收款推播在內之完整端對端實測驗收（產出 `docs/07-verification.md` 與脫敏證據）。
