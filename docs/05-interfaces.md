# Gate 5 — 試算表欄位型別、儲存結構、API JSON 合約與錯誤行為規格（Data Schemas & API Contracts）

> **目前專案狀態聲明**：本文件依據已合併入 `main` 之 Gate 1 需求規格（`docs/01-requirements.md`）、Gate 2 領域狀態機定義（`docs/02-definitions.md`）、Gate 3 最小可行架構（`docs/03-architecture.md`）與 Gate 4 模組職責規格（`docs/04-modules.md`），定案四張私密試算表分頁之精確欄位順序與儲存型別、試算表外雙層私密儲存 JSON 結構、所有 Web App API 與外部 LINE API 之 Request／Response JSON 合約、冪等重送語意、`LockService` 逾時行為及錯誤碼表。**截至本文件提交時，僅 Gate 0 至 Gate 4 已合併；Gate 5 審查中，Gate 6（程式實作與隔離測試環境建置）與 Gate 7（雲端與手機實測驗收）均屬「待實作／未驗收」狀態**，未撰寫任何前後端程式碼或部署設定，亦未引用 `archive/unverified-prototype-359d46f/` 封存原型作為依據。

---

## 一、全域格式、純文字前導零保護與防公式注入規範

所有試算表讀寫與 JSON 介面強制遵守以下底層資料型別規約：

1. **純文字儲存與防公式注入鐵律（Plain-Text `@` & `stringValue` Literal Write）**：
   - 所有識別碼、聯絡手機（`09xxxxxxxx`）、私密綁定碼（`bind_code`，防 `"009123"` 去零或 `"9E1234"` 被誤判為科學記號）、匯款末五碼（`last5`，防 `"01234"`、`"00508"` 去前導零）、時間戳記與使用者輸入文字，於 `GAS-10` 初始化及 `GAS-03` 執行 `Sheets.Spreadsheets.batchUpdate` 寫入時，強制同時指定儲存格格式 `userEnteredFormat.numberFormat = { type: "TEXT", pattern: "@" }` 與字面字串值 **`userEnteredValue = { stringValue: "<raw_string>" }`**（嚴禁使用 `formulaValue` 或 `USER_ENTERED` 字串解析，從儲存引擎層同時杜絕前導零遺失與 `=IMPORTRANGE(...)` 等試算表公式注入攻擊）。
   - **讀取渲染模式與防四捨五入規則**：鎖內讀取一律透過 `Sheets.Spreadsheets.Values.get` 直讀伺服器最新狀態——所有**純文字 `@` 欄位**以 `valueRenderOption: "FORMATTED_VALUE"` 取回精確字串（100% 保留 `"0912345678"`、`"01234"`、`"00508"` 前導零）；所有**整數欄位**統一設定無千分位逗號格式 `numberFormat = { type: "NUMBER", pattern: "0" }`（GAS 寫入時採 `userEnteredValue = { numberValue: <int> }`），並於核驗幹部輸入整數欄（`configured_max_people`、`configured_member_price`、`configured_guest_price`）時搭配 `valueRenderOption: "UNFORMATTED_VALUE"` 檢查原值不得為浮點小數（防止 `1.6` 被顯示格式四捨五入誤判為 `2`）且須為精確十進位整數。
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
| `F` | `configured_max_people` | 幹部唯寫 | 整數（`NUMBER` `"0"`） | 必須為無小數之合法十進位正整數（以 `UNFORMATTED_VALUE` 讀回必須滿足 `typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 999999`，拒絕浮點小數、字串或空值）且 **`>= max(1, 同場次有效正取人數)`**（`INV-02`） |
| `G` | `configured_member_price` | 幹部唯寫 | 整數（`NUMBER` `"0"`） | 無小數之合法十進位非負整數（以 `UNFORMATTED_VALUE` 讀回必須滿足 `typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 9999999`） |
| `H` | `configured_guest_price` | 幹部唯寫 | 整數（`NUMBER` `"0"`） | 無小數之合法十進位非負整數（以 `UNFORMATTED_VALUE` 讀回必須滿足 `typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 9999999`） |
| `I` | `configured_bank_info` | 幹部唯寫 | 純文字 `@` | `trim` 後非空，`1..1000` 字元（匯款銀行代碼、帳號與戶名說明） |
| `J` | `configured_status` | 幹部唯寫 | 純文字 `@`（下拉） | 嚴格屬於 `{"Open", "Closed"}`；設為 `"Open"` 時全表不得有其他活動快照處於 `"Open"`（`INV-01`） |
| `K` | `effective_snapshot_json` | **GAS 獨佔硬保護** | 純文字 `@` | **唯一權威提交點與 API 唯一讀取來源**：未核准 `Draft` 列為 `""`；核准列為符合第 2.5 節 `ActivityEffectiveSnapshot` JSON Schema 之緊湊 JSON 字串 |
| `L` | `effective_activity_id` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `activity_id`（`ACT-H1` 自癒對齊，下同 `L..U`） |
| `M` | `effective_title` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `title` |
| `N` | `effective_datetime` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `datetime` |
| `O` | `effective_location` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `location` |
| `P` | `effective_description` | **GAS 獨佔硬保護** | 純文字 `@` | 鏡像自 `Col K` `description` |
| `Q` | `effective_max_people` | **GAS 獨佔硬保護** | 整數（`NUMBER` `"0"`） | 鏡像自 `Col K` `effective_max_people` |
| `R` | `effective_member_price` | **GAS 獨佔硬保護** | 整數（`NUMBER` `"0"`） | 鏡像自 `Col K` `member_price` |
| `S` | `effective_guest_price` | **GAS 獨佔硬保護** | 整數（`NUMBER` `"0"`） | 鏡像自 `Col K` `guest_price` |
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
| `B` | `configured_name` | 幹部唯寫 | 純文字 `@` | `trim` 後非空且禁含控制字元（匹配 `^[^\u0000-\u001F]{1,100}$`，`1..100` 字元社員真實姓名） |
| `C` | `configured_phone` | 幹部唯寫 | **純文字 `@`** | 經 `normalizePhone` 後嚴格符合 **`^09[0-9]{8}$`**（完整保留前導 `0`） |
| `D` | `configured_national_id` | 幹部唯寫 | 純文字 `@` | 允許建檔／綁定時暫空 `""`（對應 `AC-03a(3)`）；非空時 `trim` 後符合 `^[A-Za-z0-9]{6,20}$`（社員報名時若為空則拒絕報名） |
| `E` | `configured_birthday` | 幹部唯寫 | 純文字 `@` | 允許建檔／綁定時暫空 `""`；非空時經 `normalizeBirthday` 須為合法曆法日期 `YYYY-MM-DD`（社員報名時必填非空） |
| `F` | `configured_emergency_contact` | 幹部唯寫 | 純文字 `@` | 允許建檔／綁定時暫空 `""`；非空時 `trim` 後 `1..200` 字元（緊急聯絡人姓名與電話，社員報名時必填非空） |
| `G` | `configured_bind_code` | 幹部編輯 × GAS `CODE-CAS-CLEAR` | **純文字 `@`** | `""` 或 `trim` 後符合 **`^[A-Za-z0-9]{6,}$`**（至少 6 碼、不設應用程式層長度上限，與 Gate 1–2 一致；僅受試算表單格 50,000 字元與 HTTP 請求本體 32,768 B 物理限制）且雜湊不在該會員已消費集合內；**GAS 嚴禁盲目 `setValue("")`，僅能對特定非法／已消費原值執行單格 `FindReplaceRequest`** |
| `H` | `member_action` | 幹部選取 × GAS `CMD-C1` CAS | 純文字 `@`（非嚴格下拉 `strict: false`） | 合法指令僅 `"解除綁定"`（或認領期間系統權杖 `"⏳處理中#<claim_uuid>"`）；GAS 僅以 `CAS-CLAIM` + `CAS_LOCK` + `CAS-CLEAR` 操作 |
| `I` | `effective_member_snapshot_json` | **GAS 獨佔硬保護** | 純文字 `@` | **個資唯一權威提交點**：未核准列為 `""`；核准列為符合第 2.5 節 `MemberEffectiveSnapshot` JSON Schema 之緊湊 JSON 字串 |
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
| `T` | `cmd_epoch` | **GAS 獨佔硬保護** | 整數（`NUMBER` `"0"`） | `0..999999999`（建檔初始 `0`，每次 `member_action` 最終 `batchUpdate` 提交時 `+1`） |
| `U` | `member_audit_result` | **GAS 獨佔硬保護** | 純文字 `@` | 審計結果與 `A..G` 輸入雜湊 `in_sha`（供 `CMD-H1` 巡檢未審計設定變更） |

---

### 2.3 `TAB-03 Registrations`（報名、對帳與投保明細分頁，共 21 欄 `A..U`）

- **複合主鍵（Composite PK）**：`(activity_id, seq_no)`（`seq_no` 於同一 `activity_id` 內自 `1` 嚴格單調遞增，`取消` 後永不重用或重排）。
- **外鍵與部分唯一約束**：`activity_id` 參照 `TAB-01` 當期 `Open` 活動快照；同一 `(activity_id, line_sub)` 下 `pay_status != "取消"` 之紀錄筆數恆 `<= 1`（`INV-05`）。
- **硬保護範圍**：第 1 列標題列 `A1:U1`；無列數上限整欄 `A:N` 與 `P:U`（僅 GAS 擁有者可寫；**全表唯一幹部可編輯欄位為 `Col O` `admin_action`**）。

| 欄序 | 欄位名稱（Row 1 Header） | 寫入權限 | 試算表型別格式 | 驗證規則、快照語意與前導零保護 |
| :---: | :--- | :---: | :---: | :--- |
| `A` | `activity_id` | **GAS 獨佔硬保護** | 純文字 `@` | 報名場次代碼（`1 <= UTF8_BYTES <= 32`，禁 `:`） |
| `B` | `seq_no` | **GAS 獨佔硬保護** | 整數（`NUMBER` `"0"`） | `1..999999999`，同場次嚴格單調遞增報名序號 |
| `C` | `created_at` | **GAS 獨佔硬保護** | 純文字 `@` | 報名寫入時間（`24` 字元 UTC ISO-8601） |
| `D` | `line_sub` | **GAS 獨佔硬保護** | 純文字 `@` | 報名者經驗章 `line_sub`（`^[A-Za-z0-9._-]{1,64}$`，API 永不輸出） |
| `E` | `role` | **GAS 獨佔硬保護** | 純文字 `@` | 報名當下身分快照：`"會員"` 或 `"非會員"` |
| `F` | `amount` | **GAS 獨佔硬保護** | 整數（`NUMBER` `"0"`） | 報名當下應繳標準金額快照（`0..9999999` 非負整數，後續調價或解綁不溯及改寫） |
| `G` | `meal` | **GAS 獨佔硬保護** | 純文字 `@` | 餐飲選項：嚴格 `"葷"` 或 `"素"` |
| `H` | `name` | **GAS 獨佔硬保護** | 純文字 `@` | 參加者真實全名快照（`^[^\u0000-\u001F]{1,100}$`；對外僅經 `GAS-09` 遮罩輸出） |
| `I` | `phone` | **GAS 獨佔硬保護** | **純文字 `@`** | 參加者聯絡手機快照（`^09[0-9]{8}$`，純文字保留前導 `0`，API 永不輸出） |
| `J` | `national_id` | **GAS 獨佔硬保護** | 純文字 `@` | 身分證／證件字號快照（`^[A-Za-z0-9]{6,20}$`，API 永不輸出） |
| `K` | `birthday` | **GAS 獨佔硬保護** | 純文字 `@` | 出生年月日快照（`YYYY-MM-DD`，API 永不輸出） |
| `L` | `emergency_contact` | **GAS 獨佔硬保護** | 純文字 `@` | 緊急聯絡人與電話快照（`1..200` 字元，API 永不輸出） |
| `M` | `last5` | **GAS 獨佔硬保護** | **純文字 `@`** | **前導零匯款末五碼**：未回報為 `""`；回報後強制以 `stringValue` + `@` 純文字儲存 **`^[0-9]{5}$`**（如 `"01234"`、`"00508"`），讀回恆為 5 字元字串，僅本人與幹部可見 |
| `N` | `last5_reported_at` | **GAS 獨佔硬保護** | 純文字 `@` | `""` 或最近一次成功回報／更正末五碼之 UTC ISO-8601 時間 |
| `O` | `admin_action` | **幹部選取 × GAS `CMD-C1` CAS** | 純文字 `@`（非嚴格下拉 `strict: false`） | 合法指令列舉：`{"標記取消", "遞補正取", "確認收款已繳", "重試收款通知"}`（認領中為 `"⏳處理中#<claim_uuid>"`） |
| `P` | `pay_status` | **GAS 獨佔硬保護** | 純文字 `@` | 系統權威報名／繳費狀態：`{"未繳", "對帳中", "已繳", "候補", "取消"}`（`取消` 為單向終態） |
| `Q` | `notify_state` | **GAS 獨佔硬保護** | 純文字 `@` | 收款推播鎖定狀態：`{"EMPTY", "SENDING", "SENT", "FAILED_RETRYABLE", "UNKNOWN_LOCKED"}` |
| `R` | `notify_retry_key` | **GAS 獨佔硬保護** | 純文字 `@` | `""` 或先佔位產生之小寫 UUID v4 `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`（對應 `X-Line-Retry-Key`） |
| `S` | `notified_at` | **GAS 獨佔硬保護** | 純文字 `@` | `""` 或明確推播成功（`SENT`）時寫入之 UTC ISO-8601 時間 |
| `T` | `cmd_epoch` | **GAS 獨佔硬保護** | 整數（`NUMBER` `"0"`） | `0..999999999`（建列初始 `0`，每次指令最終階段同批次原子 `+1`） |
| `U` | `admin_action_result` | **GAS 獨佔硬保護** | 純文字 `@` | 最近一次 `admin_action` 核准或拒絕原因訊息 |

---

### 2.4 `TAB-04 Notifications`（收款通知稽核紀錄分頁，共 8 欄 `A..H`）

- **主鍵（PK）、唯一約束與外鍵關聯**：
  - **主鍵（PK）**：`Col E` **`notify_retry_key`**（每次首次推播 `NTF-T1` 或合法 `4xx` 後重試 `NTF-T5` 均於先佔位階段產生全新唯一小寫 UUID v4，全表唯一不重複）。
  - **次要複合唯一鍵（Unique Key）**：**`(activity_id, seq_no, cmd_epoch)`**（`Cols B, C, D`；每一次推播指令完成世代至多僅對應唯一 1 筆通知稽核列）。
  - **外鍵（FK）**：`(activity_id, seq_no)` 參照 `TAB-03 Registrations (activity_id, seq_no)`。
  - **跨崩潰防重複附加規則**：正常路徑下，`TAB-04` 稽核列與 `TAB-03.cmd_epoch = pre_epoch + 1` 於同一原子 `Spreadsheets.batchUpdate` 一次提交（要麼同時成功，要麼同時未落盤）；步驟 0 崩潰復原收斂殘留 `(CLAIMED, cmd_epoch == pre_epoch, SENDING)` 時，先核對 `TAB-04` 是否已存在相同 `notify_retry_key` 或相同 `(activity_id, seq_no, pre_epoch + 1)`——若尚未存在，於同一原子 `batchUpdate` 同步寫入 `TAB-03 (UNKNOWN_LOCKED, cmd_epoch = pre_epoch + 1)` 與 `TAB-04` 單筆紀錄；若防禦性檢查發現已存在，則僅推進 `TAB-03` 至 `(UNKNOWN_LOCKED, cmd_epoch = pre_epoch + 1)` 而不重複附加，保證任何重試或中斷復原均 **`0` 重複附加**。
- **硬保護範圍**：**整張工作表（Whole-Sheet Protection）完全硬保護**（幹部 `0` 可編輯欄，僅唯讀檢視；僅 `GAS-08`／步驟 0 復原於鎖內跨分頁同批次附加寫入）。

| 欄序 | 欄位名稱（Row 1 Header） | 試算表型別格式 | 欄位值域與脫敏稽核規範 |
| :---: | :--- | :---: | :--- |
| `A` | `log_at` | 純文字 `@` | 稽核寫入時間（`24` 字元 UTC ISO-8601 `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`） |
| `B` | `activity_id` | 純文字 `@` | 活動代碼（外鍵參照 `TAB-03.activity_id`；複合唯一鍵之一） |
| `C` | `seq_no` | 整數（`NUMBER` `"0"`） | 報名序號（`1..999999999`，外鍵參照 `TAB-03.seq_no`；複合唯一鍵之二） |
| `D` | `cmd_epoch` | 整數（`NUMBER` `"0"`） | 產出本筆通知紀錄之完成世代號（`1..999999999`，即 `pre_epoch + 1`；複合唯一鍵之三） |
| `E` | `notify_retry_key` | 純文字 `@` | **本表主鍵（PK，全表唯一）**：本次嘗試使用之小寫 UUID v4（`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`） |
| `F` | `result_type` | 純文字 `@` | 嚴格屬於 **`{"SUCCESS", "FAILED", "UNKNOWN_LOCKED"}`** |
| `G` | `http_status` | 純文字 `@` | HTTP 狀態碼字串（`"200"`、`"409"`、`"400"`、`"401"`、`"403"`、`"404"`、`"429"`、`"500"` 等 `^[1-5][0-9]{2}$`）或 `"NETWORK_EXCEPTION"` / `"EXEC_TERMINATED_RECOVERY"` |
| `H` | `detail_message` | 純文字 `@` | **固定白名單安全常數模板字串**（`1..120` ASCII 字元，嚴格限於第 5.2 節定義之固定常數模板，**絕不串接任何外部 HTTP 回應原文 `message`/`id`、例外 `err.message`、Access Token、Authorization Header、投保個資或末五碼**） |

---

### 2.5 單格權威快照 JSON Schema（`TAB-01.effective_snapshot_json` 與 `TAB-02.effective_member_snapshot_json`）

- **`ActivityEffectiveSnapshot`（`TAB-01` `Col K`，未核准 `Draft` 列為 `""`；核准列須通過以下 Draft 2020-12 Schema 與 `sha256` 驗章）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "ActivityEffectiveSnapshot",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "activity_id", "title", "datetime", "location", "description",
      "effective_max_people", "member_price", "guest_price", "bank_info",
      "status", "snapshot_version", "updated_at", "sha256"
    ],
    "properties": {
      "activity_id": { "type": "string", "minLength": 1, "maxLength": 32, "pattern": "^[^:\\u0000-\\u001F]+$" },
      "title": { "type": "string", "minLength": 1, "maxLength": 200 },
      "datetime": { "type": "string", "minLength": 1, "maxLength": 100 },
      "location": { "type": "string", "minLength": 1, "maxLength": 300 },
      "description": { "type": "string", "minLength": 1, "maxLength": 4000 },
      "effective_max_people": { "type": "integer", "minimum": 1, "maximum": 999999 },
      "member_price": { "type": "integer", "minimum": 0, "maximum": 9999999 },
      "guest_price": { "type": "integer", "minimum": 0, "maximum": 9999999 },
      "bank_info": { "type": "string", "minLength": 1, "maxLength": 1000 },
      "status": { "type": "string", "enum": ["Open", "Closed"] },
      "snapshot_version": { "type": "integer", "minimum": 1, "maximum": 999999999 },
      "updated_at": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" },
      "sha256": { "type": "string", "pattern": "^[A-Za-z0-9+/]{43}=$" }
    }
  }
  ```
  - `activity_id` 額外須滿足 `UTF8_BYTES(activity_id) <= 32`；`sha256` 為固定前 12 鍵按 `required` 順序緊湊 `JSON.stringify` 之 UTF-8 位元組 Base64 `SHA-256`（校驗不符視為損毀快照 Fail-Closed）。

- **`MemberEffectiveSnapshot`（`TAB-02` `Col I`，未核准列為 `""`；核准列須通過以下 Draft 2020-12 Schema 與 `sha256` 驗章）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "MemberEffectiveSnapshot",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "member_id", "name", "phone", "national_id", "birthday",
      "emergency_contact", "snapshot_version", "updated_at", "sha256"
    ],
    "properties": {
      "member_id": { "type": "string", "minLength": 1, "maxLength": 32, "pattern": "^[^:\\u0000-\\u001F]+$" },
      "name": { "type": "string", "minLength": 1, "maxLength": 100, "pattern": "^[^\\u0000-\\u001F]{1,100}$" },
      "phone": { "type": "string", "pattern": "^09[0-9]{8}$" },
      "national_id": { "type": "string", "pattern": "^([A-Za-z0-9]{6,20}|)$" },
      "birthday": { "type": "string", "pattern": "^(\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])|)$" },
      "emergency_contact": { "type": "string", "minLength": 0, "maxLength": 200 },
      "snapshot_version": { "type": "integer", "minimum": 1, "maximum": 999999999 },
      "updated_at": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" },
      "sha256": { "type": "string", "pattern": "^[A-Za-z0-9+/]{43}=$" }
    }
  }
  ```
  - `member_id` 額外須滿足 `UTF8_BYTES(member_id) <= 32`，`birthday` 非空時須為真實曆法日期；`sha256` 為固定前 8 鍵按 `required` 順序緊湊 `JSON.stringify` 之 UTF-8 位元組 Base64 `SHA-256`。

---

## 三、試算表外雙層私密儲存正式 JSON Schema 與容量斷言（`STORE-01` & `STORE-02`）

完全承接並形式化 Gate 3 第 1.1.4 節已定案之零跳脫字元集、各欄數值範圍、序列化後位元組斷言與准入界限（總量最壞 `224,696` UTF-8 Bytes / `448,692` UTF-16 Bytes `< 500,000` Bytes）：

### 3.1 `STORE-01` 會員常駐熱鍵 `BIND_REG:<member_id>` JSON Schema 與寫入前斷言
- **鍵名格式與准入規則**：鍵名為 `"BIND_REG:" + member_id`（`member_id` 非空、禁含 `:` 與控制字元 U+0000..U+001F、`1 <= UTF8_BYTES(member_id) <= 32`，故 `10 <= UTF8_BYTES(key) <= 41`）。新建尚未存在之 `BIND_REG:<member_id>` 前，現有 `BIND_REG:*` 鍵數必須 **`< 300`**（允許總數上限 `300` 筆）；每次配發或預置新碼前，必須滿足 **`cold_count + hot_consumed_hashes.length + (epoch_code_hash !== "" ? 1 : 0) < 4096`**（單會員總上限 `4,096` 筆）。
- **正式 JSON Schema（Draft 2020-12，`additionalProperties: false`）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "BindRegistryRecord",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "status", "active_line_sub", "active_bound_at", "active_bound_ms",
      "bind_epoch", "epoch_code_hash", "hot_consumed_hashes",
      "cold_file_id", "cold_sha256", "cold_count", "cold_ver"
    ],
    "properties": {
      "status": { "type": "string", "enum": ["ACTIVE", "REVOKED"] },
      "active_line_sub": { "type": "string", "pattern": "^([A-Za-z0-9._-]{1,64}|)$" },
      "active_bound_at": { "type": "string", "pattern": "^(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z|)$" },
      "active_bound_ms": { "type": "integer", "minimum": 0, "maximum": 9999999999999 },
      "bind_epoch": { "type": "integer", "minimum": 0, "maximum": 999999999 },
      "epoch_code_hash": { "type": "string", "pattern": "^([A-Za-z0-9+/]{43}=|)$" },
      "hot_consumed_hashes": {
        "type": "array",
        "minItems": 0,
        "maxItems": 4,
        "items": { "type": "string", "pattern": "^[A-Za-z0-9+/]{43}=$" }
      },
      "cold_file_id": { "type": "string", "pattern": "^([A-Za-z0-9_-]{1,64}|)$" },
      "cold_sha256": { "type": "string", "pattern": "^([A-Za-z0-9+/]{43}=|)$" },
      "cold_count": { "type": "integer", "minimum": 0, "maximum": 4096 },
      "cold_ver": { "type": "integer", "minimum": 0, "maximum": 999999999 }
    }
  }
  ```
- **跨欄位不變量與序列化後位元組硬斷言**：
  1. 當 `status === "ACTIVE"` 時，`active_line_sub !== ""`、`active_bound_at !== ""`、`active_bound_ms > 0`、`bind_epoch >= 1`；當 `status === "REVOKED"` 時，`active_line_sub === ""`、`active_bound_at === ""`、`active_bound_ms === 0`、`epoch_code_hash === ""`（`MEM-T0` 預建初值 `bind_epoch = 0`）。
  2. 當 `cold_count === 0` 時，`cold_file_id === ""`、`cold_sha256 === ""`、`cold_ver === 0`；當 `cold_count >= 1` 時，三者均非空／`>= 1`。
  3. **寫入前強制執行位元組斷言**：`json = JSON.stringify(record)` 必須滿足 **`UTF8_BYTES(json) <= 664`** 且 **`UTF8_BYTES(key) + UTF8_BYTES(json) <= 705`**，違反即 Fail-Closed 拋出 `STORAGE_OR_INTERNAL_ERROR` 拒絕寫入。

### 3.2 `STORE-01` 指令認領預誌鍵 `CMD_CLAIM:<table_row_key>` JSON Schema 與寫入前斷言
- **鍵名格式與准入規則**：鍵名嚴格匹配 `^CMD_CLAIM:(REG:[^:\x00-\x1F]{1,32}:[1-9][0-9]{0,8}|MEM:[^:\x00-\x1F]{1,32}|ROW:(MEM|REG):([2-9]|[1-9][0-9]{1,8}))$` 且 **`UTF8_BYTES(key) <= 56`**；新增前檢查現有 `CMD_CLAIM:*` 鍵數 **`< 50`**（允許總數上限 `50` 筆）。
- **正式 JSON Schema（Draft 2020-12，`additionalProperties: false`）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "CommandClaimJournal",
    "type": "object",
    "additionalProperties": false,
    "required": ["claim_uuid", "cmd_value", "pre_epoch", "state"],
    "properties": {
      "claim_uuid": { "type": "string", "pattern": "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" },
      "cmd_value": {
        "type": "string",
        "enum": ["標記取消", "遞補正取", "確認收款已繳", "重試收款通知", "解除綁定", "__INVALID__"]
      },
      "pre_epoch": { "type": "integer", "minimum": 0, "maximum": 999999999 },
      "state": { "type": "string", "enum": ["PRE_CAS", "CLAIMED"] }
    }
  }
  ```
- **寫入前強制位元組斷言**：`json = JSON.stringify(claim)` 必須滿足 **`UTF8_BYTES(json) <= 126`** 且 **`UTF8_BYTES(key) + UTF8_BYTES(json) <= 182`**。

### 3.3 `STORE-01` 系統設定密鑰鍵與 `STORE-02` 按會員私密 Drive 冷檔 JSON Schema
- **`STORE-01` 必填 5 項系統設定鍵正式 JSON Schema（`Store01SystemConfig`，對 `ScriptProperties` 中此 5 鍵構成之投影物件驗證）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "Store01SystemConfig",
    "type": "object",
    "additionalProperties": false,
    "required": [
      "SPREADSHEET_ID",
      "LINE_LOGIN_CHANNEL_ID",
      "LINE_MESSAGING_CHANNEL_ACCESS_TOKEN",
      "BIND_HMAC_SECRET",
      "APP_BUILD_VERSION"
    ],
    "properties": {
      "SPREADSHEET_ID": { "type": "string", "pattern": "^[A-Za-z0-9_-]{10,128}$" },
      "LINE_LOGIN_CHANNEL_ID": { "type": "string", "pattern": "^[0-9]{5,32}$" },
      "LINE_MESSAGING_CHANNEL_ACCESS_TOKEN": {
        "type": "string",
        "minLength": 1,
        "maxLength": 2048,
        "pattern": "^(?!\\s)(?!.*\\s$)[^\\u0000-\\u001F]{1,2048}$"
      },
      "BIND_HMAC_SECRET": {
        "type": "string",
        "minLength": 32,
        "maxLength": 512,
        "pattern": "^[^\\u0000-\\u001F]{32,512}$"
      },
      "APP_BUILD_VERSION": {
        "type": "string",
        "minLength": 1,
        "maxLength": 128,
        "pattern": "^(?!\\s)(?!.*\\s$)[^\\u0000-\\u001F]{1,128}$"
      }
    }
  }
  ```
  - **總位元組與閉包保證**：除逐鍵符合 `Store01SystemConfig`（其中 `APP_BUILD_VERSION` 強制為 `1..128` 字元無首尾空白、無控制字元字串，**與第 4.1 節 API 回應 `$defs.BackendVersion` 值域 100% 閉包一致**）外，5 鍵必須同時滿足 `sum(UTF8_BYTES(key) + UTF8_BYTES(value)) <= 4,096`；任一鍵缺漏、格式／長度不符（例如 `APP_BUILD_VERSION` 超過 `128` 字元或為空）或總位元組超限，一律 Fail-Closed 判定為設定異常並回傳 `ErrorResponse`（`code: "STORAGE_OR_INTERNAL_ERROR"`）。
- **`STORE-02` 冷檔 `member-consumed-<member_id>-v<cold_ver>.json` 正式 JSON Schema**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "MemberConsumedCodeArchive",
    "type": "array",
    "minItems": 1,
    "maxItems": 4096,
    "uniqueItems": true,
    "items": { "type": "string", "pattern": "^[A-Za-z0-9+/]{43}=$" }
  }
  ```
  - **檔案級強制驗證**：原始檔案大小 **`<= 204,800` UTF-8 Bytes（`200 KB`）**、`DriveApp` 權限為 `Access.PRIVATE`／`Permission.NONE`、整檔 UTF-8 位元組之 Base64 SHA-256 嚴格等於 `BIND_REG:<member_id>.cold_sha256`，且陣列長度嚴格等於 `BIND_REG:<member_id>.cold_count`（任一不符即 Fail-Closed 回 `STORAGE_OR_INTERNAL_ERROR`）。

---

## 四、Web App HTTP API 正式 JSON Schema、決定性驗證順序、冪等重送與錯誤行為

### 4.1 傳輸層、`GAS-01` 決定性預檢管線與共用回應 JSON Schema（`$defs` & `ErrorResponse`）

1. **入口端點與平台 HTTP 狀態碼事實**：
   - 入口為 GAS Web App `/exec` URL。GAS `ContentService` 正常回應經 `302` 重導向後固定以 HTTP `200` 傳回 `application/json; charset=utf-8` 本體（無法自訂 HTTP `4xx`/`5xx` 狀態碼）；**所有成功與失敗語意 100% 由 JSON 頂層 `status`（`"success"` 或 `"error"`）與 `error.code` 唯一表達**。
2. **`doGet(e)` URL Query String 決定性路由規則**：
   - 檢查 `params = (e && e.parameters) ? e.parameters : {}` 之鍵名集合 `keys = Object.keys(params)`：
     - `keys.length === 0`（無參數 `GET /exec`），或 `keys.length === 1 && keys[0] === "action" && params.action.length === 1 && params.action[0] === "public_query"` → 委派執行無憑證 `public_query` 唯讀管線（見 4.2 第 1 項）；
     - `keys.length === 1 && keys[0] === "mode" && params.mode.length === 1 && params.mode[0] === "health"` → 執行無鎖系統設定健康檢查（見 4.2 第 0 項）；
     - **其餘任何查詢參數組合**（含夾帶 `id_token`、`userId`、`line_sub`、`seq_no`、`last5`、同時帶 `mode` 與 `action`、單鍵多值或任何其他鍵值）→ **`0` ms 持鎖、`0` 試算表／Drive I/O，立即回傳 `ErrorResponse`（`error.code = "CREDENTIAL_IN_URL_FORBIDDEN"`，`retryable = false`）**。
3. **`doPost(e)` 決定性前置解析、不可信鍵剝除與驗章優先順序（消除任何多重錯誤歧義）**：
   - **Step P1（原始本體與 `action` 列舉檢查）**：要求 `Content-Type: text/plain;charset=utf-8`，`e && e.postData && typeof e.postData.contents === "string"` 且非空、`UTF8_BYTES(e.postData.contents) <= 32,768`、`JSON.parse` 解析結果 `raw` 為純 JSON 物件（`typeof raw === "object" && raw !== null && !Array.isArray(raw)`），且 `typeof raw.action === "string"` 嚴格屬於 `["public_query", "me_query", "bind_member", "register", "report_last5"]`；任一不符立即回傳 **`INVALID_JSON_PAYLOAD`**。
   - **Step P2（`GAS-01` 不可信身分／權限鍵剝除與越權目標標記）**：
     - 先對原始物件記錄布林值 `hasForbiddenTargetKey = ["userId", "line_sub", "target_line_sub", "target_user_id", "target_seq_no"].some(k => Object.prototype.hasOwnProperty.call(raw, k)) || Object.keys(raw).some(k => k.startsWith("target_"))`。
     - 接著依 Gate 4 `GAS-01` 規範，從複本物件 `req` 中**剝除並忽略 4 項前端不可信身分／計價鍵 `{"userId", "line_sub", "role", "price"}`**（絕不採信其值作為呼叫者身分或金額；**除此 4 鍵外之任何未定義額外屬性均不剝除，交由各動作 Request Schema 之 `additionalProperties: false` 嚴格攔截**）。
   - **Step P3（憑證閘門優先執行，鎖外 `0` ms 持鎖）**：
     - 若 `req.action === "public_query"`：若 `Object.prototype.hasOwnProperty.call(req, "id_token") && req.id_token !== null`（含空字串 `""`、任意字串或非字串值），立即回傳 **`INVALID_ID_TOKEN`**（防錯誤憑證靜默降級）。
     - 若 `req.action` 為 4 類需驗章動作（`me_query`、`bind_member`、`register`、`report_last5`）：
       - `!Object.prototype.hasOwnProperty.call(req, "id_token") || req.id_token === null || req.id_token === ""` → 立即回傳 **`AUTH_REQUIRED`**（`AC-02a(1)`、`AC-05b(1)`）；
       - `typeof req.id_token !== "string"` 或 `GAS-02` 向 LINE `/oauth2/v2.1/verify` 驗章失敗 → 立即回傳 **`INVALID_ID_TOKEN`**（`AC-02a(2)`、`AC-05b(2)`；即使同時偽造 `userId` 亦必在此步被攔截）。
   - **Step P4（各動作 Request JSON Schema、`additionalProperties: false` 與鎖外欄位格式檢核）**：按 4.2 各動作定義之確定性順序檢核；通過後才呼叫 `GAS-03` `LockService.getScriptLock().waitLock(30000)`（逾時未取鎖立即回傳 **`LOCK_TIMEOUT_BUSY`**，`retryable: true`）。

4. **全端點共用 JSON Schema 元件（`CommonApiDefs`）與統一錯誤回應 Schema（`ErrorResponse`）**：
   - 所有成功與錯誤回應均強制通過 `GAS-09` 白名單重建與禁止鍵名斷言後輸出。
   - **`backend_version` 決定性取值與閉包規則**：讀取 `STORE-01.APP_BUILD_VERSION`——所有 **`SuccessResponse`**（含 `GET ?mode=health` 與 5 項業務動作）強制要求 `STORE-01` 通過第 3.3 節 `Store01SystemConfig` 驗證（故 `APP_BUILD_VERSION` 必滿足 `BackendVersion`：`1..128` 字元無首尾空白與控制字元；若 `APP_BUILD_VERSION` 缺漏、為空、含控制字元或長度 `> 128`，一律禁止回傳 `SuccessResponse`，改走 `STORAGE_OR_INTERNAL_ERROR` 錯誤回應）；所有 **`ErrorResponse`** 若 `APP_BUILD_VERSION` 可讀且符合 `BackendVersion` 則填入該值，否則（含 `ScriptProperties` 讀取失敗或 `APP_BUILD_VERSION` 長度 `> 128`／格式不符）一律固定填入 **`"unconfigured"`**，確保成功與失敗回應 100% 符合 `BackendVersion` Schema。
   ```json
   {
     "$schema": "https://json-schema.org/draft/2020-12/schema",
     "$id": "https://hiking-club.local/schemas/api-common.schema.json",
     "$defs": {
       "BackendVersion": {
         "type": "string",
         "minLength": 1,
         "maxLength": 128,
         "pattern": "^(?!\\s)(?!.*\\s$)[^\\u0000-\\u001F]{1,128}$"
       },
       "IsoUtc24": { "type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" },
       "NonEmptyMaskedName": {
         "type": "string",
         "minLength": 1,
         "maxLength": 100,
         "pattern": "^(Ｏ|[^\\u0000-\\u001F]Ｏ[^\\u0000-\\u001F]*)$"
       },
       "ErrorCode": {
         "type": "string",
         "enum": [
           "CREDENTIAL_IN_URL_FORBIDDEN",
           "INVALID_JSON_PAYLOAD",
           "AUTH_REQUIRED",
           "INVALID_ID_TOKEN",
           "LOCK_TIMEOUT_BUSY",
           "NO_ACTIVE_ACTIVITY",
           "ACTIVITY_CLOSED",
           "INVALID_INPUT",
           "ALREADY_BOUND_MEMBER",
           "BIND_VERIFICATION_FAILED",
           "MEMBER_AUTHORITY_ANOMALY",
           "INCOMPLETE_MEMBER_PROFILE",
           "DUPLICATE_REGISTRATION",
           "FORBIDDEN_TARGET_OVERRIDE",
           "INVALID_LAST5_FORMAT",
           "INVALID_PAY_STATUS_FOR_LAST5",
           "REGISTRATION_NOT_FOUND",
           "STORAGE_OR_INTERNAL_ERROR"
         ]
       },
       "ActivityPublic": {
         "type": "object",
         "additionalProperties": false,
         "required": [
           "activity_id", "title", "datetime", "location", "description",
           "effective_max_people", "member_price", "guest_price", "bank_info", "status"
         ],
         "properties": {
           "activity_id": { "type": "string", "minLength": 1, "maxLength": 32, "pattern": "^[^:\\u0000-\\u001F]+$" },
           "title": { "type": "string", "minLength": 1, "maxLength": 200 },
           "datetime": { "type": "string", "minLength": 1, "maxLength": 100 },
           "location": { "type": "string", "minLength": 1, "maxLength": 300 },
           "description": { "type": "string", "minLength": 1, "maxLength": 4000 },
           "effective_max_people": { "type": "integer", "minimum": 1, "maximum": 999999 },
           "member_price": { "type": "integer", "minimum": 0, "maximum": 9999999 },
           "guest_price": { "type": "integer", "minimum": 0, "maximum": 9999999 },
           "bank_info": { "type": "string", "minLength": 1, "maxLength": 1000 },
           "status": { "type": "string", "enum": ["Open", "Closed"] }
         }
       },
       "ActivityStats": {
         "type": "object",
         "additionalProperties": false,
         "required": ["confirmed_count", "waitlist_count", "confirmed_meat_count", "confirmed_veg_count"],
         "properties": {
           "confirmed_count": { "type": "integer", "minimum": 0, "maximum": 999999 },
           "waitlist_count": { "type": "integer", "minimum": 0, "maximum": 999999999 },
           "confirmed_meat_count": { "type": "integer", "minimum": 0, "maximum": 999999 },
           "confirmed_veg_count": { "type": "integer", "minimum": 0, "maximum": 999999 }
         }
       },
       "PublicParticipant": {
         "type": "object",
         "additionalProperties": false,
         "required": ["seq_no", "masked_name", "role", "meal", "pay_status"],
         "properties": {
           "seq_no": { "type": "integer", "minimum": 1, "maximum": 999999999 },
           "masked_name": { "$ref": "#/$defs/NonEmptyMaskedName" },
           "role": { "type": "string", "enum": ["會員", "非會員"] },
           "meal": { "type": "string", "enum": ["葷", "素"] },
           "pay_status": { "type": "string", "enum": ["未繳", "對帳中", "已繳", "候補"] }
         }
       },
       "PersonalRegistrationSummary": {
         "type": "object",
         "additionalProperties": false,
         "required": ["seq_no", "role", "meal", "amount", "pay_status", "last5"],
         "properties": {
           "seq_no": { "type": "integer", "minimum": 1, "maximum": 999999999 },
           "role": { "type": "string", "enum": ["會員", "非會員"] },
           "meal": { "type": "string", "enum": ["葷", "素"] },
           "amount": { "type": "integer", "minimum": 0, "maximum": 9999999 },
           "pay_status": { "type": "string", "enum": ["未繳", "對帳中", "已繳", "候補", "取消"] },
           "last5": { "type": "string", "pattern": "^([0-9]{5}|)$" }
         }
       },
       "ErrorResponse": {
         "type": "object",
         "additionalProperties": false,
         "required": ["status", "backend_version", "error"],
         "properties": {
           "status": { "const": "error" },
           "backend_version": { "$ref": "#/$defs/BackendVersion" },
           "error": {
             "type": "object",
             "additionalProperties": false,
             "required": ["code", "message", "retryable"],
             "properties": {
               "code": { "$ref": "#/$defs/ErrorCode" },
               "message": { "type": "string", "minLength": 1, "maxLength": 500 },
               "retryable": { "type": "boolean" }
             }
           }
         }
       }
     }
   }
   ```
   - **`ErrorResponse` 跨欄硬不變量**：`error.retryable === true` **若且唯若** `error.code === "LOCK_TIMEOUT_BUSY"`（其餘 17 種錯誤碼之 `retryable` 恆為 `false`）；`error.message` 為繁體中文安全說明，嚴禁包含內部堆疊、`SPREADSHEET_ID`、密鑰或任何個資。

---

### 4.2 健康檢查端點與五項核心 API 動作正式 Request / Response JSON Schema

#### 0. `GET ?mode=health` — 無憑證系統設定健康檢查端點
- **觸發方式**：僅限 `GET <GAS_EXEC_URL>?mode=health`（無 Request Body；若帶任何額外 Query 參數依 4.1 第 2 點回 `CREDENTIAL_IN_URL_FORBIDDEN`）。
- **鎖與儲存存取行為**：
  - **零排隊鎖**：**不呼叫 `LockService.getScriptLock()`**（`0` ms 鎖等待，永不與試算表交易競爭，亦永不回傳 `LOCK_TIMEOUT_BUSY`）。
  - **唯讀 `STORE-01` 設定完整性檢查（`0` 次 Sheets API 呼叫、`0` 次 Drive I/O、`0` 寫入）**：唯讀讀取 `PropertiesService.getScriptProperties()`，嚴格依第 3.3 節 **`Store01SystemConfig` JSON Schema** 逐欄檢核 5 項必填系統設定鍵（`SPREADSHEET_ID`、`LINE_LOGIN_CHANNEL_ID`、`LINE_MESSAGING_CHANNEL_ACCESS_TOKEN`、`BIND_HMAC_SECRET`、`APP_BUILD_VERSION`——**明確包含 `APP_BUILD_VERSION` 長度必須為 `1..128` 字元且無首尾空白與控制字元，與 `BackendVersion` 完全一致**）及 5 鍵總位元組 `sum(UTF8_BYTES(key) + UTF8_BYTES(value)) <= 4,096`（回應中**絕不輸出**前 4 項密鑰／ID 值）。
- **Success Response JSON Schema（`HealthSuccessResponse`，Draft 2020-12）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "HealthSuccessResponse",
    "type": "object",
    "additionalProperties": false,
    "required": ["status", "backend_version", "service", "checked_at"],
    "properties": {
      "status": { "const": "success" },
      "backend_version": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/BackendVersion" },
      "service": { "const": "hiking-club-gas" },
      "checked_at": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/IsoUtc24" }
    }
  }
  ```
  - **成功回應範例**：
    ```json
    {
      "status": "success",
      "backend_version": "git-f7b69d5-v1",
      "service": "hiking-club-gas",
      "checked_at": "2026-12-08T09:00:00.000Z"
    }
    ```
- **異常／設定不合規失敗行為**：凡 `ScriptProperties` 讀取拋出例外、5 項必填設定鍵缺漏任一項、任一鍵違反 `Store01SystemConfig`（**含 `APP_BUILD_VERSION` 為空、含首尾空白／控制字元或長度 `> 128` 字元**、`BIND_HMAC_SECRET` `< 32` 或 `> 512` 字元等）或 5 鍵總位元組 `> 4,096`，**健康檢查一律判定為失敗（絕不回傳 `status: "success"`）**，經 `GAS-09` 回傳標準 `ErrorResponse`（`status: "error"`、`backend_version`: 僅當 `APP_BUILD_VERSION` 本身符合 `BackendVersion` 時填入該值，否則固定填 **`"unconfigured"`**、`error.code: "STORAGE_OR_INTERNAL_ERROR"`、`error.retryable: false`）。
- **冪等性**：純記憶體／`ScriptProperties` 唯讀檢查，完全冪等。

---

#### 1. `public_query` — 公開當期活動、統計與去識別化名冊查詢
- **入口**：`POST` JSON 本體，或無憑證 `GET /exec`、`GET /exec?action=public_query`。
- **Request JSON Schema（`PublicQueryRequest`，於 `doPost` Step P2 剝除 4 不可信鍵且 Step P3 攔截非 `null` `id_token` 後套用）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "PublicQueryRequest",
    "type": "object",
    "additionalProperties": false,
    "required": ["action"],
    "properties": {
      "action": { "const": "public_query" },
      "id_token": { "type": "null" }
    }
  }
  ```
  - **決定性錯誤映射**：(a) 含非 `null` 之 `id_token`（含 `""` 或任何型別非空值）→ Step P3 回 `INVALID_ID_TOKEN`；(b) 夾帶任何未列於 `properties` 之額外屬性（如 `seq_no`、`meal`、`last5`）→ `additionalProperties: false` 回 `INVALID_INPUT`；(c) 取鎖逾時 → `LOCK_TIMEOUT_BUSY`；(d) `TAB-01` 無有效 `Open` 或 `Closed` 快照 → `NO_ACTIVE_ACTIVITY`。
- **Success Response JSON Schema（`PublicQuerySuccessResponse`，Draft 2020-12）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "PublicQuerySuccessResponse",
    "type": "object",
    "additionalProperties": false,
    "required": ["status", "backend_version", "activity", "stats", "participants"],
    "properties": {
      "status": { "const": "success" },
      "backend_version": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/BackendVersion" },
      "activity": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/ActivityPublic" },
      "stats": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/ActivityStats" },
      "participants": {
        "type": "array",
        "items": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/PublicParticipant" }
      }
    }
  }
  ```
  - `participants[]` 按 `seq_no` 嚴格升冪排序，排除 `pay_status === "取消"` 之列；`stats.confirmed_count === stats.confirmed_meat_count + stats.confirmed_veg_count` 且等於 `participants` 中 `pay_status` 屬於 `{"未繳", "對帳中", "已繳"}` 之筆數，`stats.waitlist_count` 等於 `pay_status === "候補"` 之筆數。
  - **成功回應範例**：
    ```json
    {
      "status": "success",
      "backend_version": "git-f7b69d5-v1",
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
- **冪等性**：持鎖執行步驟 0 自癒後唯讀查詢，重複呼叫冪等。

---

#### 2. `me_query` — 本人綁定狀態、本人當期報名摘要與公開名冊同步查詢
- **入口**：僅限 `POST`。
- **Request JSON Schema（`MeQueryRequest`，於 Step P2 剝除 4 不可信鍵與 Step P3 `GAS-02` 驗章通過後套用）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "MeQueryRequest",
    "type": "object",
    "additionalProperties": false,
    "required": ["action", "id_token"],
    "properties": {
      "action": { "const": "me_query" },
      "id_token": { "type": "string", "minLength": 1 }
    }
  }
  ```
  - **決定性錯誤映射**：(a) 缺 `id_token`／`null`／`""` → `AUTH_REQUIRED`；(b) `id_token` 非字串或驗章失敗 → `INVALID_ID_TOKEN`；(c) 夾帶除 4 項已剝除不可信鍵外之任何額外屬性（如 `seq_no`、`last5`）→ `INVALID_INPUT`；(d) 取鎖逾時 → `LOCK_TIMEOUT_BUSY`；(e) 無當期活動快照 → `NO_ACTIVE_ACTIVITY`。
- **Success Response JSON Schema（`MeQuerySuccessResponse`，Draft 2020-12）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "MeQuerySuccessResponse",
    "type": "object",
    "additionalProperties": false,
    "required": ["status", "backend_version", "activity", "stats", "participants", "me"],
    "properties": {
      "status": { "const": "success" },
      "backend_version": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/BackendVersion" },
      "activity": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/ActivityPublic" },
      "stats": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/ActivityStats" },
      "participants": {
        "type": "array",
        "items": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/PublicParticipant" }
      },
      "me": {
        "type": "object",
        "additionalProperties": false,
        "required": ["is_member", "masked_name", "applicable_price", "registration"],
        "properties": {
          "is_member": { "type": "boolean" },
          "masked_name": {
            "type": "string",
            "maxLength": 100,
            "pattern": "^(|Ｏ|[^\\u0000-\\u001F]Ｏ[^\\u0000-\\u001F]*)$"
          },
          "applicable_price": { "type": "integer", "minimum": 0, "maximum": 9999999 },
          "registration": {
            "oneOf": [
              { "type": "null" },
              { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/PersonalRegistrationSummary" }
            ]
          }
        }
      }
    }
  }
  ```
  - **`me` 跨欄位與 `me.masked_name` 完整 `2 × 2` 決定性來源規則**：
    1. **會員資格與適用單價**：當 `caller_sub` 於 `TAB-02` 通過 `VALID_MEMBER_BINDING` 時，`me.is_member = true`、`me.applicable_price = activity.member_price`；否則（含從未綁定、已解綁或解綁半提交暫態 Fail-Closed，`AC-02e(1)(2)`），`me.is_member = false`、`me.applicable_price = activity.guest_price`。
    2. **本人目標報名列 `targetRegistrationRow` 選取**：於 `TAB-03` 當期 `activity.activity_id` 下篩選 `line_sub === caller_sub` 之列——若存在 `pay_status !== "取消"` 之有效列，選取該唯一列（映射為 `me.registration`）；否則若存在一筆以上 `pay_status === "取消"` 之歷史列，選取 `seq_no` 最大之最新 `取消` 列（映射為 `me.registration`）；若當期完全無任何紀錄，`me.registration = null`。
    3. **`me.masked_name` 全狀態唯一取值表（窮盡所有 `(me.is_member, me.registration)` 組合）**：
       - **情況 A（`me.is_member === true`，不論 `me.registration` 為 `null` 或非 `null`）**：`me.masked_name = NameMasker(memberSnapshot.name)`（固定取自 `TAB-02` 該員核准 `effective_member_snapshot_json.name` 之遮罩值，必非空且符合 `NonEmptyMaskedName`）。
       - **情況 B（`me.is_member === false && me.registration !== null`，含未綁定訪客已報名、原會員報名後遭幹部解除綁定、或未綁定者當期僅有歷史 `取消` 紀錄）**：`me.masked_name = NameMasker(targetRegistrationRow.name)`（**固定取自上述第 2 點選出之當期目標報名列 `TAB-03.name` 報名姓名快照遮罩值**，絕不讀取 `TAB-02` 名冊姓名，亦絕不為空字串，必符合 `NonEmptyMaskedName`）。
       - **情況 C（`me.is_member === false && me.registration === null`，未綁定且當期活動完全無任何報名紀錄）**：`me.masked_name` **固定為空字串 `""`**。
  - **完整成功回應範例 A（已報名非會員，`me.registration` 為物件）**：
    ```json
    {
      "status": "success",
      "backend_version": "git-f7b69d5-v1",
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
      ],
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
  - **完整成功回應範例 B（當期尚未報名之訪客／非會員，`me.registration` 為 `null`）**：
    ```json
    {
      "status": "success",
      "backend_version": "git-f7b69d5-v1",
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
        "confirmed_count": 0,
        "waitlist_count": 0,
        "confirmed_meat_count": 0,
        "confirmed_veg_count": 0
      },
      "participants": [],
      "me": {
        "is_member": false,
        "masked_name": "",
        "applicable_price": 1100,
        "registration": null
      }
    }
    ```

---

#### 3. `bind_member` — 首次／解綁後重新綁定社員資格（`MEM-T1`，獨立於當期活動狀態）
- **入口**：僅限 `POST`（不依賴 `TAB-01` 是否有當期活動或 `Open`/`Closed` 狀態）。
- **Request JSON Schema（`BindMemberRequest`，於 Step P2 剝除 4 不可信鍵與 Step P3 `GAS-02` 驗章通過後套用）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "BindMemberRequest",
    "type": "object",
    "additionalProperties": false,
    "required": ["action", "id_token", "name", "phone", "bind_code"],
    "properties": {
      "action": { "const": "bind_member" },
      "id_token": { "type": "string", "minLength": 1 },
      "name": { "type": "string", "minLength": 1, "maxLength": 120 },
      "phone": { "type": "string", "minLength": 10, "maxLength": 32 },
      "bind_code": { "type": "string", "minLength": 6 }
    }
  }
  ```
- **決定性驗證順序與重送／冪等語意**：
  1. **鎖外 Step P3**：`AUTH_REQUIRED` / `INVALID_ID_TOKEN`。
  2. **鎖外 Step P4（Schema 與正規化格式檢核）**：不滿足 `BindMemberRequest`（含缺漏欄位、型別非字串、夾帶額外屬性）、或 `!/^[^\u0000-\u001F]{1,100}$/.test(name.trim())`、`!/^09[0-9]{8}$/.test(normalizePhone(phone))`、`!/^[A-Za-z0-9]{6,}$/.test(bind_code.trim())` → 立即回傳 **`INVALID_INPUT`**。
  3. **取鎖與步驟 0 `MEM-H1`**：`waitLock(30000)` 逾時回 **`LOCK_TIMEOUT_BUSY`**；進鎖後先執行 `MEM-H1`（若前次同碼綁定於試算表三欄完整落盤前中斷，`MEM-H1` 自動清空殘留三欄並保留原 `effective_bind_code`，使本次持同一原碼**重送可成功完成綁定**，`AC-02e(2)`）。
  4. **鎖內重複綁定檢查**：若 `TAB-02` 已存在任一列 `line_sub === caller_sub`（含通過 `VALID_MEMBER_BINDING` 之已綁定列，或異常殘留列）→ 回傳 **`ALREADY_BOUND_MEMBER`**（`AC-02b(5)`）。
  5. **鎖內三因子配對與防重放核驗**：搜尋 `UNBOUND_ISSUED` 列滿足 `snapshot.name === name.trim() && snapshot.phone === normalizePhone(phone) && row.effective_bind_code === bind_code.trim()` 且該碼雜湊不在已消費集合內；查無相符列（含錯碼、已消費舊碼、預置未解綁新碼或目標列已綁他人）→ 統一回傳 **`BIND_VERIFICATION_FAILED`**（`AC-02b(1)(2)(4)`、`AC-02d`、`AC-02e(3)`）。
- **Success Response JSON Schema（`BindMemberSuccessResponse`，Draft 2020-12）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "BindMemberSuccessResponse",
    "type": "object",
    "additionalProperties": false,
    "required": ["status", "backend_version", "binding"],
    "properties": {
      "status": { "const": "success" },
      "backend_version": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/BackendVersion" },
      "binding": {
        "type": "object",
        "additionalProperties": false,
        "required": ["is_member", "masked_name", "bound_at"],
        "properties": {
          "is_member": { "const": true },
          "masked_name": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/NonEmptyMaskedName" },
          "bound_at": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/IsoUtc24" }
        }
      }
    }
  }
  ```
  - **成功回應範例**：
    ```json
    {
      "status": "success",
      "backend_version": "git-f7b69d5-v1",
      "binding": {
        "is_member": true,
        "masked_name": "林Ｏ豪",
        "bound_at": "2026-12-08T08:05:00.000Z"
      }
    }
    ```

---

#### 4. `register` — 送出當期活動單筆本人報名（`REG-T1` / `REG-T2`）
- **入口**：僅限 `POST`。
- **Request JSON Schema（`RegisterRequest`，於 Step P2 剝除 `{"userId","line_sub","role","price"}` 4 鍵與 Step P3 `GAS-02` 驗章通過後套用）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "RegisterRequest",
    "type": "object",
    "additionalProperties": false,
    "required": ["action", "id_token", "meal"],
    "properties": {
      "action": { "const": "register" },
      "id_token": { "type": "string", "minLength": 1 },
      "meal": { "type": "string", "enum": ["葷", "素"] },
      "name": { "type": "string", "maxLength": 120 },
      "phone": { "type": "string", "maxLength": 32 },
      "national_id": { "type": "string", "maxLength": 32 },
      "birthday": { "type": "string", "maxLength": 32 },
      "emergency_contact": { "type": "string", "maxLength": 220 }
    }
  }
  ```
  - **額外屬性與型別嚴格處置**：因 `additionalProperties: false`，凡請求夾帶 `seq_no`、`pay_status`、`amount`、`last5`、`notify_state`、`is_member` 等任何未列於 `properties`（且不在 Step P2 4 鍵剝除清單）之欄位，或 `meal` 缺漏／非 `{"葷", "素"}`，或任一選填個資欄傳入 `null`／數字／布林／物件／超長字串，皆於鎖外 Step P4 確定性拒絕並回傳 **`INVALID_INPUT`**。
- **鎖內決定性檢核順序與重送防呆語意**：
  1. **取鎖與步驟 0 自癒**：`waitLock(30000)` 逾時回 **`LOCK_TIMEOUT_BUSY`**；進鎖執行步驟 0 自癒。
  2. **當期活動狀態檢查**：無有效 `Open`/`Closed` 活動快照回 **`NO_ACTIVE_ACTIVITY`**；`activity.status === "Closed"` 回 **`ACTIVITY_CLOSED`**（`AC-03a(1)`）。
  3. **會員權威一致性檢查**：若 `TAB-02` 存在 `line_sub === caller_sub` 但未通過 `VALID_MEMBER_BINDING` 之異常列，Fail-Closed 回 **`MEMBER_AUTHORITY_ANOMALY`**（`REG-X9`）。
  4. **同場次重複報名攔截**：若 `TAB-03` 同 `activity.activity_id` 下已存在 `line_sub === caller_sub && pay_status !== "取消"` 之列，立即回傳 **`DUPLICATE_REGISTRATION`**（既有列 100% 不變，`AC-03c(1)`）。
  5. **依權威身分分流核驗 5 項投保個資**：
     - **已綁定 `會員`**：忽略請求內自帶之 `name`、`phone`、`national_id`、`birthday`、`emergency_contact`，100% 讀取 `TAB-02` 該員 `effective_member_snapshot_json`；若任一欄為空或格式不合法（`name.trim()` 匹配 `^[^\u0000-\u001F]{1,100}$`、`phone` 匹配 `^09[0-9]{8}$`、`national_id` 匹配 `^[A-Za-z0-9]{6,20}$`、`birthday` 合法曆法日期 `YYYY-MM-DD`、`emergency_contact.trim()` `1..200` 字元），回傳 **`INCOMPLETE_MEMBER_PROFILE`**（`AC-03a(3)`）。
     - **未綁定 `非會員`**：強制要求請求內同時提供上述 5 欄且經 `trim`／`normalizePhone`／`normalizeBirthday` 後全數符合同一格式規則；缺任一欄或格式不符即回傳 **`INVALID_INPUT`**（`AC-03a(2)`）。
  6. **名額與防插隊判定**：當 `confirmed_count < activity.effective_max_people && waitlist_count === 0` 時指派 `pay_status = "未繳"`，否則指派 `pay_status = "候補"`（`last5 = ""`）。
- **Request 範例（會員／非會員）與 Success Response JSON Schema（`RegisterSuccessResponse`，Draft 2020-12）**：
  - 會員 Request：`{ "action": "register", "id_token": "<LIFF_OIDC_ID_TOKEN>", "meal": "葷" }`
  - 非會員 Request：`{ "action": "register", "id_token": "<LIFF_OIDC_ID_TOKEN>", "meal": "素", "name": "王美", "phone": "0922-111-222", "national_id": "A223456789", "birthday": "1992-05-10", "emergency_contact": "王父 0911000111" }`
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "RegisterSuccessResponse",
    "type": "object",
    "additionalProperties": false,
    "required": ["status", "backend_version", "registration"],
    "properties": {
      "status": { "const": "success" },
      "backend_version": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/BackendVersion" },
      "registration": {
        "type": "object",
        "additionalProperties": false,
        "required": ["seq_no", "role", "meal", "amount", "pay_status", "last5"],
        "properties": {
          "seq_no": { "type": "integer", "minimum": 1, "maximum": 999999999 },
          "role": { "type": "string", "enum": ["會員", "非會員"] },
          "meal": { "type": "string", "enum": ["葷", "素"] },
          "amount": { "type": "integer", "minimum": 0, "maximum": 9999999 },
          "pay_status": { "type": "string", "enum": ["未繳", "候補"] },
          "last5": { "const": "" }
        }
      }
    }
  }
  ```
  - **成功回應範例**：
    ```json
    {
      "status": "success",
      "backend_version": "git-f7b69d5-v1",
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

---

#### 5. `report_last5` — 回報或更正本人前導零匯款末五碼（`REG-T3` / `REG-T4`）
- **入口**：僅限 `POST`。
- **Request JSON Schema（`ReportLast5Request`，描述通過前置越權與格式檢查之合法輸入結構）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "ReportLast5Request",
    "type": "object",
    "additionalProperties": false,
    "required": ["action", "id_token", "last5"],
    "properties": {
      "action": { "const": "report_last5" },
      "id_token": { "type": "string", "minLength": 1 },
      "last5": { "type": "string", "pattern": "^[0-9]{5}$" },
      "seq_no": { "type": "integer", "minimum": 1, "maximum": 999999999 }
    }
  }
  ```
  - **`seq_no` 選填欄位精確型別規約**：`seq_no` 為選填欄位（前端預設不傳，完全由後端依 `caller_sub` 定位本人紀錄）；若請求包含 `seq_no` 屬性，其 JSON 型別**必須為正整數 `integer`（`1..999999999`）**——傳入 `null`、字串 `"2"`、浮點數 `2.5`、`<= 0` 或 `> 999999999` 皆不允許，確定性回傳 **`INVALID_INPUT`**。
- **決定性驗證與錯誤優先順序（精確覆蓋 `AC-05a` 與 `AC-05b(1)`～`(12)` 無歧義）**：
  1. **鎖外 Step P3（憑證驗章）**：缺漏／`null`／`""` `id_token` → **`AUTH_REQUIRED`**（`AC-05b(1)`）；非字串或驗章失敗 → **`INVALID_ID_TOKEN`**（`AC-05b(2)`）。
  2. **鎖外 Step P4a（越權目標覆寫鍵攔截）**：若 Step P2 記錄之 `hasForbiddenTargetKey === true`（原始請求夾帶 `userId`、`line_sub` 或任何 `target_*` 鍵）→ 立即回傳 **`FORBIDDEN_TARGET_OVERRIDE`**（`AC-05b(5)`）。
  3. **鎖外 Step P4b（額外屬性與 `seq_no` 型別檢核）**：若 `req` 含有 `{"action", "id_token", "last5", "seq_no"}` 以外之任何額外屬性，或含有 `seq_no` 但不滿足 `typeof req.seq_no === "number" && Number.isInteger(req.seq_no) && req.seq_no >= 1 && req.seq_no <= 999999999` → 立即回傳 **`INVALID_INPUT`**。
  4. **鎖外 Step P4c（`last5` 5 碼純文字格式檢核）**：若未帶 `last5`、`typeof req.last5 !== "string"`（如數值 `1234` 或 `null`）或不匹配 `^[0-9]{5}$`（如四碼 `"1234"`、六碼 `"012345"`、含字母 `"0123A"`、含空白 `"012 4"`）→ 立即回傳 **`INVALID_LAST5_FORMAT`**（`AC-05b(6)`～`(9)`）。
  5. **取鎖與當期活動狀態檢核**：`waitLock(30000)` 逾時回 **`LOCK_TIMEOUT_BUSY`**；進鎖執行步驟 0 自癒後，無當期活動快照回 **`NO_ACTIVE_ACTIVITY`**；`activity.status === "Closed"` 回 **`ACTIVITY_CLOSED`**（`AC-05b(3)`）。
  6. **鎖內本人目標列歸屬與 `pay_status` 資格檢核**：
     - 查詢 `TAB-03` 當期 `activity.activity_id` 下 `line_sub === caller_sub` 之所有列 `callerAllRows` 與其中 `pay_status !== "取消"` 之唯一有效列 `callerActiveRow`；
     - 若請求帶有選填 `seq_no`（`req.seq_no !== undefined`）且（`!callerActiveRow` 或 `callerActiveRow.seq_no !== req.seq_no`）→ **即使呼叫者本人另有其他報名列或處於 `候補`/`取消`，仍一律回傳 `FORBIDDEN_TARGET_OVERRIDE`**（`AC-05b(5)`）；
     - 若 `callerAllRows.length === 0` → 回傳 **`REGISTRATION_NOT_FOUND`**（`AC-05b(4)`）；
     - 若 `!callerActiveRow`（僅有 `取消` 列，`AC-05b(12)`）或 `callerActiveRow.pay_status` 為 `"候補"`（`AC-05b(10)`）或 `"已繳"`（`AC-05b(11)`）→ 回傳 **`INVALID_PAY_STATUS_FOR_LAST5`**；
     - 當 `callerActiveRow.pay_status` 為 `"未繳"` 或 `"對帳中"` 時，以單一 `Spreadsheets.batchUpdate` 將該列 `last5` 以純文字 `@` + `stringValue` 寫入 `req.last5`、更新 `last5_reported_at` 並設 `pay_status = "對帳中"`。
- **冪等語意**：於活動 `Open` 且本人列為 `未繳` 或 `對帳中` 時，以相同 `"01234"` 重送或以新 `"00508"` 更正均為冪等覆寫該純文字格並維持 `pay_status = "對帳中"`。
- **Success Response JSON Schema（`ReportLast5SuccessResponse`，Draft 2020-12）**：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "ReportLast5SuccessResponse",
    "type": "object",
    "additionalProperties": false,
    "required": ["status", "backend_version", "registration"],
    "properties": {
      "status": { "const": "success" },
      "backend_version": { "$ref": "https://hiking-club.local/schemas/api-common.schema.json#/$defs/BackendVersion" },
      "registration": {
        "type": "object",
        "additionalProperties": false,
        "required": ["seq_no", "role", "meal", "amount", "pay_status", "last5"],
        "properties": {
          "seq_no": { "type": "integer", "minimum": 1, "maximum": 999999999 },
          "role": { "type": "string", "enum": ["會員", "非會員"] },
          "meal": { "type": "string", "enum": ["葷", "素"] },
          "amount": { "type": "integer", "minimum": 0, "maximum": 9999999 },
          "pay_status": { "const": "對帳中" },
          "last5": { "type": "string", "pattern": "^[0-9]{5}$" }
        }
      }
    }
  }
  ```
  - **Request / Success Response 範例**：
    - Request：`{ "action": "report_last5", "id_token": "<LIFF_OIDC_ID_TOKEN>", "last5": "01234" }`
    - Response：
      ```json
      {
        "status": "success",
        "backend_version": "git-f7b69d5-v1",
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
| **`AUTH_REQUIRED`** | `false` | 4 類需驗章動作（`me_query`、`bind_member`、`register`、`report_last5`）未帶 `id_token`、傳入 `null` 或傳入空字串 `""` | `AC-02a(1)`、`AC-05b(1)` |
| **`INVALID_ID_TOKEN`** | `false` | `id_token` 非字串或向 LINE `/oauth2/v2.1/verify` 驗章失敗／過期／`aud` 不符／網路異常／`sub` 不符 `^[A-Za-z0-9._-]{1,64}$`，或於 `public_query` 夾帶非 `null` 之 `id_token` | `AC-02a(2)`、`AC-05b(2)` |
| **`LOCK_TIMEOUT_BUSY`** | **`true`** | `LockService.getScriptLock().waitLock(30000)` 等待 `30` 秒仍未取得全域排隊鎖（無任何寫入，提示稍後重試） | Gate 3 4.1 |
| **`NO_ACTIVE_ACTIVITY`** | `false` | `TAB-01` 無任何有效 `effective_snapshot_json` 處於 `Open` 或 `Closed`（空表或僅有 `Draft` 列）時呼叫 `public_query`、`me_query`、`register` 或 `report_last5` | `AC-01b(2)` |
| **`ACTIVITY_CLOSED`** | `false` | 當期活動 `status == "Closed"` 時呼叫 `register` 或 `report_last5` | `AC-01b(1)`、`AC-03a(1)`、`AC-05b(3)`、`AC-06b(3)` |
| **`INVALID_INPUT`** | `false` | 違反各動作 Request JSON Schema（必填欄位缺漏、型別或長度錯誤、夾帶除 4 項已剝除不可信鍵外之任何未定義額外屬性如 `register` 多帶 `seq_no`／`pay_status`、`report_last5` 選填 `seq_no` 非 `1..999999999` 正整數）、餐飲非 `{"葷","素"}`、手機正規化不符 `^09[0-9]{8}$`、非會員 5 項投保個資缺漏或格式不合法，或 `bind_code` 空值／格式不符 `^[A-Za-z0-9]{6,}$` | `AC-02b(1)(2)`、`AC-03a(2)` |
| **`ALREADY_BOUND_MEMBER`** | `false` | `bind_member` 呼叫者 `caller_sub` 已綁定於名冊任一列 | `AC-02b(5)`、`MEM-X4` |
| **`BIND_VERIFICATION_FAILED`** | `false` | `bind_member` 格式合法但找不到同時滿足「姓名＋正規化手機＋有效未消費 `effective_bind_code` 相符且該列未綁定」之名冊列（含錯碼、已作廢舊碼、預置未解綁碼或目標列已綁他人，統一訊息防列舉） | `AC-02b(1)(2)(4)`、`AC-02d`、`AC-02e(3)` |
| **`MEMBER_AUTHORITY_ANOMALY`** | `false` | `register` 時名冊存在 `line_sub == caller_sub` 但未通過 `VALID_MEMBER_BINDING`（`REG-X9` Fail-Closed） | `INV-06`、`REG-X9` |
| **`INCOMPLETE_MEMBER_PROFILE`** | `false` | 已綁定 `會員` 呼叫 `register` 時，其名冊 `effective_member_snapshot_json` 缺漏身分證、生日、緊急聯絡人等任一投保必要欄位或格式不符 | `AC-03a(3)` |
| **`DUPLICATE_REGISTRATION`** | `false` | 同場次同一 `caller_sub` 已存在 `pay_status != "取消"` 之報名紀錄時再次送出 `register` | `AC-03c(1)`、`INV-05` |
| **`FORBIDDEN_TARGET_OVERRIDE`** | `false` | `report_last5` 請求夾帶 `userId`、`line_sub`、`target_*` 或非屬呼叫者本人當期有效目標列之 `seq_no` | `AC-05b(5)` |
| **`INVALID_LAST5_FORMAT`** | `false` | `report_last5` 缺漏 `last5`、`last5` 非字串或不符 `^[0-9]{5}$` | `AC-05b(6)`～`(9)` |
| **`INVALID_PAY_STATUS_FOR_LAST5`** | `false` | `report_last5` 呼叫者本人當期紀錄處於 `候補`、`已繳` 或僅有 `取消` 紀錄 | `AC-05b(10)`～`(12)` |
| **`REGISTRATION_NOT_FOUND`** | `false` | `report_last5` 呼叫者本人於當期活動無任何報名紀錄 | `AC-05b(4)` |
| **`STORAGE_OR_INTERNAL_ERROR`** | `false` | `GET ?mode=health` 偵測 `STORE-01` 5 項系統設定鍵缺漏／長度不符／超 `4,096` B、`ScriptProperties`／私密 Drive 冷檔 `cold_sha256` 校驗失敗、配額超限、單格權威快照 `sha256` 損毀、`GAS-09` 輸出斷言攔截或其他未預期內部錯誤（回傳通用脫敏訊息） | Gate 3 1.1.4、`AC-01b(2)` |

---

## 五、外部 LINE 官方平台介面 Request / Response 正式合約（Outbound LINE API Contracts）

### 5.1 LINE `id_token` 官方驗章介面（`GAS-02` 鎖外呼叫）

- **Outbound HTTP Request**：
  - **Method & Endpoint**：`POST https://api.line.me/oauth2/v2.1/verify`
  - **Headers**：`Content-Type: application/x-www-form-urlencoded`
  - **Body（Form-Urlencoded，嚴格僅此 2 參數）**：`id_token=<encodeURIComponent(id_token)>&client_id=<encodeURIComponent(LINE_LOGIN_CHANNEL_ID)>`
  - **呼叫選項**：`UrlFetchApp.fetch(url, { method: "post", contentType: "application/x-www-form-urlencoded", payload, muteHttpExceptions: true })`（外層包覆 `try / catch`）。
- **Inbound Success Response JSON Schema（`LineIdTokenVerifySuccessResponse`，Draft 2020-12）**：
  - 因 LINE OIDC Verify 端點除核心必填聲明外，會依授權範圍附帶 `iat`、`amr`、`name`、`picture`、`email`、`auth_time` 等選填屬性，故 Schema 明確設定 **`additionalProperties: true`**（允許 LINE 回傳選填聲明，但 **`GAS-02` 驗章通過後僅提取 `sub` 單一欄位並立即丟棄其餘所有屬性，絕不儲存或信任回應內之 `name`/`email` 等個資**）：
  ```json
  {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "title": "LineIdTokenVerifySuccessResponse",
    "type": "object",
    "additionalProperties": true,
    "required": ["iss", "sub", "aud", "exp"],
    "properties": {
      "iss": { "const": "https://access.line.me" },
      "sub": { "type": "string", "pattern": "^[A-Za-z0-9._-]{1,64}$" },
      "aud": { "type": "string", "pattern": "^[0-9]{5,32}$" },
      "exp": { "type": "integer", "minimum": 1, "maximum": 99999999999 },
      "iat": { "type": "integer", "minimum": 0, "maximum": 99999999999 }
    }
  }
  ```
- **Inbound 錯誤／非 JSON 回應與決定性判定規則**：
  1. LINE 失敗回應通常為 HTTP `400`／`401` JSON `{"error": string, "error_description"?: string}`，亦可能於閘道異常時回傳 `429`／`5xx`、空本體或非 JSON HTML。
  2. **唯一通過條件**：`UrlFetchApp.fetch` 未拋出例外、HTTP 狀態碼嚴格等於 `200`、回應 UTF-8 文字經 `JSON.parse` 成功解析為純 JSON 物件（非陣列、非 `null`）、通過上述 `LineIdTokenVerifySuccessResponse` Schema（若 `iat` 存在但非非負整數亦視為違反 Schema 拒絕），且同時滿足執行期斷言 **`parsed.aud === LINE_LOGIN_CHANNEL_ID`**（字串完全相等）與 **`parsed.exp * 1000 > Date.now()`**。
  3. **失敗與非 JSON 處置**：違反上述任一條件（含非 `200` 狀態碼、`JSON.parse` 失敗、空字串／HTML 非 JSON 本體、必填欄位缺漏／型別不符、過期或網路例外），`GAS-02` 一律丟棄外部回應內容（不寫入日誌、不外洩至客戶端）並確定性回傳 **`ErrorResponse`（`error.code = "INVALID_ID_TOKEN"`，`retryable = false`）**。

---

### 5.2 LINE Messaging API 收款確認單向推播介面（`GAS-08` 鎖內先佔位 `SENDING` 後呼叫）

- **Outbound HTTP Request**：
  - **Method & Endpoint**：`POST https://api.line.me/v2/bot/message/push`
  - **Headers**：
    - `Authorization: Bearer <LINE_MESSAGING_CHANNEL_ACCESS_TOKEN>`
    - `Content-Type: application/json; charset=UTF-8`
    - `X-Line-Retry-Key: <notify_retry_key>`（小寫 UUID v4，與第 1 階段落盤至 `TAB-03.notify_retry_key` 完全一致）
  - **Outbound Request Body JSON Schema（`LinePushMessageRequest`，Draft 2020-12，`additionalProperties: false`）**：
    ```json
    {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "title": "LinePushMessageRequest",
      "type": "object",
      "additionalProperties": false,
      "required": ["to", "messages"],
      "properties": {
        "to": { "type": "string", "pattern": "^[A-Za-z0-9._-]{1,64}$" },
        "messages": {
          "type": "array",
          "minItems": 1,
          "maxItems": 1,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["type", "text"],
            "properties": {
              "type": { "const": "text" },
              "text": { "type": "string", "minLength": 1, "maxLength": 2000 }
            }
          }
        }
      }
    }
    ```
  - **固定訊息模板（零敏感個資，展開後長度恆 `<= 450` 字元 `< 2000`）**：
    ```json
    {
      "to": "U1234567890abcdef1234567890abcdef",
      "messages": [
        {
          "type": "text",
          "text": "【登山社收款確認】活動：12月大屯主峰連走\n報名序號：#2（王Ｏ）\n確認金額：NT$ 1100\n對帳狀態：已繳費完成，感謝您的報名！"
        }
      ]
    }
    ```
- **Inbound Response JSON Schemas（成功／錯誤本體結構）與非 JSON 容錯定案**：
  - **成功／冪等重送本體 Schema（`LinePushAcceptedBody`，HTTP `200` 或 `409`）**：LINE Push 成功通常回傳 `{ "sentMessages": [{ "id": "...", "quoteToken": "..." }] }` 或空物件 `{}`；`409` 冪等重送可能附帶 `message` 欄位，故定義如下：
    ```json
    {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "title": "LinePushAcceptedBody",
      "type": "object",
      "additionalProperties": true,
      "properties": {
        "sentMessages": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": true,
            "required": ["id"],
            "properties": {
              "id": { "type": "string", "minLength": 1, "maxLength": 128 },
              "quoteToken": { "type": "string" }
            }
          }
        },
        "message": { "type": "string" }
      }
    }
    ```
  - **錯誤本體 Schema（`LinePushErrorBody`，HTTP `4xx`／`5xx` JSON 回應）**：
    ```json
    {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "title": "LinePushErrorBody",
      "type": "object",
      "additionalProperties": true,
      "required": ["message"],
      "properties": {
        "message": { "type": "string", "minLength": 1 },
        "details": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": true,
            "properties": {
              "message": { "type": "string" },
              "property": { "type": "string" }
            }
          }
        }
      }
    }
    ```
- **HTTP 狀態碼與非 JSON／異常本體至 `TAB-03`／`TAB-04` 之唯一決定性映射（HTTP 狀態碼優先鐵律）**：
  - **為什麼必須以 HTTP 狀態碼為唯一投遞狀態判準**：一旦 LINE 回傳 HTTP `200` 或 `409`，代表訊息已獲 LINE 伺服器受理投遞；即使回應本體為空字串、非 JSON 或不符合 `LinePushAcceptedBody`，**絕不可因本體解析失敗而誤判為 `FAILED_RETRYABLE`**（否則重試將發送第 2 則訊息違反 `INV-07` 至多一次保證）。
  - **五類完整映射表（零外部字串落盤鐵律：`TAB-04.detail_message` 與 `TAB-03.admin_action_result` 100% 僅由內部固定常數模板與 3 位數整數 `code` 組成，完全丟棄外部回應 `message`/`details`/`id` 與例外 `err.message` 原文，從結構上杜絕任何憑證或敏感內容落盤）**：
    1. **HTTP `200` 或 HTTP `409`（不論本體是否為合法 JSON）** → `TAB-03.notify_state = "SENT"`、寫入 `notified_at`（`iso24`）；`TAB-04.result_type = "SUCCESS"`、`http_status = String(code)`；若本體通過 `LinePushAcceptedBody` JSON Schema 驗證則固定寫入 `detail_message = "LINE push accepted (HTTP " + code + ", valid JSON ack)"`，否則固定寫入 `"LINE push accepted (HTTP " + code + ", non-JSON or empty ack)"`。
    2. **HTTP `400`、`401`、`403`、`404`（明確拒絕受理、保證 `0` 則投遞）** → `TAB-03.notify_state = "FAILED_RETRYABLE"`、`notified_at = ""`；`TAB-04.result_type = "FAILED"`、`http_status = String(code)`；若本體通過 `LinePushErrorBody` JSON Schema 驗證則丟棄外部 `parsed.message` 原文並固定寫入 `detail_message = "LINE rejected pre-delivery (HTTP " + code + ", JSON error body discarded)"`，若本體為空或非 JSON／不符 Schema 則固定寫入 `"LINE rejected pre-delivery (HTTP " + code + ", non-JSON or empty body)"`。
    3. **HTTP `429`、`5xx` 或其他未列 HTTP 狀態碼（不論本體是否為 JSON）** → `TAB-03.notify_state = "UNKNOWN_LOCKED"`、`notified_at = ""`；`TAB-04.result_type = "UNKNOWN_LOCKED"`、`http_status = String(code)`、`detail_message = "LINE uncertain outcome locked (HTTP " + code + ")"`（永久禁止重送，`INV-07`）。
    4. **`UrlFetchApp.fetch` 拋出網路／執行期例外（丟棄 `err.message` 原文）** → `TAB-03.notify_state = "UNKNOWN_LOCKED"`、`notified_at = ""`；`TAB-04.result_type = "UNKNOWN_LOCKED"`、`http_status = "NETWORK_EXCEPTION"`、`detail_message = "LINE push network/runtime exception; locked against retry"`。
    5. **撞上 GAS `360s` 執行硬限中斷後由後續行程步驟 0 無外呼補償收斂** → `TAB-03.notify_state = "UNKNOWN_LOCKED"`、`notified_at = ""`；`TAB-04.result_type = "UNKNOWN_LOCKED"`、`http_status = "EXEC_TERMINATED_RECOVERY"`、`detail_message = "Recovered interrupted SENDING claim; locked against retry"`。

---

## 六、與 Gate 1–4 規格完整性追溯檢核

- **Gate 1（`REQ-01`～`REQ-07`、`AC-01a`～`AC-07c`、`OUT-01`～`OUT-05`）**：全部 10 項活動欄位、4 項統計、5 欄公開遮罩名冊、前導零手機與 5 碼末五碼純文字保護、4 類驗章動作 8 組憑證錯誤、12 組末五碼異常與越權攔截、三種解綁配碼順序及至多一次推播合約均已一對一定案，無自助取消或超範圍端點。
- **Gate 2–4（狀態機、單格快照、原子 CAS、雙層容量上界與白名單閘門）**：四張分頁欄位順序與連續硬保護區塊、`CMD-C1`／`CODE-CAS-CLEAR`／`CMD-H1`、`STORE-01`（`<= 705` B / `<= 182` B）與 `STORE-02`（`<= 200` KB）JSON 結構及 `GAS-09` 輸出鍵名集合完全對齊，無任何未定義行為。
