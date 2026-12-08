# Gate 4 — 前端、GAS 後端模組／觸發器與試算表各分頁職責與個資隔離規格（Module Responsibilities & Data Isolation）

> **目前專案狀態聲明**：本文件依據已合併入 `main` 之 Gate 1 需求規格（`docs/01-requirements.md`）、Gate 2 領域狀態機定義（`docs/02-definitions.md`）與 Gate 3 最小可行架構（`docs/03-architecture.md`），逐一釐清靜態前端各模組、Google Apps Script（GAS）各模組／安裝型觸發器、私密 Google 試算表四張分頁及試算表外私密儲存層之單一職責（Single Responsibility）、跨模組資料流向與敏感個資隔離邊界。**截至本文件提交時，僅 Gate 0 至 Gate 3 已合併；Gate 4 審查中，Gate 5（介面與欄位合約）至 Gate 7（實測驗收）以及所有前端、LINE LIFF、GAS 程式碼與私密試算表均屬「待實作／未驗收」狀態**，未撰寫任何應用程式碼或部署設定，亦未引用 `archive/unverified-prototype-359d46f/` 封存原型作為依據。

---

## 一、全系統模組分層與單向個資流向總覽

本系統嚴格劃分為**「不可信前端展示與輸入層（`FE-01` ～ `FE-05`）」**、**「GAS 系統權威後端與安裝型觸發器層（`GAS-01` ～ `GAS-10`）」**與**「受限私密資料儲存層（`TAB-01` ～ `TAB-04`、`STORE-01` ～ `STORE-02`）」**。敏感投保個資（真實全名、聯絡手機、身分證字號、出生年月日、緊急聯絡人與電話）、`line_sub`、私密 `bind_code` 與他人匯款末五碼（`last5`）均受**單向寫入與模組級白名單閘門（`GAS-09`）**硬性隔離：

```mermaid
flowchart LR
    subgraph FE["靜態前端模組群（TB-1 不可信客戶端）"]
        FE01["FE-01 啟動與 LIFF 憑證模組"]
        FE02["FE-02 CORS Simple POST 通訊代理"]
        FE03["FE-03 活動配置、統計與遮罩名冊檢視"]
        FE04["FE-04 會員綁定與本人摘要模組"]
        FE05["FE-05 報名表單與前導零末五碼模組"]
    end

    subgraph GAS["GAS 系統權威模組群（TB-3 試算表擁有者身分執行）"]
        GAS01["GAS-01 HTTP 入口與動作路由<br/>(doPost / doGet)"]
        GAS02["GAS-02 鎖外 LINE id_token 驗章器"]
        GAS03["GAS-03 全域排隊鎖與 Sheets v4 原子讀寫協調器"]
        GAS04["GAS-04 指令 CAS 消費、崩潰復原與雙安裝型觸發器<br/>(onSpreadsheetEditInstalled / onCompensationTick)"]
        GAS05["GAS-05 活動設定核驗與當期快照服務"]
        GAS06["GAS-06 會員名冊核驗、雙層註冊表與綁定服務"]
        GAS07["GAS-07 報名交易、FIFO 候補與末五碼服務"]
        GAS08["GAS-08 至多一次收款推播與稽核服務"]
        GAS09["GAS-09 白名單輸出脫敏與姓名遮罩閘門<br/>【唯一對外 HTTP 回應建構器】"]
        GAS10["GAS-10 試算表初始化與硬保護佈署器<br/>【僅擁有者維護執行，禁對外暴露】"]
    end

    subgraph DATA["受限私密儲存層（GAS 擁有者硬保護 + 試算表外私密區）"]
        TAB01["TAB-01 Activities 分頁"]
        TAB02["TAB-02 Members 分頁"]
        TAB03["TAB-03 Registrations 分頁"]
        TAB04["TAB-04 Notifications 分頁"]
        ST01["STORE-01 ScriptProperties 熱層"]
        ST02["STORE-02 擁有者私密 Drive 有界冷檔"]
    end

    FE01 --> FE02
    FE03 & FE04 & FE05 --> FE02
    FE02 -->|HTTPS POST text/plain JSON| GAS01
    GAS01 -->|四類需驗章動作鎖外驗章| GAS02
    GAS01 --> GAS03
    GAS04 --> GAS03
    GAS03 --> GAS05 & GAS06 & GAS07 & GAS08
    GAS05 <--> TAB01
    GAS05 -.->|鎖內唯讀查詢同場次有效正取人數| GAS07
    GAS06 <--> TAB02 & ST01 & ST02
    GAS06 -.->|僅鎖內報名寫入時單向提供名冊投保快照| GAS07
    GAS07 <--> TAB03
    GAS08 --> TAB03 & TAB04
    GAS05 & GAS06 & GAS07 -->|僅傳遞內部資料至白名單閘門| GAS09
    GAS09 -->|僅輸出遮罩名冊、公開統計與本人非敏感摘要| GAS01
    GAS10 -.->|初始化標題/整欄硬保護/觸發器去重| DATA
```

---

## 二、靜態前端模組職責與邊界（`FE-01` ～ `FE-05`）

前端部署於公開 HTTPS 純靜態託管（Vercel Static），屬 **`TB-1` 不可信客戶端邊界**。前端所有欄位檢核僅作使用者體驗輔助，絕不作為安全或容量依據；前端記憶體與本地儲存（`localStorage`／`sessionStorage`）**嚴禁持久化快取任何投保個資或 `bind_code`**：

| 模組代號與名稱 | 單一職責（Single Responsibility） | 允許輸入／讀取資料 | 對外輸出與嚴格禁止事項（Isolation Rules） | 對應需求 |
| :--- | :--- | :--- | :--- | :--- |
| **`FE-01` 啟動、環境組態與 LIFF 憑證模組** | 管理公開組態常數（`LIFF_ID`、`GAS_EXEC_URL`、`FRONTEND_BUILD_SHA`），初始化 LINE LIFF SDK v2，區分「LINE 內建瀏覽器」與「外部瀏覽器」模式並管理登入／重登引導。 | 公開常數、`liff.isInClient()`、`liff.isLoggedIn()`、`liff.getIDToken()`。 | 1. **未登入免強制跳轉**：外部瀏覽器未登入時，首屏先以 `public_query`（不帶 `id_token`）載入公開活動與遮罩名冊（`REQ-01`、`AC-04a`），使用者點擊綁定／報名／回報末五碼時才觸發 `liff.login()`；<br>2. **公開查詢與本人查詢分離**：即使瀏覽器殘留過期 LIFF Session，`public_query` 恆不攜帶 `id_token` 確保公開畫面正常顯示；當 `id_token` 非空時另呼 `me_query`，若後端回傳憑證過期／無效錯誤則明確提示重新登入；<br>3. **嚴禁**讀取 `liff.getProfile().userId` 傳給後端充當身分依據（`AC-02a`）。 | `REQ-01`、`REQ-02` |
| **`FE-02` CORS Simple POST 通訊代理模組** | 封裝對 `GAS_EXEC_URL` 之跨網域請求、防連點按鈕鎖定與統一錯誤訊息呈現。 | 各前端模組組裝之請求物件 `{ action, ... }`。 | 1. 統一發送 `HTTPS POST`（`Content-Type: text/plain;charset=utf-8`、`redirect: "follow"`，無自訂 HTTP Header 以免觸發 GAS 不支援之 `OPTIONS` 預檢）；<br>2. **嚴禁**將 `id_token`、姓名、手機或任何個資附加於 URL Query String；<br>3. 請求在途期間鎖定送出按鈕防誤觸重送，收到 `status = "error"` 時原樣呈現安全業務錯誤提示，絕不假造樂觀成功狀態。 | `REQ-01` ～ `REQ-05` |
| **`FE-03` 活動配置、統計與公開遮罩名冊展示模組** | 渲染當期活動 10 項生效資訊、4 項即時名額／葷素統計、活動 `Open`/`Closed` 狀態橫幅與 5 欄公開遮罩名冊。 | 後端 `public_query` 或 `me_query` 回傳之 `activity`、`stats`、`participants[]`。 | 1. 忠實呈現 `activity` 全部 10 項欄位與 `stats` 4 項統計（有效正取、候補、正取葷食、正取素食）；<br>2. `participants[]` 表格固定僅渲染 5 欄（序號、遮罩姓名、身分、餐飲、繳費狀態）；<br>3. 當 `activity.status == "Closed"` 或查無活動錯誤時，強制停用報名表單與末五碼表單並顯示「已截止報名」或無活動提示（`AC-01b`）。 | `REQ-01`、`REQ-04` |
| **`FE-04` 會員首次綁定與本人摘要展示模組** | 呈現已驗章使用者之當下會員身分（`會員`／`非會員` 與適用金額）、本人當期報名摘要，並向未綁定者提供首次綁定表單。 | 後端 `me_query` 回傳之 `me` 摘要；使用者當次手填之 `{ name, phone, bind_code }`。 | 1. 僅於使用者已攜有效 `id_token` 且 `me.is_member == false` 時開放首次綁定表單（送出 `action: "bind_member"`）；<br>2. 送出綁定請求後立即清空畫面與記憶體中之 `bind_code` 輸入值；<br>3. 本人摘要僅顯示遮罩姓名、身分、餐飲、應繳金額、`pay_status` 與本人已回報之 5 碼 `last5`，**絕不顯示或回填任何名冊投保個資**（`AC-02c`、`AC-04b`）。 | `REQ-02`、`REQ-04` |
| **`FE-05` 單筆報名表單與前導零末五碼回報模組** | 依 `會員`／`非會員` 身分動態呈現報名必填欄位，並對正取未銷帳本人提供 5 碼純文字末五碼回報／更正表單。 | `me` 狀態、使用者當次手填之餐飲／非會員 5 項投保欄位／5 碼 `last5` 字串。 | 1. **報名表單啟用條件**：僅當 `activity.status == "Open"` 且使用者已登入且當下無非 `取消` 報名紀錄（若僅有歷史 `取消` 紀錄則重新開放報名，`AC-03c(2)`）；<br>2. **會員／非會員表單隔離**：已綁定 `會員` 僅顯示餐飲選項（`葷`／`素`），不要求亦不顯示投保個資；`非會員` 顯示姓名、餐飲與投保欄位，送出成功後立即清空 DOM 內之投保輸入欄位；<br>3. **前導零末五碼保護**：末五碼輸入框強制採文字型別（`type="text"`、`inputmode="numeric"`、前端格式檢核 `^[0-9]{5}$`），**嚴禁轉型為 `Number` 或 `parseInt`** 以完整保留 `"01234"`、`"00508"` 前導零，且僅於 `activity.status == "Open"` 且本人目標列 `pay_status IN {"未繳", "對帳中"}` 時開放；<br>4. **嚴禁提供前端自助取消按鈕**（`OUT-03`）。 | `REQ-03`、`REQ-05`、`OUT-03` |

---

## 三、GAS 後端模組與雙安裝型觸發器職責（`GAS-01` ～ `GAS-10`）

所有 GAS 模組與安裝型觸發器均以 **GAS 系統權威帳號（試算表擁有者，`TB-3`）** 單一身分執行。為杜絕模組間越權存取或意外洩漏敏感欄位，各模組嚴格遵守以下職責邊界與呼叫順序：

### 3.1 各模組單一職責與輸出入隔離表

| 模組代號與名稱 | 執行時機（鎖外／鎖內） | 單一職責與核心規則 | 讀寫儲存目標 | 個資與權限隔離保證 |
| :--- | :---: | :--- | :--- | :--- |
| **`GAS-01` Web App HTTP 入口與動作路由**（`doPost` / `doGet`） | **鎖外入口 → 委派鎖內 → 鎖外輸出** | 1. `doGet` 嚴格攔截任何含 `id_token`、`userId`、`line_sub` 或寫入參數之 URL 請求（直接回 `status = "error"`），僅允許無憑證健康檢查或委派 `public_query`；<br>2. `doPost` 解析 UTF-8 JSON，**強制剝除並忽略任何前端傳入之 `userId`、`line_sub`、`role`、`price`**；<br>3. `public_query` 若夾帶非 `null`/`undefined` 之 `id_token`（含空字串或無效值）立即回 `status = "error"` 不降級；4 類需驗章動作（`me_query`、`bind_member`、`register`、`report_last5`）先交 `GAS-02` 驗章，通過後才進入 `GAS-03`；<br>4. 捕捉所有未預期例外，統一轉為不含內部堆疊、不含 `SPREADSHEET_ID` 或密鑰之安全錯誤 JSON（`AC-01b(2)`）。 | 無直接儲存存取（僅呼叫 `GAS-02`、`GAS-03`、`GAS-09`） | **所有對外回應必須 100% 經由 `GAS-09` 建構**，`GAS-01` 禁止直接序列化任何業務模組內部物件。 |
| **`GAS-02` 鎖外 LINE `id_token` 驗章器** | **嚴格鎖外**（`waitLock` 前） | 讀取 `STORE-01` 之 `LINE_LOGIN_CHANNEL_ID`，以 `UrlFetchApp.fetch`（`muteHttpExceptions: true`、`try/catch`）呼叫 `POST https://api.line.me/oauth2/v2.1/verify`；核驗 HTTP `200`、`iss == "https://access.line.me"`、`aud == LINE_LOGIN_CHANNEL_ID`、憑證未過期，且回傳 `sub` 符合零跳脫字元集 **`^[A-Za-z0-9._-]{1,64}$`**。 | 唯讀 `STORE-01`（僅 `LINE_LOGIN_CHANNEL_ID`） | 缺漏、空字串、過期、偽造、網路異常或 `sub` 格式不符一律於鎖外 Fail-Closed 拒絕（`0` ms 持鎖，`AC-02a`）。 |
| **`GAS-03` 全域排隊鎖與 Sheets v4 原子讀寫協調器** | **鎖管理與鎖內底層 I/O** | 1. 統一管理 `LockService.getScriptLock().waitLock(30000)` 取得與 `finally` 釋放（逾時零寫入 Fail-Closed）；<br>2. 封裝快取一致性 I/O：所有關鍵讀取統一走 `Sheets.Spreadsheets.Values.get`（`FORMATTED_VALUE` 直讀最新純文字格值，繞過 `SpreadsheetApp` 舊快取），所有權威寫入、純文字 `@` 格式指定、單格 `FindReplaceRequest` CAS 與臨時 `CAS_LOCK` 保護統一走單一原子 `Sheets.Spreadsheets.batchUpdate`；<br>3. **進鎖步驟 0 強制鉤子**：持鎖後執行業務邏輯前，必先觸發 `GAS-04` 完成在途 `CMD_CLAIM`／`CAS_LOCK` 崩潰復原及目標表之 `ACT-H1`／`MEM-H1` 自癒對齊。 | `LockService`、`Sheets` v4 API | 禁止業務模組繞過 `GAS-03` 在鎖外讀寫試算表或使用盲目 `Range.setValue("")` 清除共用格。 |
| **`GAS-04` 指令 CAS 消費、崩潰復原與雙安裝型觸發器引擎** | **觸發器入口 → 鎖內執行** | 1. 承載**唯一安裝型編輯觸發函式 `onSpreadsheetEditInstalled(e)`** 與**唯一每 1～5 分鐘定時補償觸發函式 `onCompensationTick()`**（**嚴禁命名為簡單觸發器 `onEdit`**，徹底杜絕簡單觸發器權限不足與雙重觸發）；<br>2. 實作 Gate 2/3 之 `CMD-C1a`（新增認領前檢查現有在途預誌數 `< 50` 准入［允許總數最多 `50` 筆］、指令正規化為 5 列舉或 `"__INVALID__"`、`PRE_CAS` + 同批次 `[FindReplaceRequest, AddProtectedRangeRequest("CAS_LOCK:" + uuid)]`、持久化 `CLAIMED` 後解鎖）、`CMD-C1b`（委派 `GAS-05`～`GAS-08` 並確保 `cmd_epoch = pre_epoch + 1` 與最終權威欄位同批次提交）、`CMD-C1c`（唯一權杖 `CAS-CLEAR`，回傳 `0` 時同鎖迴圈接續認領）；<br>3. `CMD-H1` 巡檢：步驟 0 復原殘留 `CMD_CLAIM`（含撞 `360s` 硬限殘留之 `(CLAIMED, pre_epoch, SENDING)` 轉交 `GAS-08` 無外呼收斂為 `UNKNOWN_LOCKED`）與孤兒 `CAS_LOCK`、清理 `file_id != cold_file_id` 之孤兒冷檔、執行 `ACT-H1`／`MEM-H1`、掃描未認領 `admin_action`／`member_action` 與未審計 `configured_*`，並於 `TAB-01`／`TAB-02` 空白緩衝列 `< 100` 時自動擴充空白列。 | `STORE-01`（`CMD_CLAIM:*`）、`STORE-02`（孤兒冷檔 GC）、`TAB-01` ～ `TAB-04` | 純後台內部執行，不對任何外部 HTTP 呼叫者回傳試算表內容。 |
| **`GAS-05` 活動設定核驗與當期快照查詢服務** | **嚴格鎖內** | 1. 執行 `VALID_ACTIVITY_CONFIG` 五條件全有全無整筆核驗（含 `activity_id` 非空禁 `:` 且 `<= 32` UTF-8 B、核准後不可改碼、單一 `Open` `INV-01`、並向 `GAS-07` 查詢同場次有效正取人數核驗 `configured_max_people >= max(1, 有效正取人數)` `INV-02`）；<br>2. 核准時先以單格寫入提交 `effective_snapshot_json`（含 10 項生效值、`snapshot_version`、`sha256`），再投影至 10 項 `effective_*` 顯示欄與 `config_audit_result`（拒絕時整筆保留原快照；投影中斷由 `ACT-H1` 自癒補齊）；<br>3. 對內提供當期活動查詢（**100% 僅解析 `effective_snapshot_json`**：唯一 `Open` → 否則最後一列 `Closed` → 否則拋出無當期活動業務錯誤）。 | `TAB-01 Activities`（唯讀 `configured_*`，獨佔寫入權威區）；經 `GAS-07` 唯讀取得有效正取計數 | `TAB-01` 不含任何山友個資；嚴格唯讀 `configured_*` 絕不反向改寫幹部輸入欄。 |
| **`GAS-06` 會員名冊核驗、雙層權威註冊表與綁定／解綁服務** | **嚴格鎖內** | 1. 獨佔管理 `STORE-01` `BIND_REG:<member_id>`（新增會員前檢查現有已建檔數 `< 300` 方准預建槽位［允許總數最多 `300` 名會員］、單筆鍵+值 `<= 705` UTF-8 B 斷言、發新碼前檢查該會員既有已消費加當代在途碼數 `< 4,096` 方准配發［每會員允許總數最多 `4,096` 筆配碼］）與 `STORE-02` 每會員獨立有界私密 Drive 冷檔（`<= 200 KB`、第 5 筆熱雜湊觸發新檔建立與單次 `setProperty` 原子切換指標並清熱陣列、Base64 `cold_sha256` 驗章，任何儲存／驗章異常一律 Fail-Closed）；<br>2. 實作 `MEM-H1`（6 欄鏡像自癒、未完成 `MEM-T1` 回滾清殘留三欄保原碼、已完成三欄之 `CODE-CAS-CLEAR` 清舊碼、已撤銷未綁定列之合法未消費 `configured_bind_code` 自動對齊至 `effective_bind_code`）；<br>3. 實作 `MEM-T0`（單格 `effective_member_snapshot_json` 提交 + 鏡像）、`MEM-T1`（正規化手機 `^09[0-9]{8}$` + 去空白姓名 + `effective_bind_code` `^[A-Za-z0-9]{6,}$` 完全相符且 `0` 列已綁 `caller_sub` → `ACTIVE` + 三欄與 `bind_sig` + `CODE-CAS-CLEAR`）、`MEM-T2`（`REVOKED` + `CODE-CAS-CLEAR` + 單一 `batchUpdate` 同步清三欄、設 `effective_bind_code` 與推進 `cmd_epoch = pre_epoch + 1`）、`MEM-T3`（預置新碼保留／舊碼與非法碼 `CODE-CAS-CLEAR`）、`MEM-S1` 與 `VALID_MEMBER_BINDING`。 | `TAB-02 Members`、`STORE-01`（`BIND_REG:*`、`BIND_HMAC_SECRET`）、`STORE-02` | **投保個資嚴格封裝**：名冊 5 項投保個資僅透過內部專用介面在 **`GAS-07` 執行鎖內社員報名寫入 `TAB-03` 時單向讀取**；對 `me_query` 僅回傳 `{ is_member, raw_name_for_masking }`（交 `GAS-09` 遮罩後即銷毀，永不傳出手機、身分證、生日、緊急聯絡人或 `bind_code`）。 |
| **`GAS-07` 報名交易、FIFO 候補遞補與末五碼服務** | **嚴格鎖內** | 1. 實作 `REG-T1`／`REG-T2`（限 `Open`、同場次無非 `取消` 舊列 `INV-05`、名冊異常列 Fail-Closed `REG-X9`、**社員強制忽略請求內任何自填個資並 100% 僅自 `GAS-06` 取齊 5 項核准個資［缺任一欄即拒絕，`AC-03a(3)`］**／非會員自請求驗齊 5 項個資與正規化手機、指派單調不重用 `seq_no`、依 `有效正取 < effective_max_people && 候補 == 0` 判 `未繳` 否則 `候補` `INV-02`/`INV-03`、以純文字 `@` 原子附加整列快照）；<br>2. 實作 `REG-T3`／`REG-T4`（限 `Open`、嚴格定位 `caller_sub` 本人非 `取消` 目標列且 `pay_status IN {未繳, 對帳中}`、`last5` 符合 `^[0-9]{5}$` 以純文字 `@` 原子寫入並設 `對帳中`）；<br>3. 實作 `REG-T5`（`遞補正取`：鎖內同時核驗容量 `+1 <= effective_max_people` 與最小 `seq_no` `候補` `INV-04`，同批次提交 `未繳` 與 `cmd_epoch`）、`REG-T6`／`REG-T7`（先核驗資格後委派 `GAS-08` 兩階段提交）、`REG-T8`（`標記取消` 單向終態，同批次收斂殘留 `SENDING` 與推進 `cmd_epoch`）及 `REG-X1`～`REG-X9`；<br>4. 即時彙算 4 項統計並挑選公開名冊源清單與 `caller_sub` 本人單筆目標紀錄送交 `GAS-09`。 | `TAB-03 Registrations`（除 `admin_action` 經 `GAS-04` `CAS-CLEAR` 外，獨佔寫入全部權威欄） | **列級本人隔離**：讀取 `last5` 時，僅當 `row.line_sub === caller_sub` 之本人目標列才將 5 碼 `last5` 傳入本人摘要結構；公開清單源資料在進入 `GAS-09` 前即已剝離 `last5` 與 5 項投保欄位。 |
| **`GAS-08` 至多一次收款推播與通知稽核服務** | **嚴格鎖內** | 1. 獨佔讀取 `STORE-01` `LINE_MESSAGING_CHANNEL_ACCESS_TOKEN`，執行 `NTF-T1`～`NTF-T5` 與 `NTF-X1`～`NTF-X2`；<br>2. 第 1 階段以單一 `batchUpdate` 原子落盤 `(pay_status = 已繳, notify_state = SENDING, notify_retry_key)`（保持 `cmd_epoch == pre_epoch`）；<br>3. 第 2 階段於鎖內帶 `X-Line-Retry-Key: <notify_retry_key>` 呼叫 `POST https://api.line.me/v2/bot/message/push`（`muteHttpExceptions: true`、`try/catch`）；<br>4. 第 3 階段先重讀 `pay_status`（若異常失鎖已成 `取消` 絕不改回 `已繳`），再以跨分頁單一原子 `batchUpdate` 同步寫入 `TAB-03` 最終 `notify_state`（`200`/`409` → `SENT` + `notified_at`；`400`/`401`/`403`/`404` → `FAILED_RETRYABLE`；`5xx`/例外/崩潰復原 → `UNKNOWN_LOCKED`）、`admin_action_result`、`cmd_epoch = pre_epoch + 1` 及 `TAB-04 Notifications` 稽核紀錄列。 | `TAB-03`（通知欄與 `pay_status`/`cmd_epoch`）、`TAB-04 Notifications`、唯讀 `STORE-01` Access Token | **推播內容最小化與憑證不落盤**：推播訊息僅含活動名稱、報名序號／遮罩姓名、確認收款金額與已繳狀態，**嚴禁於 LINE 訊息夾帶身分證、生日、手機、緊急聯絡人或匯款末五碼**；`TAB-04` 稽核列嚴禁寫入 Access Token。 |
| **`GAS-09` 白名單輸出脫敏與姓名遮罩閘門** | **所有 HTTP 回應輸出前必經** | 1. **Unicode 字元級姓名遮罩器（`NameMasker`）**：以 Unicode Code Point 陣列（`Array.from(name.trim())`，防止罕用字 UTF-16 代理對遭切裂）執行遮罩——`1` 字轉 `"Ｏ"`、`2` 字轉 `c[0] + "Ｏ"`、`>= 3` 字轉 `c[0] + "Ｏ" + c.slice(2).join("")`；<br>2. **純白名單物件重建（Allowlist Projection）**：以全新空白物件逐欄拷貝允許輸出之純量欄位（頂層固定含 `status` 與 `backend_version`）——公開 `participants[]` 每筆嚴格僅含 `{ seq_no, masked_name, role, meal, pay_status }` 共 5 欄（且排除 `取消`）；`me_query` 除同步回傳上述已遮罩之 `{ activity, stats, participants }` 外，`me` 嚴格僅含 `{ is_member, masked_name, applicable_price, registration: null | { seq_no, role, meal, amount, pay_status, last5 } }`（未綁定且當期未報名者 `masked_name` 為 `""`）；<br>3. **結構化鍵名黑名單與欄位格式斷言（Schema Key & Mask Format Assertion，零誤殺活動文案）**：序列化前遞迴檢查回應 JSON 樹之所有物件**鍵名集合（Key Set）**完全不含任何禁止屬性鍵（`name`、`raw_name`、`phone`、`national_id`、`birthday`、`emergency_contact`、`line_sub`、`userId`、`bind_code`、`configured_bind_code`、`effective_bind_code`、`bind_sig`、`spreadsheet_id`、`cold_file_id`），且每個非空 `masked_name` 欄位之第 `0` 或第 `1` 個 Code Point 必為 `"Ｏ"`、`me.registration.last5` 僅能為 `""` 或屬於 `caller_sub` 本人之 `^[0-9]{5}$`（避免全文值掃描誤傷活動標題／說明文字，同時 100% 封死未遮罩欄位外流），違反即中止輸出並回傳通用安全錯誤。 | 純記憶體轉換（無儲存讀寫） | 全系統**唯一**允許產出 `doPost`/`doGet` 回應 JSON 之閘門，從結構上保證 `REQ-04`、`AC-02c`、`AC-04a`、`AC-04b` 零外洩。 |
| **`GAS-10` 試算表初始化與硬保護佈署器** | **僅部署／維護時由 GAS 擁有者手動執行** | 建立／校驗四張分頁標題列、無列數上限整欄硬保護範圍（`warningOnly: false, editors: [GAS 擁有者]`）、純文字 `@` 欄位格式、非嚴格下拉選單（`admin_action`、`member_action`）、`>= 500` 列初始空白緩衝列，並先清除舊觸發器後安裝唯一 `onSpreadsheetEditInstalled` 與唯一 `onCompensationTick` 觸發器。 | `TAB-01` ～ `TAB-04` 結構與保護設定、`ScriptApp` 觸發器清單 | **嚴禁註冊於 `GAS-01` Web App 路由**，外部網路請求永遠無法觸發結構重設或權限變更。 |

---

## 四、私密試算表各分頁與試算表外儲存區職責與權限矩陣

### 4.1 四張試算表分頁與兩處試算表外私密儲存職責表

| 儲存單元 | 單一業務職責 | 幹部可編輯區（`TB-2` 受限編輯） | GAS 獨佔硬保護權威區（`TB-3` 唯一寫入） | 讀取模組與對外可見性 |
| :--- | :--- | :--- | :--- | :--- |
| **`TAB-01 Activities`**<br>（活動設定分頁） | 管理各期活動之 10 項幹部設定草稿、單格核准生效快照與核驗審計結果。 | 10 項 `configured_*` 輸入欄（代碼、名稱、時間、地點、說明、名額上限、會員價、非會員價、匯款資訊、`Open/Closed`） | 第 1 列標題列、單格權威快照 `effective_snapshot_json`、10 項鏡像顯示欄 `effective_*`、`config_audit_result` | `GAS-05` 鎖內讀寫；僅當期活動（唯一 `Open` 或最後一列 `Closed`）之 `effective_snapshot_json` 10 項欄位經 `GAS-09` 對外公開，`Draft` 列完全隱藏。 |
| **`TAB-02 Members`**<br>（私密會員名冊分頁） | 維護社團會員投保基本資料、一次性私密綁定碼配發、LINE 綁定簽章狀態與解綁指令。 | 6 項個資 `configured_*`（會員編號、姓名、手機、身分證、生日、緊急聯絡人）、配碼輸入欄 `configured_bind_code`（GAS 僅能以 `CODE-CAS-CLEAR` 條件式清除已消費／非法值）、指令欄 `member_action`（`解除綁定`，GAS 僅以 `CMD-C1` CAS 操作） | 第 1 列標題列、單格個資快照 `effective_member_snapshot_json`、6 項鏡像欄 `effective_*`、`effective_bind_code`、`line_sub`、`bound_at`、`bind_sig`、`cmd_epoch`、`member_audit_result` | `GAS-06` 鎖內獨佔讀寫；授權幹部可於試算表檢視，**名冊內所有個資、`bind_code` 與 `line_sub` 100% 永不經任何 API 對外回傳**（僅本人查詢可得是否為會員與遮罩姓名）。 |
| **`TAB-03 Registrations`**<br>（報名與投保明細分頁） | 保存各場次每筆報名之單調序號、身分與金額快照、投保個資快照、前導零末五碼、權威繳費／候補／取消狀態、幹部管理指令與收款推播鎖定狀態。 | **全表僅 `admin_action` 單一指令欄**（`標記取消`、`遞補正取`、`確認收款已繳`、`重試收款通知`；GAS 僅以 `CMD-C1` CAS 操作） | 第 1 列標題列，以及除 `admin_action` 外之全表所有欄位（`activity_id`、`seq_no`、`line_sub`、姓名與投保個資快照、身分、餐飲、應繳金額、純文字 `last5`、`pay_status`、`notify_state`、`notify_retry_key`、`notified_at`、`cmd_epoch`、`admin_action_result`） | `GAS-07`、`GAS-08` 鎖內讀寫；授權幹部於試算表檢視未遮罩全表以對帳及投保；對外 API 僅輸出非 `取消` 列之 5 項遮罩公開欄位，且 `last5` 嚴格僅限本人 `me_query` 可見。 |
| **`TAB-04 Notifications`**<br>（收款通知稽核分頁） | 不可竄改地留存每次收款確認 LINE Push 嘗試之時間、目標報名序號、`notify_retry_key`、HTTP 狀態碼與結果（`SUCCESS` / `FAILED` / `UNKNOWN_LOCKED`）。 | **無（全表 `0` 可編輯欄）** | **整張工作表（Whole-Sheet Protection）完全硬保護**，僅 `GAS-08`（及步驟 0 復原）可於鎖內同批次附加寫入 | 僅授權幹部於私密試算表唯讀查閱告警與推播紀錄；**不對任何前端 API 暴露**。 |
| **`STORE-01 ScriptProperties`**<br>（伺服器私密熱層） | 儲存每會員唯一常駐綁定權威鍵 `BIND_REG:<member_id>`（單筆鍵+值 `<= 705` B；新增前檢查現有 `< 300` 准入，允許總數最多 `300` 名會員）、在途指令預誌 `CMD_CLAIM:<row_key>`（單筆鍵+值 `<= 182` B；新增前檢查現有 `< 50` 准入，允許總數最多 `50` 筆）與 5 項系統密鑰設定（合計 `<= 4,096` B）。 | **無（幹部完全不可見、不可存取）** | `GAS-02`（唯讀 Login Channel ID）、`GAS-04`（`CMD_CLAIM:*`）、`GAS-06`（`BIND_REG:*`、`BIND_HMAC_SECRET`）、`GAS-08`（唯讀 Messaging Access Token） | 100% 封閉於 GAS 伺服器內部，絕不輸出至試算表或任何 API。 |
| **`STORE-02 Private Drive Cold Files`**<br>（按會員有界私密冷檔） | 按會員獨立儲存溢位之歷史已消費綁定碼雜湊檔 `member-consumed-<member_id>-v<ver>.json`（新增配碼前檢查既有已消費加在途碼數 `< 4,096` 准入，每會員允許總數最多 `4,096` 筆配碼，`<= 200 KB`、`Access.PRIVATE`）。 | **無（不與任何幹部共用，完全不可見）** | `GAS-06`（單鍵原子切換新檔與 Base64 `cold_sha256` 驗章）、`GAS-04`（鎖內清理 `file_id != cold_file_id` 之孤兒舊檔） | 100% 封閉於 GAS 系統權威帳號個人雲端硬碟，絕不對外暴露。 |

---

## 五、敏感資料端對端隔離矩陣（Zero-Leakage Data Isolation Matrix）

為確保「投保個資、私密綁定憑證、他人匯款末五碼與公開查詢資料」在所有模組邊界均無死角，全系統強制執行以下欄位級可見性約束：

| 資料類別與具體欄位 | 未登入訪客（`public_query`） | 已驗證非會員／社員本人（`me_query`） | 已驗證另一位山友（跨帳號 `me_query`） | 授權會務幹部（私密試算表 UI） | LINE 收款通知訊息（`GAS-08` Push） |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **當期活動 10 項生效快照與 4 項統計** | ✅ 可見 | ✅ 可見 | ✅ 可見 | ✅ 可見（含 `Draft` 與設定欄） | 僅摘錄活動名稱 |
| **報名序號、身分、餐飲、`pay_status`**（非 `取消` 列） | ✅ 可見 | ✅ 可見（含本人最新 `取消` 狀態摘要） | ✅ 僅見非 `取消` 列之公開 5 欄 | ✅ 全表可見（含 `取消` 列） | 僅本人序號／已繳狀態 |
| **參加者真實全名** | ❌ **禁止**（僅見 `GAS-09` 遮罩姓名） | ❌ **禁止**（本人亦僅回傳遮罩姓名） | ❌ **禁止**（僅見遮罩姓名） | ✅ 於 `TAB-02`／`TAB-03` 可見 | ❌ **禁止**（僅用遮罩姓名／序號） |
| **投保敏感 4 欄**（手機、身分證、生日、緊急聯絡人） | ❌ **絕對禁止** | ❌ **絕對禁止**（單向入表永不回傳） | ❌ **絕對禁止** | ✅ 於 `TAB-02`／`TAB-03` 可見 | ❌ **絕對禁止** |
| **本人匯款帳號末五碼（5 碼純文字 `last5`）** | ❌ **絕對禁止** | ✅ **僅限 `row.line_sub == caller_sub` 本人可見** | ❌ **絕對禁止（嚴格隔離他人末五碼）** | ✅ 於 `TAB-03` 可見（供財務對帳） | ❌ **禁止** |
| **私密綁定碼（`configured_bind_code` / `effective_bind_code`）** | ❌ **絕對禁止** | ❌ **絕對禁止**（僅供單向比對不回傳） | ❌ **絕對禁止** | ✅ 於 `TAB-02` 配發檢視（綁定即清） | ❌ **絕對禁止** |
| **`line_sub`、`bind_sig`、`BIND_REG:*`、系統密鑰** | ❌ **絕對禁止** | ❌ **絕對禁止** | ❌ **絕對禁止** | `TAB-02`/`03` 唯讀見 `line_sub`；**密鑰與 `STORE-01`/`02` 完全不可見** | ❌ **絕對禁止**（僅作 Push `to` 標頭／參數） |

---

## 六、核心作業跨模組協作流程與 Gate 1–3 追溯對照

1. **公開開頁與本人狀態查詢流（`REQ-01`、`REQ-02`、`REQ-04`）**：
   - `FE-01` → `FE-02` 發送無憑證 `public_query` → `GAS-01`（確認未夾帶非空／空字串 `id_token`）→ `GAS-03`（取鎖 + 步驟 0 復原）→ `GAS-05`（讀 `TAB-01` `effective_snapshot_json`）+ `GAS-07`（讀 `TAB-03` 算 4 統計與非 `取消` 清單）→ `GAS-09`（白名單遮罩 5 欄）→ `FE-03` 渲染。
   - 若 `FE-01` 取得非空 `id_token` → `FE-02` 另發 `me_query` → `GAS-01` → `GAS-02`（鎖外驗章得 `caller_sub`）→ `GAS-03`（取鎖 + 步驟 0 `MEM-H1`）→ `GAS-05` + `GAS-06`（驗 `VALID_MEMBER_BINDING`）+ `GAS-07`（取公開清單與 `caller_sub` 本人目標紀錄含本人 `last5`）→ `GAS-09`（白名單遮罩 + 禁欄斷言）→ `FE-03` & `FE-04` 更新。
2. **首次會員綁定流（`REQ-02`、`MEM-T1`）**：
   - `FE-04` → `FE-02` 發送 `bind_member` → `GAS-01` → `GAS-02`（鎖外驗章）→ `GAS-03`（取鎖 + 步驟 0 `MEM-H1`）→ `GAS-06`（核對正規化手機、姓名、`effective_bind_code` 與雙層已消費雜湊，先寫 `STORE-01` `BIND_REG` `ACTIVE`，再寫 `TAB-02` 三綁定欄並清空 `effective_bind_code`，最後將雜湊併入熱緩衝／`STORE-02` 冷檔並執行 `CODE-CAS-CLEAR`）→ `GAS-09` 回傳成功（不含個資）。
3. **線上報名與前導零末五碼回報流（`REQ-03`、`REQ-05`、`REG-T1`～`REG-T4`）**：
   - 報名：`FE-05` → `FE-02` `register` → `GAS-01` → `GAS-02`（鎖外驗章）→ `GAS-03`（取鎖 + 步驟 0）→ `GAS-05`（確認 `Open` 與費用）+ `GAS-06`（確認社員／非會員；社員單向提供 `effective_member_snapshot_json` 5 項投保快照，異常列走 `REG-X9` 拒絕）+ `GAS-07`（防重 `INV-05`、判正候補 `INV-02`/`INV-03`、給 `seq_no`、純文字 `@` 原子寫入 `TAB-03`）→ `GAS-09` 回傳本人報名結果摘要（不含投保個資）。
   - 末五碼：`FE-05`（保留 5 字元純文字前導零）→ `FE-02` `report_last5` → `GAS-01` → `GAS-02` → `GAS-03` → `GAS-05`（確認 `Open`）+ `GAS-07`（核驗本人目標列為 `未繳`／`對帳中` 且 `^[0-9]{5}$`，純文字 `@` 原子寫入 `TAB-03` 並設 `對帳中`）→ `GAS-09` 回傳更新後本人摘要。
4. **幹部試算表設定、解綁、FIFO 遞補與至多一次收款推播流（`REQ-02`、`REQ-06`、`REQ-07`）**：
   - 幹部於 Google Sheets UI 編輯開放格 → 唯一安裝型觸發器 `onSpreadsheetEditInstalled`（或週期 `onCompensationTick`）進入 `GAS-04` → `GAS-03`（`waitLock(30000)`，逾時零寫入退讓由下輪補償）：
     - 設定變更：交 `GAS-05`（`TAB-01` 單格 `effective_snapshot_json` 原子提交）或 `GAS-06`（`TAB-02` 單格 `effective_member_snapshot_json` 提交／`MEM-T3` 預置配碼）。
     - 指令變更（`member_action`／`admin_action`）：`GAS-04` 先以同批次 `[FindReplaceRequest, AddProtectedRangeRequest("CAS_LOCK")]` 原子認領並寫入 `STORE-01` `CLAIMED` 後解鎖 → 分派 `GAS-06`（`MEM-T2` 解綁與新碼同批次原子提交）、`GAS-07`（`REG-T5` 雙重核驗遞補、`REG-T8` 標記取消）或 `GAS-08`（`NTF-T1`/`T5` 先落盤 `SENDING` 不推進 `cmd_epoch` → 外呼 LINE Push → 跨 `TAB-03`/`TAB-04` 同批次原子寫回結果與 `cmd_epoch = pre_epoch + 1`；若撞 `360s` 硬終止則由後續新行程步驟 0 無外呼收斂為 `UNKNOWN_LOCKED`）→ `GAS-04` 執行唯一權杖 `CAS-CLEAR`（回傳 `0` 則同鎖迴圈接續處理新指令）。
