# Gate 3 — 最小可行系統架構、信任邊界與本版範圍定案（System Architecture & Trust Boundaries）

> **目前專案狀態聲明**：本文件依據已合併入 `main` 之 Gate 1 需求規格（`docs/01-requirements.md`）與 Gate 2 領域狀態機定義（`docs/02-definitions.md`），定案本版（v1）之最小可行系統架構、通訊協定、信任與資安邊界、跨儲存區原子性與平台限制處置方案（含 LINE Webhook 去留裁定）。**截至本文件提交時，僅 Gate 0、Gate 1 與 Gate 2 已合併；Gate 3 審查中，Gate 4（模組職責）至 Gate 7（實測驗收）以及所有前端、LINE LIFF、Google Apps Script（GAS）與私密試算表均屬「待實作／未驗收」狀態**，未撰寫任何應用程式碼或部署設定，亦未引用 `archive/unverified-prototype-359d46f/` 封存原型作為依據。

---

## 一、最小可行架構總覽（Minimal Viable Architecture）

本版（v1）採用**「零自建常駐中介伺服器」**之四元件最小可行架構，所有元件均嚴格對應 Gate 1 `REQ-01` ～ `REQ-07` 與 Gate 2 `INV-01` ～ `INV-07`：

```mermaid
flowchart TB
    subgraph Client["山友端（Untrusted Client Boundary）"]
        LIFF["手機 LINE App / 外部瀏覽器<br/>靜態前端單頁 + LINE LIFF SDK v2"]
    end

    subgraph Hosting["公開靜態託管層（Zero-Secret HTTPS Static Host）"]
        STATIC["HTTPS 純靜態頁面託管（Vercel Static）<br/>僅含公開靜態 HTML/CSS/JS、LIFF_ID、GAS /exec URL 與 FRONTEND_BUILD_SHA"]
    end

    subgraph LINE["LINE 官方雲端平台（同一 LINE Developers Provider）"]
        L_LOGIN["LINE Login Channel<br/>LIFF 憑證簽發 + POST /oauth2/v2.1/verify"]
        L_PUSH["LINE Messaging API Channel（官方帳號）<br/>POST /v2/bot/message/push（帶 X-Line-Retry-Key）<br/>【本版停用並排除 Inbound Webhook】"]
    end

    subgraph Google["GAS 系統權威邊界（GAS System Authority Google Account 單一擁有者）"]
        GAS_WEB["GAS Web App（doPost / doGet）<br/>以系統權威帳號執行（Execute as: Me）"]
        GAS_TRIG["單一安裝型 onEdit 觸發器<br/>+ 安裝型每 1~5 分鐘定時補償觸發器（CMD-H1）"]
        GAS_LOCK["LockService.getScriptLock()<br/>全域排隊互斥鎖"]
        GAS_PROP["試算表外伺服器私密權威儲存層（無跳脫字元集與精確位元組上界）<br/>常駐熱層：GAS ScriptProperties（每會員唯一鍵 BIND_REG:&lt;id&gt; 鍵+值 &lt;=705B，嚴格 &lt;300 新會員准入，總量 &lt;=224,696B）<br/>按會員獨立冷檔：擁有者私密 Drive member-consumed-&lt;id&gt;-v&lt;ver&gt;.json（上限 4,096 碼 &lt;=200KB）"]
        SHEETS_API["Google Sheets API v4 Advanced Service<br/>Spreadsheets.batchUpdate（原子寫入 / FindReplace CAS / CAS_LOCK）<br/>+ Spreadsheets.Values.get（繞過快取直讀最新格值）"]
        SHEET["私密 Google 試算表（共用：受限 Restricted）<br/>硬保護系統權威欄 vs. 幹部輸入／指令欄<br/>（Activities / Members / Registrations / Notifications）"]
    end

    subgraph Officers["授權會務幹部端（Authorized Club Officers）"]
        OFFICER["總幹事／財務 Google 帳號<br/>（非擁有者之受限編輯者：僅可檢視全表與編輯 configured_* / *_action）"]
    end

    STATIC -->|HTTPS 載入靜態資源| LIFF
    LIFF <-->|取得 id_token| L_LOGIN
    LIFF -->|CORS Simple Request: HTTPS POST text/plain JSON| GAS_WEB
    GAS_WEB -->|鎖外前置驗章 id_token + client_id| L_LOGIN
    GAS_WEB --> GAS_LOCK
    GAS_TRIG --> GAS_LOCK
    GAS_LOCK --> GAS_PROP
    GAS_LOCK --> SHEETS_API
    SHEETS_API <--> SHEET
    GAS_LOCK -->|鎖內先佔位 SENDING 後外呼 Push（若撞 360s 執行期限中斷由後續 CMD-H1 補償收斂 UNKNOWN_LOCKED）| L_PUSH
    OFFICER -->|Google Sheets UI 檢視明細與編輯設定／指令格| SHEET
```

### 1.1 四大核心架構元件定位與平台實務決策

1. **靜態前端與公開 HTTPS 託管層（Static Frontend + LINE LIFF SDK v2）**：
   - **託管選型與私密 Repo 限制處置**：因程式碼儲存庫 `TaylorShiehUSI/hiking-club` 為 GitHub `Private` 私密儲存庫（個人免費方案下私密 Repo 不提供公開 GitHub Pages），而 LINE LIFF Endpoint URL 強制要求可公開透過 HTTPS `GET` 載入之網址，本版前端定案為**純標準靜態單頁資源（`index.html` 與靜態資源，不依賴任何平台專屬 Serverless Function 或 Edge Middleware）**，發布至公開 **HTTPS 純靜態託管 CDN（定案採用 Vercel Static Deployment，零伺服器端運算、零後端密鑰）**。
   - **零密鑰與版本可追溯性**：前端靜態產物僅含公開 `LIFF_ID`、GAS Web App `/exec` 公開入口網址及對應 Git 提交之 `FRONTEND_BUILD_SHA` 版本標記（供 Gate 6–7 實測稽核對照），**嚴禁嵌入** LINE Channel Secret、Messaging Access Token、`BIND_HMAC_SECRET`、試算表 `SPREADSHEET_ID` 或任何預設測試個資。
2. **LINE 官方平台雙 Channel 同 Provider 架構**：
   - **同 Provider 強制不變量**：承載 LIFF 之 **LINE Login Channel** 與發送收款通知之 **LINE Messaging API Channel（官方帳號）** 必須建立於**同一 LINE Developers Provider** 之下。因 LINE 平台之使用者識別碼（`sub`／`userId`）係以 Provider 為命名空間，唯有同屬單一 Provider，`id_token` 驗章取回之 `line_sub` 方與 Messaging API Push 之收件人 `to` 完全一致（落實 `REQ-02` 與 `REQ-07`）。
3. **Google Apps Script（GAS）系統權威後端**：
   - 以專屬 **GAS 系統權威 Google 帳號（GAS System Authority）** 同時持有 GAS 專案與私密試算表之**擁有者（Owner）**身分。
   - **Web App 部署模式**：設定為「執行身分：我（GAS 系統權威帳號）」及「誰可以存取：任何人（Anyone）」，使山友於手機 LINE 內無須登入 Google 帳號即可呼叫 `/exec`；所有身分鑑別與授權 100% 由 GAS 後端透過 LINE 官方驗章與內部業務規則強制把關。
   - **啟用內建 Google Sheets API v4 進階服務（Advanced Sheets Service `Sheets`）**：除標準 `SpreadsheetApp` 外，架構層強制啟用第一方 `Sheets` v4 API（無須額外外部伺服器），以支援試算表伺服器端單一交易原子 `Spreadsheets.batchUpdate`（多欄／跨分頁同步原子更新、單格 `FindReplaceRequest` 條件式原子 CAS、同批次臨時硬保護範圍 `AddProtectedRangeRequest`／`DeleteProtectedRangeRequest`）及繞過 `SpreadsheetApp` 行程內讀取快取之 `Spreadsheets.Values.get` 最新值直讀。
   - **雙安裝型觸發器（Deduplicated Installable Triggers）**：由系統權威帳號安裝並強制去重，全專案僅維持 **(a) 單一安裝型 `onEdit` 觸發器** 與 **(b) 單一每 1～5 分鐘執行之安裝型定時補償觸發器（`CMD-H1`）**。
4. **受限私密 Google 試算表與試算表外「`ScriptProperties` 熱層 ＋ 私密 Drive 封存溢位層」雙層權威儲存**：
   - **私密試算表**：共用層級嚴格鎖定為 **「受限（Restricted）」**（停用「知道連結的任何人」檢視或匯出），僅 GAS 系統權威帳號（Owner）與明確列入共用清單之會務幹部 Google 帳號（Editor）可存取；包含四張核心分頁：`Activities`（活動設定）、`Members`（會員名冊）、`Registrations`（報名與投保明細）、`Notifications`（收款通知稽核紀錄）。
   - **試算表外伺服器私密權威儲存架構（強制容量硬上限 ＋ 每會員單一常駐熱鍵 ＋ 每會員有界冷檔單步原子指標切換，徹底消除後刪熱鍵競態與整檔無限膨脹）**：
     1. **嚴格低於上限之准入檢查與欄位長度硬界限（Strict `<` Admission Guards & Enforced Field Length Caps）**：
        - **新會員建檔准入與預留槽位（`MAX_REGISTERED_MEMBERS = 300`）**：`MEM-T0` 核准尚未建檔之**新** `member_id` 前，強制檢查當下已核准會員數（即 `BIND_REG:*` 鍵數）**嚴格小於 `300`（`existing_member_count < 300`）**，通過後即於同鎖預建該會員之初始 `BIND_REG:<member_id>`（`status: "REVOKED", bind_epoch: 0`）佔位（故後續 `MEM-T1`／`MEM-T2` 僅更新既有鍵、絕不新增第 `301` 鍵；當 `existing_member_count >= 300` 時，第 `301` 名新會員一律 Fail-Closed 拒絕核准，既有 `300` 人內之資料更新則正常允許）。
        - **單會員配碼准入（`MAX_CONSUMED_CODES_PER_MEMBER = 4,096`）**：`MEM-T0`／`MEM-T2`／`MEM-T3` 配發或預置新碼前，強制檢查該會員既有已消費加當代在途碼數 **`cold_count + hot_consumed_hashes.length + (epoch_code_hash != "" ? 1 : 0) < 4096`**（已達 `4,096` 時第 `4,097` 次發碼 Fail-Closed 拒絕）。
        - **在途指令預誌上限與列舉正規化（`MAX_INFLIGHT_CLAIMS = 50`）**：`CMD-C1a` 建立新 `CMD_CLAIM:<table_row_key>` 前（先跑步驟 0 排空殘留預誌），強制檢查現有 `CMD_CLAIM:*` 鍵數**嚴格小於 `50`（`existing_claim_count < 50`）**（達 `50` 則當輪暫不認領）；且寫入預誌之 `cmd_value` 僅允許 5 種合法指令列舉或固定標記 `"__INVALID__"`（**嚴格 `<= 18` UTF-8 Bytes**，即使幹部誤貼超長字串亦僅於記憶體內供 `FindReplaceRequest` 匹配認領而絕不寫入超長預誌）。
        - **禁跳脫字元集、欄位長度硬界限與序列化後位元組斷言（超限或含非法字元一律 Fail-Closed 拒絕）**：為徹底消除 `JSON.stringify` 對 `"`、`\` 或控制字元之跳脫膨脹，所有寫入 `ScriptProperties` JSON 值之字串欄位均強制限制於**零 JSON 跳脫字元集**：`member_id` 與 `activity_id` 去空白後非空、禁含 `:` 與控制字元且 **UTF-8 長度 `<= 32` Bytes**；`status` 僅限 `"ACTIVE" | "REVOKED"`（最長 `7` B）；`active_line_sub` 僅限空字串 `""` 或 **`^[A-Za-z0-9._-]{1,64}$`**（最長 `64` ASCII B，零跳脫）；`active_bound_at` 僅限空字串 `""` 或固定 UTC ISO-8601 **`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`**（固定 `24` ASCII B，零跳脫）；`active_bound_ms` 為 `0..9,999,999,999,999`（`<= 13` 位整數）；`bind_epoch`、`pre_epoch`、`cold_ver`、`seq_no` 為 `0..999,999,999`（`<= 9` 位整數）；`cold_file_id` 僅限空字串 `""` 或 **`^[A-Za-z0-9_-]{1,64}$`**（最長 `64` ASCII B，零跳脫）；`cold_count` 為 `0..4096`（`<= 4` 位整數）；`claim_uuid` 僅限標準小寫 UUID **`^[0-9a-f-]{36}$`**（`36` ASCII B）；**所有 SHA-256 雜湊欄位（`epoch_code_hash`、`hot_consumed_hashes` 各元素、`cold_sha256`）僅限空字串 `""` 或標準 Base64 `^[A-Za-z0-9+/]{43}=$`（固定 `44` ASCII B，`/` 於 `JSON.stringify` 不跳脫）**；且寫入前強制執行序列化後位元組斷言（`BIND_REG` 之 `UTF8_BYTES(key) + UTF8_BYTES(json) <= 705`、`CMD_CLAIM` `<= 182`）；5 項系統設定與密鑰鍵（`SPREADSHEET_ID`、`LINE_LOGIN_CHANNEL_ID`、`LINE_MESSAGING_CHANNEL_ACCESS_TOKEN`、`BIND_HMAC_SECRET`、`APP_BUILD_VERSION`）鍵名加值總長強制 **`<= 4,096` UTF-8 Bytes**；
     2. **每會員唯一常駐熱鍵 `BIND_REG:<member_id>` 之精確位元組上界證明（鍵 `<= 41` B ＋ 值 `<= 664` B ＝ 單筆 `<= 705` UTF-8 Bytes，最壞總量 `224,696` UTF-8 Bytes `< 500 KB`）**：每位會員於 `ScriptProperties` **僅有唯一常駐鍵** `BIND_REG:<member_id>`（鍵名最長 `9 + 32 = 41` UTF-8 B），以 `JSON.stringify` 緊湊序列化固定 11 欄物件 `{"status":...,"active_line_sub":...,"active_bound_at":...,"active_bound_ms":...,"bind_epoch":...,"epoch_code_hash":...,"hot_consumed_hashes":[...],"cold_file_id":...,"cold_sha256":...,"cold_count":...,"cold_ver":...}`（`hot_consumed_hashes` 至多暫存 `4` 筆 `44`-B Base64 雜湊，第 `5` 筆觸發冷檔合併清空為 `[]`）。因全數欄位均無任何 JSON 跳脫字元，全部欄位同時取最大長度時：單筆 JSON 值精確為 **`664` UTF-8 Bytes**（遠低於單鍵 `9 KB` 上限），**單會員「鍵名＋值」嚴格 `<= 41 + 664 = 705` UTF-8 Bytes**；單筆 `CMD_CLAIM:<table_row_key>`（最長鍵名 `CMD_CLAIM:REG:<32B_act>:<9B_seq>` 為 `56` UTF-8 B，最長 JSON 值含 `"確認收款已繳"` 為 `126` UTF-8 B）合計嚴格 **`<= 56 + 126 = 182` UTF-8 Bytes**。因此在 `300` 名會員、`50` 筆在途預誌與 `4,096` B 系統密鑰全部同時達最長極限時，全域最壞總佔用精確為 **`300 × 705 + 50 × 182 + 4,096 = 211,500 + 9,100 + 4,096 = 224,696` UTF-8 Bytes（即使按 UTF-16 雙位元組計，取 `CMD_CLAIM` 最長 11 字元 `"__INVALID__"` 單筆 `350` B 與密鑰 `8,192` B，最壞總量亦僅 `300 × 1,410 + 50 × 350 + 8,192 = 448,692` Bytes），嚴格低於 `ScriptProperties` `500 KB`（`500,000` Bytes）總配額上限**，永不將 `BIND_REG` 逐出熱層，亦無獨立熱鍵需事後補刪；
     3. **按會員獨立有界私密 Drive 冷檔與單鍵原子切換（Bounded Per-Member Copy-on-Write Cold File，`<= 200 KB`、`O(1)` 讀寫與版本比對 GC）**：當單一會員累積第 `5` 筆已消費碼時，GAS 於全域鎖內僅讀取**該會員專屬**之舊冷檔（若有則先核對 `SHA-256 == cold_sha256`），合併 `hot_consumed_hashes` 寫入 **GAS 系統權威帳號個人雲端硬碟之全新版本私密檔** `member-consumed-<member_id>-v<cold_ver + 1>.json`（`DriveApp` 強制 `Access.PRIVATE`／`Permission.NONE`，不與任何幹部共用；因硬上限 `4,096` 筆，**單檔體積恆 `<= 200 KB`**，單次持鎖讀取、雜湊校驗與重寫皆為極小常數成本，絕不讀寫其他會員資料），隨即以**單次 `ScriptProperties.setProperty("BIND_REG:" + member_id, ...)` 同時原子更新 `(cold_file_id, cold_sha256, cold_ver + 1)` 並清空同鍵內之 `hot_consumed_hashes = []`**——**完全不存在「先切指標、後刪另一熱鍵」之兩步中斷視窗，故後續請求絕不可能發生舊清理程序誤刪較新熱層狀態之問題**。`CMD-H1` 步驟 0 於**持有全域排隊鎖期間**（保證當下無任何進行中之冷檔建立）執行孤兒冷檔清理時，僅移除檔名屬該會員但 **`file_id != BIND_REG:<member_id>.cold_file_id`** 之所有舊版或切換前中斷殘留檔；
     4. **跨層完整查核與儲存故障 Fail-Closed 保證**：任一會員之完整已消費碼集合定義為 `{ epoch_code_hash（當試算表三綁定欄已吻合 ACTIVE 時） } ∪ hot_consumed_hashes ∪ ColdFile(cold_file_id)`；**凡遇超硬上限、`ScriptProperties` 讀寫失敗、私密 Drive 冷檔讀取／寫入異常或 `cold_sha256` 校驗不符，系統一律 Fail-Closed 立即拒絕啟用配碼、拒絕線上綁定與拒絕授予未驗明之會員資格（回傳 `status = "error"` 並記錄告警）**；
     5. **指令預誌與系統密鑰鍵**：`CMD_CLAIM:<table_row_key>`（單筆 `< 300 Bytes`，隨 `CAS-CLEAR` 即時刪鍵）及設定密鑰鍵 `SPREADSHEET_ID`、`LINE_LOGIN_CHANNEL_ID`、`LINE_MESSAGING_CHANNEL_ACCESS_TOKEN`、`BIND_HMAC_SECRET`、`APP_BUILD_VERSION`。

---

## 二、LINE Webhook 去留裁定與跨網域通訊協定定案

### 2.1 本版明確排除 LINE Webhook 之技術依據與決定（Architectural Decision: Exclude LINE Webhook）

1. **GAS 平台物理限制**：LINE Messaging API Webhook 強制要求接收端讀取 HTTP Header `X-Line-Signature`，並以 Channel Secret 對原始請求本體（Raw Request Body）計算 `HMAC-SHA256` 驗簽；然而 **Google Apps Script `doPost(e)` 執行環境不暴露自訂 HTTP Request Headers**，無法在純 GAS 內直接讀取 `X-Line-Signature` 完成合規驗簽。若不驗簽直接開放 Webhook 寫入，任何知悉 `/exec` 網址者皆可偽造 Webhook 事件。
2. **業務需求零依賴**：對照已合併之 Gate 1 規格，本版已明確排除群組聊天室機器人與自動廣播（`OUT-04`），山友所有互動皆由 LIFF 網頁主動發起（`REQ-01` ～ `REQ-05`），收款確認則由 GAS 主動外呼 LINE Messaging Push API（`REQ-07`），**完全無須接收任何被動 LINE Webhook 事件**。
3. **定案結論**：**本版（v1）正式移除並停用 LINE Webhook**（LINE Developers Console 中 Messaging API Channel 之 `Use webhook` 設為關閉、不配置 Webhook URL，亦不引入額外雲端驗簽反向代理伺服器），徹底消除未驗簽入口面與不必要之外部元件。

### 2.2 前端 ↔ GAS Web App 跨網域通訊與防憑證外洩協定（CORS Simple Request & POST-Only Token Transport）

考量瀏覽器對 `https://script.google.com/macros/s/<DEPLOYMENT_ID>/exec`（及其 `302` 重導向至 `script.googleusercontent.com`）之跨來源資源共用（CORS）限制——**GAS Web App 不支援 `OPTIONS` Preflight 預檢請求**（凡自訂 `Authorization` Header 或 `Content-Type: application/json` 皆會觸發 `OPTIONS` 而遭瀏覽器阻斷）——本架構定案通訊規約如下：

1. **統一傳輸格式（CORS Simple Request）**：
   - 前端所有 API 呼叫統一採用 `fetch(GAS_EXEC_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(payload), redirect: "follow" })`（不帶任何自訂 HTTP Header，100% 不觸發 `OPTIONS` 預檢）。
   - GAS `doPost(e)` 解析 `e.postData.contents` 為 UTF-8 JSON，並統一以 `ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON)` 回傳結構化 JSON（`status: "success" | "error"`）。
2. **嚴禁 URL Query String 攜帶任何身分憑證（防 Bearer Token 外洩）**：
   - `doGet(e)` 僅允許無憑證之純公開健康檢查或委派執行同一持鎖 `public_query` 唯讀管線（同樣須取得 `LockService.getScriptLock()`、僅經 `Sheets.Spreadsheets.Values.get` 解析單格 `effective_snapshot_json` 並經同一白名單遮罩序列化器輸出）；**若 `doGet(e)` 偵測到 URL 查詢參數含有 `id_token`、`userId` 或 `line_sub`（無論真偽或空值），一律於鎖外立即拒絕並回傳 `status = "error"`**，強制所有含 `id_token` 之請求僅能置於 HTTPS 加密之 `POST` 本體傳輸，防止憑證殘留於瀏覽器歷史紀錄、Referrer 或代理日誌。
3. **公開查詢與四類需驗章操作之嚴格邊界（精確落實 `AC-02a`、`AC-04a`、`AC-04b`）**：
   - **公開查詢動作（`public_query`）**：專供未登入訪客（不傳入 `id_token` 欄位或傳入 `null`）讀取當期活動 10 項生效配置、4 項統計與公開遮罩名冊；**若請求中夾帶非空但無效／過期／偽造之 `id_token`（或空字串 `""`），絕不靜默降級為訪客，一律回傳 `status = "error"`**。
   - **四類強制驗章動作（`me_query` 本人綁定與報名狀態查詢、`bind_member` 首次會員綁定、`register` 報名送出、`report_last5` 末五碼回報）**：必須於 `POST` JSON 本體攜帶非空有效 `id_token`；凡未帶 `id_token`、傳入空字串 `""` 或驗章失敗者，8 種異常組合（4 動作 × 缺漏／無效）100% 於鎖外即刻攔截回傳 `status = "error"`，且**後端完全忽略請求內任何前端自稱之 `userId`／`line_sub` 欄位**。

---

## 三、信任邊界、硬性保護架構與個資隔離設計（Trust & Security Boundaries）

### 3.1 四層信任邊界劃分

| 邊界層級 | 涵蓋主體／元件 | 信任等級 | 架構強制控制措施 |
| :--- | :--- | :--- | :--- |
| **TB-1 不可信客戶端邊界** | 未登入訪客、手機 LINE LIFF 前端、一般瀏覽器、外部網路呼叫者 | **不可信（Untrusted）** | 1. 前端傳入之所有欄位（含餐飲、末五碼、投保欄位）皆視為不可信輸入，於 GAS 後端重新正規化與驗證；<br>2. 前端自傳 `userId` 一律丟棄，僅採信 GAS 向 `https://api.line.me/oauth2/v2.1/verify`（核驗 `client_id == LINE_LOGIN_CHANNEL_ID`、`iss == "https://access.line.me"`、未過期且 `sub` 非空）換回之權威 `line_sub`；<br>3. 所有 API 回應輸出前經白名單序列化器過濾，**永不輸出**真實全名、身分證字號、生日、聯絡手機、緊急聯絡人、`line_sub`、`bind_code`、`bind_sig` 或他人 `last5`。 |
| **TB-2 受限半信任幹部介面邊界** | 列入私密試算表「受限（Restricted）」共用清單之會務幹部 Google 帳號 | **受限信任（Authorized UI Editor, Non-Owner）** | 1. 具備檢視完整未遮罩報名與投保明細權限（供對帳與辦理旅平險）；<br>2. **非試算表擁有者**：受 Google Sheets 硬性範圍保護（`ProtectedRange`, `warningOnly: false`, `editors: [GAS System Authority]`）約束，技術上**無法修改任何系統權威欄、標題列或保護規則本身**，僅能於開放之輸入欄（`configured_*`）與指令欄（`admin_action`、`member_action`）操作；<br>3. 幹部於 UI 之任何改格在經 GAS 持鎖核驗寫入權威欄前，對外一律不生效（Fail-Closed）。 |
| **TB-3 系統最高權威執行邊界** | GAS 系統權威帳號（Web App 執行身分、雙安裝型觸發器、`ScriptProperties`、按會員獨立私密 Drive 有界冷檔、硬保護欄寫入權） | **系統權威（Trusted Core）** | 唯一持有 `ScriptProperties`（`BIND_REG:<member_id>`、`CMD_CLAIM:*`、密鑰）與按會員獨立有界（`<= 200 KB`）之私密 Drive 冷檔、唯一擁有試算表硬保護範圍寫入權、並以 `LockService.getScriptLock()` 統一序列化所有狀態轉移與跨儲存區自癒。 |
| **TB-4 外部受信雲端依賴邊界** | LINE OAuth2 Verify API、LINE Messaging Push API、Google Sheets / Drive Storage Engine | **外部權威服務（無保證子逾時、可直至腳本硬終止）** | `UrlFetchApp.fetch` **無自訂 `timeout` 參數且無 SLA 保證之子執行 HTTP 逾時上界**（任何外呼及後續 Sheets／Drive I/O 皆可能停滯直至撞上 GAS 單次執行硬性期限 `360` 秒被強制終止），所有外呼啟用 `muteHttpExceptions: true` 並包裹 `try/catch`；`id_token` 驗章置於鎖外，異常或終止皆零持鎖 Fail-Closed；Push API 拋出例外、HTTP `5xx` 或撞執行期限硬性中斷後，一律由同鎖 `catch` 或後續新執行緒（`CMD-H1`）依殘留 `SENDING` 收斂為 `UNKNOWN_LOCKED` 永久禁止重送。 |

### 3.2 試算表硬性範圍保護（Hard Range Protection）架構佈局

為確保幹部在新增活動列或新增會員列時，新列之權威欄亦自動受硬保護且標題列不可被改名或刪移，四張工作表於初始化時由 GAS 系統權威帳號透過 `Spreadsheets.batchUpdate` 設定以下永久硬保護範圍（`warningOnly: false`，`editors` 僅含 GAS 系統權威帳號）：

1. **`Activities`（活動設定表）**：
   - **第 1 列標題列全欄硬保護**（防止欄位改名或順序調動）；
   - **系統權威區無列數上限整欄硬保護**（`GridRange` 省略 `endRowIndex`，自動涵蓋所有既有列與未來新增列）：保護單格權威快照欄 `effective_snapshot_json`、10 項鏡像顯示欄 `effective_*` 及 `config_audit_result`；僅開放 10 項 `configured_*` 輸入欄供幹部編輯。
2. **`Members`（會員名冊表）**：
   - **第 1 列標題列全欄硬保護**；
   - **系統權威區無列數上限整欄硬保護**：保護單格個資權威快照欄 `effective_member_snapshot_json`、6 項鏡像顯示欄 `effective_*`、`effective_bind_code`、`line_sub`、`bound_at`、`bind_sig`、`cmd_epoch` 及 `member_audit_result`；僅開放 6 項個資 `configured_*`、`configured_bind_code` 與非嚴格下拉欄 `member_action`（`strict: false`，選項 `解除綁定`）供幹部編輯。
3. **`Registrations`（報名明細表）**：
   - **第 1 列標題列全欄硬保護**；
   - **除 `admin_action` 外之全表所有欄位無列數上限整欄硬保護**：保護 `activity_id`、`seq_no`、`line_sub`、投保個資與金額快照、`last5`（強制純文字格式 `@`）、`pay_status`、`notify_state`、`notify_retry_key`、`notified_at`、`cmd_epoch`、`admin_action_result`；幹部全表**唯一可編輯欄位僅有 `admin_action`**（`strict: false` 下拉選單，選項：`標記取消`、`遞補正取`、`確認收款已繳`、`重試收款通知`）。
   - *防刪列保護與預留空白列擴充機制*：因上述三表每一列均橫跨受硬保護之權威欄，Google 試算表平台自動阻擋非擁有者幹部執行整列刪除、跨保護欄插列或破壞欄位對齊之排序操作；為使幹部無須執行「插入新列」即可直接在 `Activities` 與 `Members` 尾端新增資料，初始化時由 GAS 擁有者預先配置充足空白資料列（如 `>= 500` 列），並由 `CMD-H1` 定時巡檢於剩餘空白列低於門檻（如 `< 100` 列）時以 GAS 擁有者權限自動於表尾補齊空白緩衝列。
4. **`Notifications`（收款通知稽核紀錄表）**：
   - **整張工作表（Whole-Sheet Protection）完全硬保護**：僅 GAS 系統權威帳號可附加寫入稽核紀錄，授權幹部為純唯讀檢視。

---

## 四、併發鎖定、快取一致性與跨儲存區原子收斂架構

本架構將 Gate 2 定義之狀態機與自癒協定落實為具體之執行管線與儲存引擎操作規則：

### 4.1 無保證子執行逾時下之鎖外驗章、不依賴等待上界之排隊鎖與執行期限中斷補償架構

Google Apps Script 原生 `UrlFetchApp.fetch(url, params)` **既無自訂 `timeout` 參數，亦無平台保證小於腳本總時限之固定 HTTP 逾時硬上界**——任何單次外部 HTTP 呼叫（連同後續之 `Sheets` 寫回或 `DriveApp` 操作）在極端網路停滯下**均可能一路阻塞至撞上 GAS 單次執行硬性期限（`360` 秒）並遭執行環境直接強制終止**。因此本架構**不宣稱、亦不依賴任何「`waitLock` 必能等過前筆外呼」或「剩餘秒數必能避免執行期限中斷」之時序假設**，完全以持久化狀態與跨行程補償維持 Gate 2 全部不變量：

1. **鎖外前置驗章（`0` 毫秒持鎖，徹底隔離外部驗章停滯）**：
   - `doPost` 收到請求後，JSON 解析、基本參數型別格式檢查，以及向 LINE `POST https://api.line.me/oauth2/v2.1/verify` 進行之網路驗章，**一律於呼叫 `LockService.getScriptLock().waitLock()` 之前完成**並以 `try/catch` 捕捉例外。即使 LINE 驗章端點無限停滯直至該請求撞上 GAS `360` 秒執行硬限遭終止，全程佔用全域鎖時間仍恆為 **`0` 毫秒**，不阻塞任何其他請求且不產生任何寫入（Fail-Closed）。
2. **不保證接手之盡力等鎖（Best-Effort `waitLock`）與逾時退讓語意**：
   - 所有涉及試算表權威欄、`ScriptProperties` 或私密 Drive 冷檔之讀寫均須先呼叫 `LockService.getScriptLock().waitLock(30000)`（嘗試等待 `30` 秒；**此 `30` 秒僅為單次請求願意等待之上限，不保證必能跨越前筆停滯至 `360` 秒之持鎖執行緒**）：
     - **前端 Web App API（`doPost`／`doGet`）等鎖逾時**：若前筆持鎖執行緒因外呼停滯導致 `30` 秒內未釋鎖，API 不執行任何寫入，直接 Fail-Closed 回傳忙碌錯誤（`status = "error"`）供前端於鎖釋放後重試。
     - **安裝型觸發器（`onEdit`／`CMD-H1`）等鎖逾時**：觸發器若 `30` 秒未取得鎖則立即無副作用退出（零寫入），未認領之格內指令或設定原封不動留在試算表內；待停滯之前筆執行緒最終返回或達 `360` 秒硬限終止並由 GAS 平台自動釋放 `LockService` 後，後續每 1～5 分鐘週期觸發之新 `CMD-H1` 行程即可取得鎖接續處理。
3. **鎖內外呼撞上執行期限（Execution Limit Hard Termination）之跨行程確定性補償**：
   - 批次巡檢（`CMD-H1`）雖以已耗時門檻（如僅於當次執行初期繼續認領新列）減少單輪累積過多工作，但**不以此作為不中斷保證**；任一筆收款通知（`NTF-T1`／`NTF-T5`）在完成第 1 階段原子落盤 `(pay_status = 已繳, notify_state = SENDING, notify_retry_key, cmd_epoch == pre_epoch)`（且 `CMD_CLAIM` 已持久化為 `CLAIMED`）後，無論於 **`UrlFetchApp.fetch` 停滯期間**或**外呼返回後、第 3 階段 `Sheets.Spreadsheets.batchUpdate` 提交完成前**撞上 GAS 執行期限硬性中斷：
     - (a) 若未中斷而於同行程捕捉到網路例外或 HTTP `5xx`：同鎖 `catch` 分支先重讀確認不覆寫 `取消`，立即以 `NTF-T4` 同批次原子寫入 `UNKNOWN_LOCKED`、`Notifications` 告警列與 `cmd_epoch = pre_epoch + 1`，再執行 `CAS-CLEAR`；
     - (b) **若撞上執行期限硬性中斷（同行程無法執行寫回與清格）**：GAS 終止該行程並自動釋放 `LockService`；下一個取得全域鎖之全新行程（後續週期啟動之 `CMD-H1` 步驟 0 或下一筆請求，**復原過程純屬本地試算表／屬性操作、無須再發任何外部 LINE HTTP 呼叫**）檢出殘留 `CMD_CLAIM (state == "CLAIMED")` 且 `row.cmd_epoch == pre_epoch`、`notify_state == SENDING`，即刻依 `NTF-T4` 將該列補償收斂為結果未明終態 **`UNKNOWN_LOCKED`**（寫入 `Notifications` 告警列、推進 `cmd_epoch = pre_epoch + 1` 並執行 `CAS-CLEAR`），全程 **`0` 次重送**，100% 維持 Gate 2 `INV-07` 與 `G02-004` 不變量。

### 4.2 `SpreadsheetApp` 與 Sheets API v4 快取一致性規則（Cache-Coherency Rule）

由於同一 GAS 執行緒內 `SpreadsheetApp` 具備行程內讀寫緩衝快取，而進階服務 `Sheets.Spreadsheets.*` 直接操作試算表遠端伺服器儲存層，架構強制規定：
1. 鎖內凡透過 `Sheets.Spreadsheets.batchUpdate` 執行原子寫入、單格 `FindReplaceRequest`（`CAS-CLAIM`、`CAS-CLEAR`、`CODE-CAS-CLEAR`）或保護範圍變更前，若有未刷出之 `SpreadsheetApp` 變更必須先呼叫 `SpreadsheetApp.flush()`；實作上**所有權威欄批次提交與純文字格式寫入統一優先透過 `Sheets.Spreadsheets.batchUpdate` 直接送交伺服器**。
2. **直讀伺服器最新值**：鎖內所有關鍵讀取（特別是進鎖首讀、以及 `FindReplaceRequest` 回傳 `occurrencesChanged == 0` 後重讀幹部剛改選之 `admin_action`、`member_action` 或新填之 `configured_bind_code`）**必須透過 `Sheets.Spreadsheets.Values.get`（`valueRenderOption: "FORMATTED_VALUE"`）直接向試算表伺服器讀取最新字串**，徹底杜絕讀到 `SpreadsheetApp` 舊快取，並天然確保前導零手機（`09...`）與前導零末五碼（`01234`）讀回恆為精確純文字字串。

### 4.3 Gate 2 核心原子與自癒機制之底層儲存映射

| Gate 2 協定／不變量 | 底層架構實作映射 | 故障／併發收斂保證 |
| :--- | :--- | :--- |
| **活動／名冊單格快照原子提交**（`effective_snapshot_json`、`effective_member_snapshot_json`、`ACT-H1`、`MEM-H1`） | 核驗通過後，先以單格寫入將完整欄位 JSON、`snapshot_version` 與 `sha256` 提交至權威快照格，再投影至鏡像顯示欄；所有 API 僅解析單格 JSON 快照。 | 單格字串寫入於儲存層不可分割，100% 排除 10 欄活動配置或 6 欄名冊個資出現新舊混合半成品；投影中斷由 `ACT-H1`／`MEM-H1` 自動重投影補齊。 |
| **指令格無盲目清格與預誌中斷鎖保護**（`CMD-C1`：`CAS-CLAIM` + `CAS_LOCK` + `CAS-CLEAR`） | 1. 寫入 `ScriptProperties` `CMD_CLAIM:<row_key> (PRE_CAS)`；<br>2. 單一原子 `Spreadsheets.batchUpdate` 同時執行單格 `FindReplaceRequest(cmd -> "⏳處理中#" + uuid)` 與單格臨時硬保護 `AddProtectedRangeRequest("CAS_LOCK:" + uuid")`；<br>3. 先持久化 `state = "CLAIMED"`（或 `occurrencesChanged == 0` 時先刪 `PRE_CAS`）**完成後**才呼叫 `DeleteProtectedRangeRequest` 解鎖；<br>4. 完成標記 `cmd_epoch = pre_epoch + 1` 與最終權威變更同批次 `batchUpdate` 提交後，再以 `FindReplaceRequest("⏳處理中#" + uuid -> "")` 清除權杖。 | `CAS_LOCK` 封死 `PRE_CAS` 崩潰期間幹部覆寫抹除證據之可能；解鎖後幹部併發改選任何指令（含重選同指令、且新 `onEdit` 漏發）均因不匹配唯一 UUID 權杖而保留於格內，由同鎖迴圈或 `CMD-H1` 接續執行。 |
| **名冊配碼條件式原子清碼**（`CODE-CAS-CLEAR`） | 清除已消費或格式不符之 `configured_bind_code` 時，僅針對讀得之特定非法／已消費原始字串 `raw_val` 執行單格 `FindReplaceRequest(find = raw_val, replacement = "", matchEntireCell: true)`。 | 合法未消費新碼與非法／已消費舊碼集合完全互斥，幹部併發填入之合法新碼必得 `occurrencesChanged == 0` 原封不動保留，絕不被誤清。 |
| **收款通知先佔位與結果未明永久鎖定**（`NTF-T1` ～ `NTF-T5`、`INV-07`） | 第 1 階段同批次原子寫入 `(pay_status = 已繳, notify_state = SENDING, notify_retry_key)`（保持 `cmd_epoch == pre_epoch`）；同鎖外呼 LINE Push（帶 `X-Line-Retry-Key`、`muteHttpExceptions: true` 與 `try/catch`，不假設子執行 HTTP 逾時上界）；第 3 階段同批次跨分頁原子寫入最終 `notify_state`、`Notifications` 紀錄列與 `cmd_epoch = pre_epoch + 1`。 | 同行程網路例外或 `5xx` 由同鎖 `catch` 即時轉入 `UNKNOWN_LOCKED`；若外呼或寫回前撞上 GAS `360s` 執行期限遭強制終止，鎖釋放後由後續新行程（`CMD-H1` 步驟 0）依殘留 `(CLAIMED, cmd_epoch == pre_epoch, SENDING)` 無外呼補償收斂為 `UNKNOWN_LOCKED`（`0` 次重送）。 |
| **觸發器漏發與中斷定時補償**（`CMD-H1`） | 每 1～5 分鐘由安裝型時間觸發器嘗試取得全域鎖（若前筆長停滯未釋鎖則當次退讓由後續週期接手）依序執行：(a) 復原殘留 `CMD_CLAIM:*`、清理孤兒 `CAS_LOCK:*` 及於鎖內清理 `file_id != BIND_REG:<member_id>.cold_file_id` 之未引用舊版／中斷殘留冷檔；(b) 執行 `ACT-H1` 與 `MEM-H1`；(c) 掃描認領所有非空未認領之 `admin_action`／`member_action` 及未審計之 `configured_*` 變更。 | 即使試算表漏發 `onEdit` 或前次執行撞上 `360s` 硬性期限中斷，待鎖釋放後仍由後續週期新行程確定性補完收斂。 |

---

## 五、本版架構範圍與非本版架構邊界（In-Scope vs. Out-of-Scope Architecture）

| 架構面向 | 本版（v1）定案實作範圍（In-Scope） | 本版明確排除架構（Out-of-Scope，嚴禁偷加） | 對應規格依據 |
| :--- | :--- | :--- | :--- |
| **前端與入口** | 單頁靜態 HTML/CSS/JS（公開 HTTPS 靜態託管）＋ LINE LIFF SDK v2（支援手機 LINE 內開啟與外部瀏覽器唯讀／LINE 登入） | 多頁面複雜前端框架後端渲染（SSR）、獨立幹部管理網頁後台、山友前端自助取消按鈕 | `REQ-01`、`OUT-03`、`OUT-04` |
| **LINE 整合** | 同 Provider 下之 LINE Login（LIFF `id_token` + 後端 `/oauth2/v2.1/verify` 驗章）＋ LINE Messaging API 單向主動 Push 收款確認通知（帶 `X-Line-Retry-Key`） | **LINE Inbound Webhook 接收端與外部驗簽反向代理伺服器**、LINE 群組聊天室機器人、行前排程廣播、LINE Pay 金流 | `REQ-02`、`REQ-07`、`OUT-01`、`OUT-04` |
| **後端運算與併發** | 單一 GAS 專案（Web App `doPost`/`doGet` ＋ 單一安裝型 `onEdit` ＋ 單一定時補償觸發器 `CMD-H1` ＋ `LockService.getScriptLock()` ＋ `Sheets` v4 進階服務） | 自建常駐雲端伺服器（AWS/GCP VM、Cloud Run、外部關聯式資料庫）、跨多場次同時 `Open` 並發路由、正取取消自動遞補背景引擎 | `REQ-03`、`REQ-06`、`OUT-02`、`OUT-03` |
| **資料儲存與金流** | 受限（Restricted）私密 Google 試算表（4 張分頁、GAS 擁有者硬保護權威欄、純文字前導零格式）＋ GAS `ScriptProperties`（每會員唯一常駐鍵 鍵+值 `<= 705B`、嚴格 `< 300` 新會員准入使最壞總量 `224,696B < 500KB`）＋ 按會員獨立有界（上限 `4,096` 碼 `<= 200KB`）之擁有者私密 Drive 冷檔（單鍵原子切換 + Base64 SHA-256 驗章） | 線上刷卡／虛擬帳號／銀行 API 自動銷帳、同一 LINE 帳號同場次攜伴多筆有效報名子表結構 | `REQ-04`、`REQ-05`、`REQ-06`、`OUT-01`、`OUT-05` |

---

## 六、環境隔離與資安合規部署原則（供 Gate 6–7 實作驗收遵循）

1. **測試與正式環境完全隔離**：Gate 6 開發測試與 Gate 7 實測驗收必須使用**獨立隔離之測試用私密 Google 試算表、獨立 GAS 部署版本與測試用 LINE Channel / LIFF 設定**，嚴禁連接或污染社團真實歷史名冊與正式帳務表。
2. **零密鑰與零真實個資入庫**：所有密鑰（`LINE_MESSAGING_CHANNEL_ACCESS_TOKEN`、`BIND_HMAC_SECRET`）與私密 `SPREADSHEET_ID` 僅能配置於工作樹外之 GAS `ScriptProperties`，不得硬編碼於 Git 儲存庫（前端僅允許公開之 `LIFF_ID` 與 GAS Web App `/exec` URL）；所有測試與審查證據一律採用合成測試資料或完整脫敏紀錄（`AGENTS.md` 第 4 節）。
3. **跨層版本可查證性**：前端靜態頁內嵌 `FRONTEND_BUILD_SHA`、GAS 回應附帶 `backend_version`（對應 Git SHA 與 GAS 部署版本號），確保 Gate 7 每一筆手機截圖、API 回應與試算表狀態快照皆可精確追溯至同一受審版本。
