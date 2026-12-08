# Gate 5 — 試算表欄位型別、儲存結構、API JSON 合約與錯誤行為規格（Data Schemas & API Contracts）

> **目前專案狀態聲明**：本文件依據已合併入 `main` 之 Gate 1 需求規格（`docs/01-requirements.md`）、Gate 2 領域狀態機定義（`docs/02-definitions.md`）、Gate 3 最小可行架構（`docs/03-architecture.md`）與 Gate 4 模組職責規格（`docs/04-modules.md`），定案四張私密試算表分頁之精確欄位順序與儲存型別、試算表外雙層私密儲存 JSON 結構、所有 Web App API 與外部 LINE API 之 Request／Response JSON 合約、冪等重送語意、`LockService` 逾時行為及錯誤碼表。**截至本文件提交時，僅 Gate 0 至 Gate 4 已合併；Gate 5 審查中，Gate 6（程式實作與隔離測試環境建置）與 Gate 7（雲端與手機實測驗收）均屬「待實作／未驗收」狀態**，未撰寫任何前後端程式碼或部署設定，亦未引用 `archive/unverified-prototype-359d46f/` 封存原型作為依據。

---

## 一、全域格式、純文字前導零保護與防公式注入規範

所有試算表讀寫與 JSON 介面強制遵守以下底層資料型別規約：

1. **純文字儲存與防公式注入鐵律（Plain-Text `@` & `stringValue` Literal Write）**：
   - 所有識別碼、聯絡手機（`09xxxxxxxx`）、私密綁定碼（`bind_code`，防 `"009123"` 去零或 `"9E1234"` 被誤判為科學記號）、匯款末五碼（`last5`，防 `"01234"`、`"00508"` 去前導零）、時間戳記與使用者輸入文字，於 `GAS-10` 初始化及 `GAS-03` 執行 `Sheets.Spreadsheets.batchUpdate` 寫入時，強制同時指定儲存格格式 `userEnteredFormat.numberFormat = { type: "TEXT", pattern: "@" }` 與字面字串值 **`userEnteredValue = { stringValue: "<raw_string>" }`**（嚴禁使用 `formulaValue` 或 `USER_ENTERED` 字串解析，從儲存引擎層同時杜絕前導零遺失與 `=IMPORTRANGE(...)` 等試算表公式注入攻擊）。
   - 所有鎖內讀取強制透過 `Sheets.Spreadsheets.Values.get`（`valueRenderOption: "FORMATTED_VALUE"`）取回字串；所有數值整數欄位（名額、費用、`seq_no`、`amount`、`cmd_epoch`）統一設定無千分位逗號之純整數格式 `numberFormat = { type: "NUMBER", pattern: "0" }` 與 `userEnteredValue = { numberValue: <int> }`，確保 `FORMATTED_VALUE` 讀回恆為無逗號之純十進位整數字串（如 `"1100"`）。
2. **統一時間與雜湊／簽章編碼**：
   - **UTC 時間戳記**：所有系統時間欄位（`bound_at`、`active_bound_at`、`created_at`、`last5_reported_at`、`notified_at`、`updated_at`、`log_at`）統一採用 `Date.prototype.toISOString()` 產出之固定 `24` 字元 UTC 格式 **`YYYY-MM-DDTHH:mm:ss.sssZ`**（正規表示式 `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`）。
   - **雜湊與簽章編碼**：全系統所有 `SHA-256` 與 `HMAC-SHA256` 欄位（`sha256`、`in_sha`、`bind_sig`、`epoch_code_hash`、`hot_consumed_hashes[]`、`cold_sha256`）統一採用**標準 Base64 編碼**（固定 `44` ASCII 字元，正規表示式 `^[A-Za-z0-9+/]{43}=$`）。
3. **手機與生日正規化規則**：
   - **聯絡手機正規化 `normalizePhone(s)`**：將輸入字串僅移除半形空白 `" "` 與半形連字號 `"-"` 後，必須嚴格匹配 **`^09[0-9]{8}$`**（固定 10 碼純 ASCII 數字字串）。
   - **出生年月日正規化 `normalizeBirthday(s)`**：去除首尾空白後將 `"/"` 替換為 `"-"`，必須嚴格匹配 **`^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$`** 且為真實存在之曆法日期（如拒絕 `2026-02-30`），儲存為 `10` 字元 `YYYY-MM-DD`。

---

## 二、私密 Google 試算表四張分頁欄位規格（Exact Sheet Schemas）

每張分頁第 `1` 列固定為英文標準欄位標題列（設為 GAS 擁有者硬保護），資料列自第 `2` 列起；單一儲存格內容上限受試算表 `50,000` 字元約束，以下各文字欄均定義明確字元上限確保單格 JSON 快照恆 `< 12,000` 字元。

### 2.1 `TAB-01 Activities`（活動設定分頁，共 22 欄 `A..V`）

- **主鍵（PK）**：`effective_activity_id`（解析自 `Col K` `effective_snapshot_json.activity_id`；`Col A` `configured_activity_id` 於全表設定欄與已核准快照間均須唯一，且核准後禁止修改）。
- **硬保護範圍**：第 1 列標題列 `A1:V1`；系統權威區無列數上限整欄 `K:V`（僅 GAS 擁有者可寫；幹部僅可編輯 `A2:J`）。

| 欄序 | 欄位名稱（Row 1 Header） | 寫入權限 | 試算表型別格式 | 驗證規則、字元／數值界限與語意 |
| :---: | :--- | :---: | :---: | :--- |
| `A` | `configured_activity_id` | 幹部唯寫（GAS 唯讀） | 純文字 `@` | `trim` 後非空、禁含 `:` 與控制字元、`1 <= UTF8_BYTES <= 32`；全表唯一，已核准列必須與 `snapshot.activity_id` 完全相等 |
| `B` | `configured_title` | 幹部唯寫 | 純文字 `@` | `trim` 後非空，`1..200` 字元（活動名稱） |
| `C` | `configured_datetime` | 幹部唯寫 | 純文字 `@` | `trim` 後非空，`1..100` 字元（活動日期與集合時間說明） |
| `D` | `configured_location` | 幹部唯寫 | 純文字 `@` | `trim` 後非空，`1..300` 字元（集合地點） |
| `E` | `configured_description` | 幹部唯寫 | 純文字 `@` | `trim` 後非空，`1..4000` 字元（路線與注意事項說明） |
| `F` | `configured_max_people` | 幹部唯寫 | 整數／純文字 | 必須為合法正整數（`^[1-9][0-9]{0,5}$`）且 **`>= max(1, 同場次有效正取人數)`**（`INV-02`） |
| `G` | `configured_member_price` | 幹部唯寫 | 整數 | 合法非負整數（`^(0|[1-9][0-9]{0,6})$`） |
| `H` | `configured_guest_price` | 幹部唯寫 | 整數 | 合法非負整數（`^(0|[1-9][0-9]{0,6})$`） |
| `I` | `configured_bank_info` | 幹部唯寫 | 純文字 `@` | `trim` 後非空，`1..1000` 字元（匯款銀行代碼、帳號與戶名說明） |
| `J` | `configured_status` | 幹部唯寫 | 純文字 `@`（下拉） | 嚴格屬於 `{"Open", "Closed"}`；設為 `"Open"` 時全表不得有其他活動快照處於 `"Open"`（`INV-01`） |
| `K` | `effective_snapshot_json` | **GAS 獨佔硬保護** | 純文字 `@` | **唯一權威提交點与 API 唯一讀取來源**：未核准 `Draft` 列為 `""`；核准列為緊湊 JSON `{"activity_id":string,"title":string,"datetime":string,"location":string,"description":string,"effective_max_people":int,"member_price":int,"guest_price":int,"bank_info":string,"status":"Open"\|"Closed","snapshot_version":int,"updated_at":iso24,"sha256":b64_44}` |
| `L` | `effective_activity_id` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `activity_id`（`ACT-H1` 自癒對齊，下同 `L..U`） |
| `M` | `effective_title` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `title` |
| `N` | `effective_datetime` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `datetime` |
| `O` | `effective_location` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `location` |
| `P` | `effective_description` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `description` |
| `Q` | `effective_max_people` | **GAS 獨佔硬保護** | 整數 | 鏡像自 `Col K` `effective_max_people` |
| `R` | `effective_member_price` | **GAS 獨佔硬保護** | 整數 | 鏡像自 `Col K` `member_price` |
| `S` | `effective_guest_price` | **GAS 獨佔硬保護** | 整數 | 鏡像自 `Col K` `guest_price` |
| `T` | `effective_bank_info` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `bank_info` |
| `U` | `effective_status` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `status`（`Draft` 列顯示 `""`） |
| `V` | `config_audit_result` | **GAS 獨佔硬保護** | 純文字 `@` | 核驗結果與 10 項輸入雜湊標記：`APPROVED v<ver> @ <iso> [in_sha=<b64>]` 或 `REJECTED @ <iso> [in_sha=<b64>]: <原因>`（供 `CMD-H1` 偵測未審計變更） |

---

### 2.2 `TAB-02 Members`（私密會員名冊分頁，共 21 欄 `A..U`）

- **主鍵（PK）與唯一約束**：`effective_member_id`（解析自 `Col I` `effective_member_snapshot_json.member_id`，全表唯一，新增前須滿足現有已建檔會員數 `< 300`，總數上限 `300` 名）；`Col Q` `line_sub` 於所有非空列中全表唯一（`INV-06`）。
- **硬保護範圍**：第 1 列標題列 `A1:U1`；系統權威區無列數上限整欄 `I:U`（僅 GAS 擁有者可寫；幹部可編輯 `A2:H`，其中 `Col G` 僅能以 `CODE-CAS-CLEAR` 條件式清除、`Col H` 僅能以 `CMD-C1` CAS 認領與清除）。

| 欄序 | 欄位名稱（Row 1 Header） | 寫入權限 | 試算表型別格式 | 驗證規則、字元界限與業務約束 |
| :---: | :--- | :---: | :---: | :--- |
| `A` | `configured_member_id` | 幹部唯寫（GAS 唯讀） | 純文字 `@` | `trim` 後非空、禁含 `:` 與控制字元、`1 <= UTF8_BYTES <= 32`；全表唯一，核准後不可改碼 |
| `B` | `configured_name` | 幹部唯寫 | 純文字 `@` | `trim` 後非空，`1..100` 字元（社員真實姓名） |
| `C` | `configured_phone` | 幹部唯寫 | **純文字 `@`** | 經 `normalizePhone` 後嚴格符合 **`^09[0-9]{8}$`**（完整保留前導 `0`） |
| `D` | `configured_national_id` | 幹部唯寫 | 純文字 `@` | 允許建檔／綁定時暫空 `""`（對應 `AC-03a(3)`）；非空時 `trim` 後符合 `^[A-Za-z0-9]{6,20}$`（社員報名時若為空則拒絕報名） |
| `E` | `configured_birthday` | 幹部唯寫 | 純文字 `@` | 允許建檔／綁定時暫空 `""`；非空時經 `normalizeBirthday` 須為合法曆法日期 `YYYY-MM-DD`（社員報名時必填非空） |
| `F` | `configured_emergency_contact` | 幹部唯寫 | 純文字 `@` | 允許建檔／綁定時暫空 `""`；非空時 `trim` 後 `1..200` 字元（緊急聯絡人姓名與電話，社員報名時必填非空） |
| `G` | `configured_bind_code` | 幹部編輯 × GAS `CODE-CAS-CLEAR` | **純文字 `@`** | `""` 或 `trim` 後符合 **`^[A-Za-z0-9]{6,}$`**（至少 6 碼、不設應用程式層長度上限，與 Gate 1–2 一致；僅受試算表單格 50,000 字元與 HTTP 請求本體 32,768 B 物理限制）且雜湊不在該會員已消費集合內；**GAS 嚴禁盲目 `setValue("")`，僅能對特定非法／已消費原值執行單格 `FindReplaceRequest`** |
| `H` | `member_action` | 幹部選取 × GAS `CMD-C1` CAS | 純文字 `@`（非嚴格下拉 `strict: false`） | 合法指令僅 `"解除綁定"`（或認領期間系統權杖 `"⏳處理中#<claim_uuid>"`）；GAS 僅以 `CAS-CLAIM` + `CAS_LOCK` + `CAS-CLEAR` 操作 |
| `I` | `effective_member_snapshot_json` | **GAS 獨佔硬保護** | 純文字 `@` | **個資唯一權威提交點**：未核准列為 `""`；核准列為緊湊 JSON `{"member_id":string,"name":string,"phone":string,"national_id":string,"birthday":string,"emergency_contact":string,"snapshot_version":int,"updated_at":iso24,"sha256":b64_44}` |
| `J` | `effective_member_id` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col I` `member_id`（`MEM-H1` 自癒對齊，下同 `J..O`） |
| `K` | `effective_name` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col I` `name` |
| `L` | `effective_phone` | **GAS 獨佔硬保護** | **純文字 `@`** | 鏡像自 `Col I` `phone`（10 碼純數字字串 `09xxxxxxxx`） |
| `M` | `effective_national_id` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col I` `national_id` |
| `N` | `effective_birthday` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col I` `birthday` |
| `O` | `effective_emergency_contact` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col I` `emergency_contact` |
| `P` | `effective_bind_code` | **GAS 獨佔硬保護** | **純文字 `@`** | `""`（`UNBOUND_LOCKED` 或 `BOUND` 恆空）或已核准生效之 `^[A-Za-z0-9]{6,}$`（`UNBOUND_ISSUED`） |
| `Q` | `line_sub` | **GAS 獨佔硬保護** | 純文字 `@` | `""` 或經 `GAS-02` 驗章之 `^[A-Za-z0-9._-]{1,64}$`（非空值全表唯一） |
| `R` | `bound_at` | **GAS 獨佔硬保護** | 純文字 `@` | `""` 或 `24` 字元 UTC ISO-8601 `YYYY-MM-DDTHH:mm:ss.sssZ` |
| `S` | `bind_sig` | **GAS 獨佔硬保護** | 純文字 `@` | `""` 或 `44` 字元 Base64 `HMAC-SHA256(BIND_HMAC_SECRET, member_id + "\|" + line_sub + "\|" + bound_at + "\|" + bind_epoch)` |
| `T` | `cmd_epoch` | **GAS 獨佔硬保護** | 整數 | `0..999999999`（建檔初始 `0`，每次 `member_action` 最終 `batchUpdate` 提交時 `+1`） |
| `U` | `member_audit_result` | **GAS 獨佔硬保護** | 純文字 `@` | 審計結果與 `A..G` 輸入雜湊 `in_sha`（供 `CMD-H1` 巡檢未審計設定變更） |

---

### 2.3 `TAB-03 Registrations`（報名、對帳與投保明細分頁，共 21 欄 `A..U`）

- **複合主鍵（Composite PK）**：`(activity_id, seq_no)`（`seq_no` 於同一 `activity_id` 內自 `1` 嚴格單調遞增，`取消` 後永不重用或重排）。
- **外鍵與部分唯一約束**：`activity_id` 參照 `TAB-01` 當期 `Open` 活動快照；同一 `(activity_id, line_sub)` 下 `pay_status != "取消"` 之紀錄筆數恆 `<= 1`（`INV-05`）。
- **硬保護範圍**：第 1 列標題列 `A1:U1`；無列數上限整欄 `A:N` 與 `P:U`（僅 GAS 擁有者可寫；**全表唯一幹部可編輯欄位為 `Col O` `admin_action`**）。

| 欄序 | 欄位名稱（Row 1 Header） | 寫入權限 | 試算表型別格式 | 驗證規則、快照語意與前導零保護 |
| :---: | :--- | :---: | :---: | :--- |
| `A` | `activity_id` | **GAS 獨佔硬保護** | 純文字 `@` | 報名場次代碼（`1 <= UTF8_BYTES <= 32`，禁 `:`） |
| `B` | `seq_no` | **GAS 獨佔硬保護** | 整數 | `1..999999999`，同場次嚴格單調遞增報名序號 |
| `C` | `created_at` | **GAS 獨佔硬保護** | 純文字 `@` | 報名寫入時間（`24` 字元 UTC ISO-8601） |
| `D` | `line_sub` | **GAS 獨佔硬保護** | 純文字 `@` | 報名者經驗章 `line_sub`（`^[A-Za-z0-9._-]{1,64}$`，API 永不輸出） |
| `E` | `role` | **GAS 獨佔硬保護** | 純文字 `@` | 報名當下身分快照：`"會員"` 或 `"非會員"` |
| `F` | `amount` | **GAS 獨佔硬保護** | 整數 | 報名當下應繳標準金額快照（非負整數，後續調價或解綁不溯及改寫） |
| `G` | `meal` | **GAS 獨佔硬保護** | 純文字 `@` | 餐飲選項：嚴格 `"葷"` 或 `"素"` |
| `H` | `name` | **GAS 獨佔硬保護** | 純文字 `@` | 參加者真實全名快照（`1..100` 字元；對外僅經 `GAS-09` 遮罩輸出） |
| `I` | `phone` | **GAS 獨佔硬保護** | **純文字 `@`** | 參加者聯絡手機快照（`^09[0-9]{8}$`，純文字保留前導 `0`，API 永不輸出） |
| `J` | `national_id` | **GAS 獨佔硬保護** | 純文字 `@` | 身分證／證件字號快照（`^[A-Za-z0-9]{6,20}$`，API 永不輸出） |
| `K` | `birthday` | **GAS 獨佔硬保護** | 純文字 `@` | 出生年月日快照（`YYYY-MM-DD`，API 永不輸出） |
| `L` | `emergency_contact` | **GAS 獨佔硬保護** | 純文字 `@` | 緊急聯絡人與電話快照（`1..200` 字元，API 永不輸出） |
| `M` | `last5` | **GAS 獨佔硬保護** | **純文字 `@`** | **前導零匯款末五碼**：未回報為 `""`；回報後強制以 `stringValue` + `@` 純文字儲存 **`^[0-9]{5}$`**（如 `"01234"`、`"00508"`），讀回恆為 5 字元字串，僅本人與幹部可見 |
| `N` | `last5_reported_at` | **GAS 獨佔硬保護** | 純文字 `@` | `""` 或最近一次成功回報／更正末五碼之 UTC ISO-8601 時間 |
| `O` | `admin_action` | **幹部選取 × GAS `CMD-C1` CAS** | 純文字 `@`（非嚴格下拉 `strict: false`） | 合法指令列舉：`{"標記取消", "遞補正取", "確認收款已繳", "重試收款通知"}`（認領中為 `"⏳處理中#<claim_uuid>"`） |
| `P` | `pay_status` | **GAS 獨佔硬保護** | 純文字 `@` | 系統權威報名／繳費狀態：`{"未繳", "對帳中", "已繳", "候補", "取消"}`（`取消` 為單向終態） |
| `Q` | `notify_state` | **GAS 獨佔硬保護** | 純文字 `@` | 收款推播鎖定狀態：`{"EMPTY", "SENDING", "SENT", "FAILED_RETRYABLE", "UNKNOWN_LOCKED"}` |
| `R` | `notify_retry_key` | **GAS 獨佔硬保護** | 純文字 `@` | `""` 或先佔位產生之小寫 UUID v4 `^[0-9a-f-]{36}$`（對應 `X-Line-Retry-Key`） |
| `S` | `notified_at` | **GAS 獨佔硬保護** | 純文字 `@` | `""` 或明確推播成功（`SENT`）時寫入之 UTC ISO-8601 時間 |
| `T` | `cmd_epoch` | **GAS 獨佔硬保護** | 整數 | `0..999999999`（建列初始 `0`，每次指令最終階段同批次原子 `+1`） |
| `U` | `admin_action_result` | **GAS 獨佔硬保護** | 純文字 `@` | 最近一次 `admin_action` 核准或拒絕原因訊息 |

---

### 2.4 `TAB-04 Notifications`（收款通知稽核紀錄分頁，共 8 欄 `A..H`）

- **主鍵與關聯**：依附加順序記錄每次推播收斂結果，`(activity_id, seq_no)` 參照 `TAB-03`。
- **硬保護範圍**：**整張工作表（Whole-Sheet Protection）完全硬保護**（幹部 `0` 可編輯欄，僅唯讀檢視；僅 `GAS-08`／步驟 0 復原於鎖內跨分頁同批次附加寫入）。

| 欄序 | 欄位名稱（Row 1 Header） | 試算表型別格式 | 欄位值域與脫敏稽核規範 |
| :---: | :--- | :---: | :--- |
| `A` | `log_at` | 純文字 `@` | 稽核寫入時間（`24` 字元 UTC ISO-8601） |
| `B` | `activity_id` | 純文字 `@` | 活動代碼（參照 `TAB-03.activity_id`） |
| `C` | `seq_no` | 整數 | 報名序號（參照 `TAB-03.seq_no`） |
| `D` | `cmd_epoch` | 整數 | 產出本筆通知紀錄之完成世代號（`pre_epoch + 1`） |
| `E` | `notify_retry_key` | 純文字 `@` | 本次嘗試使用之 UUID v4 `X-Line-Retry-Key` |
| `F` | `result_type` | 純文字 `@` | 嚴格屬於 **`{"SUCCESS", "FAILED", "UNKNOWN_LOCKED"}`** |
| `G` | `http_status` | 純文字 `@` | HTTP 狀態碼字串（如 `"200"`、`"409"`、`"400"`、`"500"`）或 `"NETWORK_EXCEPTION"` / `"EXEC_TERMINATED_RECOVERY"` |
| `H` | `detail_message` | 純文字 `@` | 脫敏摘要說明（`<= 500` 字元；**嚴禁記錄 Access Token、Authorization Header、投保個資或末五碼**） |

---

## 三、試算表外雙層私密儲存 JSON 合約（`STORE-01` & `STORE-02`）

完全對齊 Gate 3 已驗算之零跳脫字元集與位元組硬上界（總量最壞 `224,696` UTF-8 Bytes `< 500 KB`）：

1. **`STORE-01` 會員常駐熱鍵 `BIND_REG:<member_id>`**（鍵名 `<= 41` UTF-8 B，緊湊 JSON 值 `<= 664` UTF-8 B，合計 `<= 705` UTF-8 B；新增前檢查現有鍵數 `< 300`，總數最多 `300` 筆）：
   ```json
   {
     "status": "ACTIVE",
     "active_line_sub": "U0123456789abcdef0123456789abcdef",
     "active_bound_at": "2026-12-08T08:00:00.000Z",
     "active_bound_ms": 1796716800000,
     "bind_epoch": 1,
     "epoch_code_hash": "",
     "hot_consumed_hashes": ["44CharBase64Sha256OfConsumedBindCode000001="],
     "cold_file_id": "",
     "cold_sha256": "",
     "cold_count": 0,
     "cold_ver": 0
   }
   ```
   - 建檔預建初值（`MEM-T0`）：`status = "REVOKED"`、`bind_epoch = 0`、其餘字串為 `""`、整數為 `0`、`hot_consumed_hashes = []`。
2. **`STORE-01` 指令認領預誌鍵 `CMD_CLAIM:<table_row_key>`**（鍵名格式：`CMD_CLAIM:REG:<activity_id>:<seq_no>`、`CMD_CLAIM:MEM:<member_id>` 或未核准列回退 `CMD_CLAIM:ROW:<MEM|REG>:<row_idx>`［`row_idx` 為 `2..999999999`］，鍵名嚴格 `<= 56` UTF-8 B，緊湊 JSON 值 `<= 126` UTF-8 B，合計 `<= 182` UTF-8 B；新增前檢查現有鍵數 `< 50`，總數最多 `50` 筆）：
   ```json
   {
     "claim_uuid": "550e8400-e29b-41d4-a716-446655440000",
     "cmd_value": "確認收款已繳",
     "pre_epoch": 0,
     "state": "CLAIMED"
   }
   ```
   - `cmd_value` 嚴格限於 `{"標記取消", "遞補正取", "確認收款已繳", "重試收款通知", "解除綁定", "__INVALID__"}`；`state` 嚴格限於 `{"PRE_CAS", "CLAIMED"}`。
3. **`STORE-02` 按會員獨立有界私密 Drive 冷檔 `member-consumed-<member_id>-v<cold_ver>.json`**（`DriveApp` `Access.PRIVATE`／`Permission.NONE`，新增配碼前檢查該會員 `cold_count + hot_consumed_hashes.length + (epoch_code_hash != "" ? 1 : 0) < 4096`，每會員允許總數最多 `4,096` 筆，`<= 200 KB`）：
   - 緊湊 JSON 字串陣列：`["<44B_base64_sha256_1>", "<44B_base64_sha256_2>", ...]`，其整檔 UTF-8 位元組之 Base64 SHA-256 必須與 `BIND_REG:<member_id>.cold_sha256` 完全一致且元素數等於 `cold_count`（不符即 Fail-Closed）。

---

## 四、Web App HTTP API JSON 合約、冪等重送與錯誤行為

### 4.1 傳輸層與 GAS `ContentService` 回應信封規範

- **入口端點**：GAS Web App `/exec` URL。
- **平台 HTTP 狀態碼事實**：GAS `ContentService` 正常回應經 `302` 重導向後固定以 HTTP `200` 傳回 `application/json; charset=utf-8` 本體（無法自訂 HTTP `4xx`/`5xx` 狀態碼）；**所有業務成功與失敗語意 100% 由 JSON 頂層欄位 `status`（`"success"` 或 `"error"`）與 `error.code` 唯一表達**。
- **請求本體限制**：所有 `POST` 請求採 `Content-Type: text/plain;charset=utf-8`，原始本體大小 `<= 32,768` Bytes 之合法 JSON 物件；`GET` 請求僅接受無參數、`?mode=health` 或 `?action=public_query`（凡 URL Query String 出現 `id_token`、`userId`、`line_sub` 或其他參數，一律回傳 `status: "error"`、`code: "CREDENTIAL_IN_URL_FORBIDDEN"`）。
- **統一錯誤回應 JSON Schema**（經 `GAS-09` 白名單閘門輸出，絕不含內部 Stack Trace、密鑰、`SPREADSHEET_ID` 或任何個資）：
  ```json
  {
    "status": "error",
    "backend_version": "<git_sha_and_deploy_ver>",
    "error": {
      "code": "<ERROR_CODE>",
      "message": "<使用者可讀之繁體中文安全錯誤說明>",
      "retryable": false
    }
  }
  ```

### 4.2 五項核心 API 動作 Request / Response JSON Schema 與冪等語意

#### 1. `public_query` — 公開當期活動、統計與去識別化名冊查詢
- **Request（`POST` 本體，或無憑證 `GET ?action=public_query`）**：
  ```json
  { "action": "public_query" }
  ```
  - **防靜默降級規則**：若請求物件包含 `id_token` 屬性且其值不為 `null`（包含空字串 `""` 或任何無效／有效字串），**一律拒絕並回傳 `status: "error"`、`code: "INVALID_ID_TOKEN"`**（引導已攜帶憑證端改呼 `me_query`，絕不將錯誤憑證靜默降級為訪客）。
- **Response（`status: "success"`）**：
  ```json
  {
    "status": "success",
    "backend_version": "git-<sha>-v1",
    "activity": {
      "activity_id": "2026-12-YMS",
      "title": "12月大屯主峰連走",
      "datetime": "2026-12-20 07:30",
      "location": "捷運劍潭站 1 號出口",
      "description": "請攜帶雨具、頭燈與足夠飲水",
      "effective_max_people": 2,
      "member_price": 500,
      "guest_price": 1100,
      "bank_info": "台灣銀行(004) 帳號 012-345-678901",
      "status": "Open"
    },
    "stats": {
      "confirmed_count": 2,
      "waitlist_count": 1,
      "confirmed_meat_count": 1,
      "confirmed_veg_count": 1
    },
    "participants": [
      { "seq_no": 1, "masked_name": "Ｏ", "role": "會員", "meal": "葷", "pay_status": "已繳" },
      { "seq_no": 2, "masked_name": "王Ｏ", "role": "非會員", "meal": "素", "pay_status": "對帳中" },
      { "seq_no": 3, "masked_name": "歐Ｏ修明", "role": "非會員", "meal": "素", "pay_status": "候補" }
    ]
  }
  ```
  - `participants[]` 按 `seq_no` 升冪排序，嚴格排除 `pay_status == "取消"` 之列，每筆物件鍵集合嚴格固定為上述 5 鍵。
- **冪等性**：純唯讀查詢（鎖內先執行步驟 0 自癒），重複呼叫冪等。

#### 2. `me_query` — 本人綁定狀態、本人當期報名摘要與公開名冊同步查詢
- **Request（僅限 `POST`）**：
  ```json
  {
    "action": "me_query",
    "id_token": "<LIFF_OIDC_ID_TOKEN>"
  }
  ```
  - 缺漏 `id_token` 或 `id_token == ""` 回 `AUTH_REQUIRED`；驗章失敗回 `INVALID_ID_TOKEN`（前端若多傳 `userId`/`line_sub` 一律忽略不採信，`AC-02a`）。
- **Response（`status: "success"`）**：包含與 `public_query` 完全相同之 `status`、`backend_version`、`activity`、`stats`、`participants`，並額外包含本人專屬 `me` 物件：
  ```json
  {
    "status": "success",
    "backend_version": "git-<sha>-v1",
    "activity": { "...同 public_query 10 欄..." },
    "stats": { "...同 public_query 4 欄..." },
    "participants": [ "...同 public_query 遮罩清單..." ],
    "me": {
      "is_member": false,
      "masked_name": "王Ｏ",
      "applicable_price": 1100,
      "registration": {
        "seq_no": 2,
        "role": "非會員",
        "meal": "素",
        "amount": 1100,
        "pay_status": "對帳中",
        "last5": "01234"
      }
    }
  }
  ```
  - 當呼叫者在 `TAB-02` 有 `line_sub == caller_sub` 但未通過 `VALID_MEMBER_BINDING` 時（含解綁半提交暫態），`me.is_member` 為 `false`、`me.applicable_price` 為 `activity.guest_price`（Fail-Closed，`AC-02e(1)(2)`）。
  - 當呼叫者於當期活動無任何紀錄時，`me.registration` 為 `null`（若同時 `is_member == false`，`me.masked_name` 為 `""`）；若僅有歷史 `取消` 紀錄，回傳 `seq_no` 最大之最新 `取消` 紀錄。

#### 3. `bind_member` — 首次／解綁後重新綁定社員資格（`MEM-T1`，獨立於當期活動狀態）
- **Request（僅限 `POST`）**：
  ```json
  {
    "action": "bind_member",
    "id_token": "<LIFF_OIDC_ID_TOKEN>",
    "name": "林志豪",
    "phone": "0912-345-678",
    "bind_code": "K9P4X2"
  }
  ```
- **檢核與重送／冪等語意**：
  - 不依賴 `TAB-01` 是否有當期活動或 `Open/Closed` 狀態。
  - `name`、`phone`、`bind_code` 均須為字串；`trim(name)` 非空、`normalizePhone(phone)` 符合 `^09[0-9]{8}$`、`trim(bind_code)` 符合 `^[A-Za-z0-9]{6,}$`（否則回 `INVALID_INPUT`）。
  - 鎖內先跑 `MEM-H1`（若前次同碼綁定於試算表三欄落盤前中斷，`MEM-H1` 自動回滾清殘留三欄並保留原 `effective_bind_code`，使本次持原碼**重送可成功完成綁定**，`AC-02e(2)`）；若已完成綁定後重複點擊重送或跨列再綁，鎖內檢出 `caller_sub` 已綁定或 `effective_bind_code` 已清空作廢，回傳 `ALREADY_BOUND_MEMBER` 或 `BIND_VERIFICATION_FAILED`（原綁定列零覆寫，`AC-02b(4)(5)`）。
- **Response（`status: "success"`）**：
  ```json
  {
    "status": "success",
    "backend_version": "git-<sha>-v1",
    "binding": {
      "is_member": true,
      "masked_name": "林Ｏ豪",
      "bound_at": "2026-12-08T08:05:00.000Z"
    }
  }
  ```

#### 4. `register` — 送出當期活動單筆本人報名（`REG-T1` / `REG-T2`）
- **Request（僅限 `POST`）**：
  - 已綁定 `會員`（請求中若帶任何個資欄位，後端一律忽略並強制讀取 `TAB-02` `effective_member_snapshot_json`）：
    ```json
    {
      "action": "register",
      "id_token": "<LIFF_OIDC_ID_TOKEN>",
      "meal": "葷"
    }
    ```
  - 未綁定 `非會員`（必填完整 6 項業務輸入）：
    ```json
    {
      "action": "register",
      "id_token": "<LIFF_OIDC_ID_TOKEN>",
      "meal": "素",
      "name": "王美",
      "phone": "0922-111-222",
      "national_id": "A223456789",
      "birthday": "1992-05-10",
      "emergency_contact": "王父 0911000111"
    }
    ```
- **重送與併發防呆語意**：
  - 鎖內以 `(activity.activity_id, caller_sub)` 檢查 `pay_status != "取消"` 之既有列：若已存在（`未繳`、`對帳中`、`已繳`、`候補`），**一律拒絕新增並回傳 `status: "error"`、`code: "DUPLICATE_REGISTRATION"`**（既有列之 `seq_no`、`pay_status`、餐飲與快照 100% 不變，`AC-03c(1)`）；唯有既有紀錄全為 `取消`（或無紀錄）且活動為 `Open` 時，才建立全新更大 `seq_no` 之新列。
- **Response（`status: "success"`）**：
  ```json
  {
    "status": "success",
    "backend_version": "git-<sha>-v1",
    "registration": {
      "seq_no": 1,
      "role": "會員",
      "meal": "葷",
      "amount": 500,
      "pay_status": "未繳",
      "last5": ""
    }
  }
  ```

#### 5. `report_last5` — 回報或更正本人前導零匯款末五碼（`REG-T3` / `REG-T4`）
- **Request（僅限 `POST`）**：
  ```json
  {
    "action": "report_last5",
    "id_token": "<LIFF_OIDC_ID_TOKEN>",
    "last5": "01234"
  }
  ```
- **嚴格越權攔截與型別檢核（精確對應 `AC-05a` 與 `AC-05b` 全部 12 種異常情境）**：
  1. `last5` **必須為 JSON 字串型別（`typeof last5 === "string"`）且嚴格匹配 `^[0-9]{5}$`**（傳入數值 `1234`、四碼 `"1234"`、六碼 `"012345"`、含字母 `"0123A"` 或空白 `"012 4"` 一律回 `INVALID_LAST5_FORMAT`）。
  2. **越權指定他人紀錄強制拒絕（與 `GAS-01` 剝除規則相容，精確落實 `AC-02a(2)` 與 `AC-05b(5)`）**：`GAS-01` 絕不採信前端傳入之 `userId`／`line_sub` 充當呼叫者身分（先交 `GAS-02` 驗章 `id_token`，故無效憑證必先於鎖外回 `INVALID_ID_TOKEN`），但在剝除 `userId`／`line_sub` 前會對 `report_last5` 記錄原始請求是否夾帶越權目標覆寫鍵（`userId`、`line_sub`、`target_*`）；進入鎖內 `GAS-07` 後，凡帶有上述目標覆寫標記，或傳入之 `seq_no` 不等於驗章 `caller_sub` 本人當期非 `取消` 目標列之 `seq_no`，**即使呼叫者本人亦有 `未繳` 紀錄，仍一律立即拒絕回傳 `status: "error"`、`code: "FORBIDDEN_TARGET_OVERRIDE"`，試算表 `0` 變更**。
  3. 本人當期無紀錄回 `REGISTRATION_NOT_FOUND`；本人當期紀錄狀態為 `候補`、`已繳` 或僅有 `取消` 列時一律回 `INVALID_PAY_STATUS_FOR_LAST5`。
- **冪等語意**：於活動 `Open` 且本人列為 `未繳` 或 `對帳中` 時，以相同 `"01234"` 重送或以新 `"00508"` 更正均為冪等覆寫該純文字格並維持 `pay_status = "對帳中"`。
- **Response（`status: "success"`）**：
  ```json
  {
    "status": "success",
    "backend_version": "git-<sha>-v1",
    "registration": {
      "seq_no": 2,
      "role": "非會員",
      "meal": "素",
      "amount": 1100,
      "pay_status": "對帳中",
      "last5": "01234"
    }
  }
  ```

---

### 4.3 標準錯誤碼、觸發條件、`retryable` 標記與 `LockService` 超時對照表

| `error.code` | `retryable` | 精確觸發條件（全部回傳 `status: "error"` 且試算表權威欄零污染） | 對應驗收條件 |
| :--- | :---: | :--- | :--- |
| **`CREDENTIAL_IN_URL_FORBIDDEN`** | `false` | `doGet` URL Query String 含有 `id_token`、`userId`、`line_sub` 或不允許之查詢參數 | Gate 3 2.2 |
| **`INVALID_JSON_PAYLOAD`** | `false` | `doPost` 本體為空、超過 `32,768` B、非合法 UTF-8 JSON 物件，或 `action` 不在 5 種允許動作列舉內 | 基礎邊界保護 |
| **`AUTH_REQUIRED`** | `false` | 4 類需驗章動作（`me_query`、`bind_member`、`register`、`report_last5`）未帶 `id_token` 或傳入空字串 `""` | `AC-02a(1)`、`AC-05b(1)` |
| **`INVALID_ID_TOKEN`** | `false` | `id_token` 向 LINE `/oauth2/v2.1/verify` 驗章失敗／過期／`aud` 不符／網路異常／`sub` 不符 `^[A-Za-z0-9._-]{1,64}$`，或於 `public_query` 夾帶非 `null` 之 `id_token` | `AC-02a(2)`、`AC-05b(2)` |
| **`LOCK_TIMEOUT_BUSY`** | **`true`** | `LockService.getScriptLock().waitLock(30000)` 等待 `30` 秒仍未取得全域排隊鎖（無任何寫入，提示稍後重試） | Gate 3 4.1 |
| **`NO_ACTIVE_ACTIVITY`** | `false` | `TAB-01` 無任何有效 `effective_snapshot_json` 處於 `Open` 或 `Closed`（空表或僅有 `Draft` 列）時呼叫 `public_query`、`me_query`、`register` 或 `report_last5` | `AC-01b(2)` |
| **`ACTIVITY_CLOSED`** | `false` | 當期活動 `status == "Closed"` 時呼叫 `register` 或 `report_last5` | `AC-01b(1)`、`AC-03a(1)`、`AC-05b(3)`、`AC-06b(3)` |
| **`INVALID_INPUT`** | `false` | 必填欄位缺漏、型別錯誤、餐飲非 `{"葷","素"}`、手機正規化不符 `^09[0-9]{8}$`、非會員證件／生日／緊急聯絡人不合法，或 `bind_code` 格式不符 `^[A-Za-z0-9]{6,}$` | `AC-02b(1)(2)`、`AC-03a(2)` |
| **`ALREADY_BOUND_MEMBER`** | `false` | `bind_member` 呼叫者 `caller_sub` 已綁定於名冊任一列 | `AC-02b(5)`、`MEM-X4` |
| **`BIND_VERIFICATION_FAILED`** | `false` | `bind_member` 找不到同時滿足「姓名＋正規化手機＋有效未消費 `effective_bind_code` 相符且該列未綁定」之名冊列（含空碼、錯碼、已作廢舊碼、預置未解綁碼或目標列已綁他人，統一訊息防列舉） | `AC-02b(1)(2)(4)`、`AC-02d`、`AC-02e(3)` |
| **`MEMBER_AUTHORITY_ANOMALY`** | `false` | `register` 時名冊存在 `line_sub == caller_sub` 但未通過 `VALID_MEMBER_BINDING`（`REG-X9` Fail-Closed） | `INV-06`、`REG-X9` |
| **`INCOMPLETE_MEMBER_PROFILE`** | `false` | 已綁定 `會員` 呼叫 `register` 時，其名冊 `effective_member_snapshot_json` 缺漏身分證、生日、緊急聯絡人等任一投保必要欄位或格式不符 | `AC-03a(3)` |
| **`DUPLICATE_REGISTRATION`** | `false` | 同場次同一 `caller_sub` 已存在 `pay_status != "取消"` 之報名紀錄時再次送出 `register` | `AC-03c(1)`、`INV-05` |
| **`FORBIDDEN_TARGET_OVERRIDE`** | `false` | `report_last5` 請求夾帶 `userId`、`line_sub`、`target_*` 或非屬呼叫者本人當期有效目標列之 `seq_no` | `AC-05b(5)` |
| **`INVALID_LAST5_FORMAT`** | `false` | `report_last5` 之 `last5` 非字串或不符 `^[0-9]{5}$` | `AC-05b(6)`～`(9)` |
| **`INVALID_PAY_STATUS_FOR_LAST5`** | `false` | `report_last5` 呼叫者本人當期紀錄處於 `候補`、`已繳` 或僅有 `取消` 紀錄 | `AC-05b(10)`～`(12)` |
| **`REGISTRATION_NOT_FOUND`** | `false` | `report_last5` 呼叫者本人於當期活動無任何報名紀錄 | `AC-05b(4)` |
| **`STORAGE_OR_INTERNAL_ERROR`** | `false` | `ScriptProperties`／私密 Drive 冷檔 `cold_sha256` 校驗失敗、配額超限、`GAS-09` 輸出斷言攔截或其他未預期內部錯誤（回傳通用脫敏訊息） | Gate 3 1.1.4、`AC-01b(2)` |

---

## 五、外部 LINE 官方平台介面合約（Outbound LINE API Contracts）

1. **LINE `id_token` 官方驗章介面（`GAS-02` 鎖外呼叫）**：
   - **Endpoint**：`POST https://api.line.me/oauth2/v2.1/verify`
   - **Content-Type**：`application/x-www-form-urlencoded`
   - **Payload**：`id_token=<urlencoded_id_token>&client_id=<LINE_LOGIN_CHANNEL_ID>`
   - **通過判定**：HTTP `200`，且回應 JSON 同時滿足 `iss === "https://access.line.me"`、`aud === LINE_LOGIN_CHANNEL_ID`（字串完全相等）、`typeof exp === "number" && exp * 1000 > Date.now()`、`typeof sub === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(sub)`；任一不符或拋出例外即回 `INVALID_ID_TOKEN`。
2. **LINE Messaging API 收款確認單向推播介面（`GAS-08` 鎖內先佔位 `SENDING` 後呼叫）**：
   - **Endpoint**：`POST https://api.line.me/v2/bot/message/push`
   - **Headers**：
     - `Authorization: Bearer <LINE_MESSAGING_CHANNEL_ACCESS_TOKEN>`
     - `Content-Type: application/json; charset=UTF-8`
     - `X-Line-Retry-Key: <notify_retry_key>`（小寫 UUID v4，與第 1 階段落盤至 `TAB-03.notify_retry_key` 之值完全一致）
   - **Payload（零敏感個資）**：
     ```json
     {
       "to": "<row.line_sub>",
       "messages": [
         {
           "type": "text",
           "text": "【登山社收款確認】活動：<activity.title>\n報名序號：#<seq_no>（<masked_name>）\n確認金額：NT$ <amount>\n對帳狀態：已繳費完成，感謝您的報名！"
         }
       ]
     }
     ```
   - **HTTP 回應狀態碼至 `notify_state` 確定性映射**：
     - HTTP `200` 或 HTTP `409`（同 `X-Line-Retry-Key` 已受理）→ `notify_state = "SENT"`、寫入 `notified_at`、`TAB-04` 記 `SUCCESS`；
     - HTTP `400`、`401`、`403`、`404`（明確拒絕受理、保證 `0` 則投遞）→ `notify_state = "FAILED_RETRYABLE"`、`notified_at = ""`、`TAB-04` 記 `FAILED`；
     - HTTP `429`、`5xx`、其他未列狀態碼、網路例外，或撞上 GAS `360s` 執行硬限後由後續行程步驟 0 補償復原 → `notify_state = "UNKNOWN_LOCKED"`、`notified_at = ""`、`TAB-04` 記 `UNKNOWN_LOCKED`（永久禁止重送，`INV-07`）。

---

## 六、與 Gate 1–4 規格完整性追溯檢核

- **Gate 1（`REQ-01`～`REQ-07`、`AC-01a`～`AC-07c`、`OUT-01`～`OUT-05`）**：全部 10 項活動欄位、4 項統計、5 欄公開遮罩名冊、前導零手機與 5 碼末五碼純文字保護、4 類驗章動作 8 組憑證錯誤、12 組末五碼異常與越權攔截、三種解綁配碼順序及至多一次推播合約均已一對一定案，無自助取消或超範圍端點。
- **Gate 2–4（狀態機、單格快照、原子 CAS、雙層容量上界與白名單閘門）**：四張分頁欄位順序與連續硬保護區塊、`CMD-C1`／`CODE-CAS-CLEAR`／`CMD-H1`、`STORE-01`（`<= 705` B / `<= 182` B）與 `STORE-02`（`<= 200` KB）JSON 結構及 `GAS-09` 輸出鍵名集合完全對齊，無任何未定義行為。
