# Gate 2 — 領域名詞、角色權限、狀態機與允許／禁止轉移定義（Domain Definitions & State Machines）

> **目前專案狀態聲明**：本文件依據已合併入 `main` 之 Gate 1 需求規格（`docs/01-requirements.md`），嚴格定義本版（v1）之領域核心名詞、角色權限邊界、各實體狀態機、合法／非法狀態轉移條件（含併發競爭與異常邊界）及全域狀態不變量。**截至本文件提交時，僅 Gate 0 與 Gate 1 已合併；Gate 3（系統架構）至 Gate 7（實測驗收）以及所有前端、LINE LIFF、Google Apps Script（GAS）與私密試算表均屬「待實作／未驗收」狀態**，未撰寫任何應用程式碼，亦未引用 `archive/unverified-prototype-359d46f/` 封存原型作為依據。

---

## 一、領域核心名詞定義（Domain Glossary）

本系統所有後續規格（Gate 3–5）、程式實作（Gate 6）與實測驗收（Gate 7）均須嚴格採用以下唯一定義，不得混用或自行擴張語意：

| 分類 | 標準名詞（識別稱謂） | 精確定義與判定／計算規則 | 對應 Gate 1 需求 |
| :--- | :--- | :--- | :--- |
| **身分與綁定** | **LINE 帳號唯一識別（`line_sub`）** | 由前端自 LINE LIFF 取得 `id_token` 送交後端，經後端向 LINE 官方驗證服務驗章成功後取回之使用者唯一主體識別碼（Subject Identifier）。前端自行傳入之任何未驗章 `userId` 一律視為不可信輸入並予忽略／拒絕。 | `REQ-02` |
| **身分與綁定** | **正規化聯絡手機（Normalized Phone）** | 將原始輸入去除空白與半形連字號 `-` 後之純 ASCII 數字字串（台灣行動電話格式 `^09[0-9]{8}$`，共 10 碼並保留前導 `0`）。所有儲存格寫入強制採純文字格式；首次會員綁定比對時，輸入值與名冊值均先經此正規化再做完全相等比對（例如 `0912-345-678` 正規化為 `0912345678`）。 | `REQ-02`、`REQ-03` |
| **身分與綁定** | **私密一次性綁定碼（`bind_code`：`configured_bind_code` → `effective_bind_code`）與條件式原子清碼（`CODE-CAS-CLEAR`）** | 會務幹部於名冊輸入欄 `configured_bind_code` 配發、經名冊觸發器（或 `CMD-H1` 補償巡檢）於全域鎖內核驗去首尾空白後格式符合 **`^[A-Za-z0-9]{6,}$`**（至少 6 碼、無長度上限之純 ASCII 英數字串，不含空白）且雜湊不在 `consumed_code_hashes` 內後，寫入受保護權威欄 `effective_bind_code` 之私密綁定碼。`MEM-T1` 線上綁定**僅讀取並比對非空之權威欄 `effective_bind_code`**（字元完全一致）。**嚴禁對幹部可編輯之 `configured_bind_code` 呼叫盲目 `setValue("")`**：任何清除已消費舊碼或格式不符輸入碼之操作（`MEM-H1`、`MEM-T0`、`MEM-T1`、`MEM-T2`、`MEM-T3`）均強制採用 **`CODE-CAS-CLEAR`**——僅針對當下讀得且確屬「格式不符或 `SHA256(trim(raw_val)) ∈ consumed_code_hashes`」之特定原始字串 `raw_val`，呼叫 Google Sheets API `Spreadsheets.batchUpdate` 單格原子 `FindReplaceRequest(find = raw_val, replacement = "", matchEntireCell: true, matchCase: true, searchByRegex: false, includeFormulas: false)`；因「合法且未曾消費之新碼」集合與「非法或已消費舊碼」集合**完全互斥（交集為空）**，幹部於清碼前任何微秒併發填入之合法未消費新碼在試算表伺服器端必回傳 `occurrencesChanged == 0` **100% 原封不動保留絕不被誤清**（且若回傳 `0`，持鎖執行緒立即於同鎖重讀並依當前狀態啟用或預置該新碼；若新 `onEdit` 漏發亦由 `CMD-H1` 自動巡檢收斂）。 | `REQ-02`、`REQ-06` |
| **身分與綁定** | **伺服器綁定權威註冊表與硬保護權威欄（`BINDING_REGISTRY` + `bind_epoch` + `bind_sig`）** | 為徹底封死手填冒充、解綁重放與 UI 改格競態，系統建立三項不可繞過之權威控制：<br>1. **硬性工作表保護（Hard Range Protection，GAS 擁有者專屬寫入）**：私密試算表由 GAS 系統權威帳號持有所有權；名冊所有權威欄（單格個資快照 `effective_member_snapshot_json`、鏡像顯示欄 `effective_member_id`／`effective_name`／`effective_phone`／`effective_national_id`／`effective_birthday`／`effective_emergency_contact`、`effective_bind_code`、`line_sub`、`bound_at`、`bind_sig`、`cmd_epoch`、`member_audit_result`）均設為**僅 GAS 系統權威帳號可寫入之硬保護範圍**，授權幹部僅能編輯輸入與指令欄（`configured_*`、`member_action`），**完全不具權威欄之改格或修改保護／驗證規則權限**；<br>2. **試算表外伺服器權威註冊表（`BINDING_REGISTRY`）**：存於試算表外 GAS 私密伺服器儲存區，依 `effective_member_id` 記錄 `{ status: "ACTIVE" \| "REVOKED", active_line_sub, active_bound_at, active_bound_ms, bind_epoch, epoch_code_hash, consumed_code_hashes[] }`（`bind_epoch` 於每次 `MEM-T1` 或 `MEM-T2` 嚴格 `+1`；一旦試算表三綁定欄與 `ACTIVE` 吻合，`epoch_code_hash` 即永久併入 `consumed_code_hashes` 禁止再次預置或啟用）；<br>3. **系統簽章欄（`bind_sig`）**：僅由 `MEM-T1` 於鎖內寫入 `HMAC-SHA256(BIND_HMAC_SECRET, effective_member_id + "\|" + line_sub + "\|" + bound_at + "\|" + bind_epoch)`。 | `REQ-02`、`REQ-06` |
| **身分與綁定** | **當下會員身分（Current Membership Role）與鎖內序列化解綁** | 所有查詢、綁定與報名交易均於**全域排隊鎖**內僅讀取名冊硬保護權威欄（個資與 `effective_member_id` 僅解析單格 `effective_member_snapshot_json`）與 `BINDING_REGISTRY`，核驗 **`VALID_MEMBER_BINDING(row, caller_sub)`**（必須**同時滿足**：(a) `effective_member_snapshot_json` 校驗有效且 `member_id` 與 `row.line_sub` 非空且全表唯一、`row.line_sub == caller_sub`、`row.bound_at != ""`、`row.effective_bind_code == ""`；(b) `BINDING_REGISTRY[member_id]` 存在且 **`status == "ACTIVE"`**、`active_line_sub == row.line_sub`、`active_bound_at == row.bound_at`；(c) `row.bind_sig` 與代入當前 `reg.bind_epoch` 計算之 HMAC 完全相符）：<br>- **鎖內同步權威解綁（`MEM-T2`）**：幹部執行解綁時，於 `member_action` 選取 `解除綁定`（並可於 `configured_bind_code` 填新碼），由 GAS 觸發器（或 `CMD-H1` 定時補償巡檢）取得同一全域排隊鎖後，依 `CMD-C1` 先以單格原子 `CAS-CLAIM` 將 `member_action` 認領替換為唯一權杖 `"⏳處理中#<claim_uuid>"`，**於單一原子交易內同步將 `BINDING_REGISTRY` 設為 `REVOKED`（`bind_epoch += 1`）、清空 `line_sub`／`bound_at`／`bind_sig` 並以單格原子 `CAS-CLEAR`（僅匹配該 `"⏳處理中#<claim_uuid>"`）清除 `member_action`**，因此所有名冊解綁與線上報名（`REG-T1`）完全經由同一全域排隊鎖嚴格序列化，且 `line_sub` 清空瞬間舊世代已同步完成不可逆撤銷（零未撤銷過渡窗、零重放路徑、零清格覆寫新指令）；<br>- **判定結果**：(1) 唯一 1 列通過 `VALID_MEMBER_BINDING` → **`會員`**（適用 `effective_member_price`）；(2) 全表 `0` 列含 `row.line_sub == caller_sub` → **`非會員`**（適用 `effective_guest_price`）；(3) 存在 `>= 1` 列含 `row.line_sub == caller_sub` 但未通過 `VALID_MEMBER_BINDING` → **Fail-Closed**：查詢不認定為 `會員`，線上報名與綁定回傳 `status = "error"` 拒絕。 | `REQ-02`、`REQ-03`、`REQ-06` |
| **身分與綁定** | **投保必要個資（Insurance PII）** | 辦理旅行平安險所需之 5 項個人敏感欄位：`真實姓名`、`聯絡手機`、`身分證字號`、`出生年月日`、`緊急聯絡人與電話`。採**「單向寫入私密試算表、任何 API 永不回傳」**保護原則。已綁定 `會員` 報名時，於全域排隊鎖內僅自通過 `VALID_MEMBER_BINDING` 之唯一名冊列讀取其單格原子核准個資快照 `effective_member_snapshot_json`（對應鏡像至 `effective_name`、`effective_phone`、`effective_national_id`、`effective_birthday`、`effective_emergency_contact`）寫入報名快照（若任一權威欄位缺漏則拒絕報名）；`非會員` 報名時須於請求完整填報。 | `REQ-02`、`REQ-03`、`REQ-04`、`REQ-06` |
| **活動與容量** | **幹部設定欄 vs. 系統權威欄（單格 JSON 原子快照與硬保護）** | 私密試算表由 GAS 系統權威帳號擁有，將三張核心表全面分離為「幹部可編輯輸入／指令區」與「僅 GAS 可寫入之硬保護系統權威區」：<br>1. **活動設定表**：幹部編輯 10 項 `configured_*` 輸入欄；GAS 於全域鎖內全有全無核驗通過後，以**單一硬保護儲存格 `effective_snapshot_json`（含全部 10 項生效值、單調版本號與 SHA256 校驗碼）之單格寫入（`setValue`）作為唯一不可分割原子提交點**，再鏡像投影至 10 項 `effective_*` 硬保護顯示欄與 `config_audit_result`（投影中途崩潰由 `ACT-H1` 自癒補齊，所有查詢與報名**僅解析讀取單格 `effective_snapshot_json`**，徹底杜絕多欄部分落盤之新舊混合讀取）。<br>2. **會員名冊表**：幹部僅編輯 `configured_*`（會員編號、5 項個資、`configured_bind_code`）與 `member_action` 指令欄（`解除綁定`）；GAS 於全域鎖內以單格 `effective_member_snapshot_json` 原子提交核准個資並鏡像至 `effective_*`，另維護硬保護欄 `effective_bind_code`、`line_sub`、`bound_at`、`bind_sig`、`cmd_epoch`、`member_audit_result`。<br>3. **報名明細表**：幹部僅選取 `admin_action` 指令欄；`seq_no`、`pay_status`、`notify_state`、`notify_retry_key`、`notified_at`、`cmd_epoch`、`admin_action_result` 均為硬保護權威欄。<br>4. **全表零盲目覆寫與單格原子 CAS 原則**：全系統所有「幹部可編輯且 GAS 亦不寫入」之設定欄（活動 10 項 `configured_*`、名冊 6 項個資 `configured_*`）GAS 僅唯讀絕不改寫；全系統**僅有之 3 個「幹部可編輯 × GAS 會清除」共用格**——指令格 `admin_action`、`member_action` 與配碼輸入格 `configured_bind_code`——**全面禁用盲目 `setValue("")`**，指令格強制走 **`CMD-C1`（`CAS-CLAIM` + 同批次 `CAS_LOCK` + `CAS-CLEAR`）**，配碼格強制走 **`CODE-CAS-CLEAR`（僅匹配特定非法／已消費原始字串之單格原子 `FindReplaceRequest`）**，搭配 **`CMD-H1` 定時補償巡檢**，從儲存引擎層徹底根除併發改選／新填配碼被覆寫與觸發器漏發掉單。 | `REQ-01`、`REQ-02`、`REQ-06`、`REQ-07` |
| **活動與容量** | **當期活動（Current Activity）** | 系統對外服務之目標活動列，**僅解析各列單格權威快照 `effective_snapshot_json`** 內之系統權威開放狀態（`status`，鏡像至顯示欄 `effective_status`）唯一決定：(1) 若存在唯一一列快照校驗有效且 `status == Open`，該列即為當期活動；(2) 若全表無 `status == Open` 之列，但存在至少一列快照校驗有效且 `status == Closed`，取**最後一列** `status == Closed` 之活動列作為截止展示對象；(3) 若全表無任何有效快照為 `Open` 或 `Closed` 之活動列（例如空表或僅有 `effective_snapshot_json` 為空白之 `Draft` 草稿列），視為「無當期活動」並回傳明確錯誤。 | `REQ-01`、`OUT-02` |
| **活動與容量** | **生效正取名額上限（`effective_max_people`）** | 當期活動經全域鎖核准並原子提交於單格 `effective_snapshot_json.max_people`（鏡像至顯示欄 `effective_max_people`）之正取人數上限（正整數 `>= 1`）。幹部修改 `configured_max_people` 時，唯有整筆滿足 `VALID_ACTIVITY_CONFIG`（含正整數且 `>= 當下同場次有效正取人數`）方能更新 `effective_snapshot_json`；未執行、寫入前中斷或核驗失敗期間維持原快照值不變。 | `REQ-01`、`REQ-03`、`REQ-06` |
| **報名與統計** | **報名序號（`seq_no`）** | 同一 `activity_id` 下，新報名紀錄於全域排隊鎖內成立並附加寫入時，由系統指派之嚴格單調遞增正整數（`1, 2, 3, ...`）。**即使後續任何紀錄轉為 `取消`，既有與後續紀錄之 `seq_no` 亦永不重用、永不重排**；`取消` 後重新報名者一律取得當下隊尾之全新更大 `seq_no`。 | `REQ-03`、`REQ-04`、`REQ-06` |
| **報名與統計** | **報名身分與應繳金額快照（Registration Snapshot）** | 報名成立寫入當下固定記錄於該報名列之身分（`會員`／`非會員`）、應繳標準金額（`member_price` 或 `guest_price`）及投保個資快照。後續活動調整費用或名冊解綁**不溯及既往改寫**已成立報名列之快照金額（候補遞補為正取時亦沿用該列報名時記錄之應繳標準金額；若屬冒綁爭議列則由幹部標記 `取消`）。 | `REQ-02`、`REQ-03`、`REQ-06` |
| **報名與統計** | **有效正取人數（Effective Confirmed Count）** | 同場次活動中，系統權威狀態 `pay_status` 屬於 **`{未繳, 對帳中, 已繳}`** 三態之一之報名紀錄總筆數（`pay_status` 為 `候補` 或 `取消` 者一律不計入）。其中 `正取葷食人數` 與 `正取素食人數` 為上述有效正取集合內分別依餐飲為 `葷`、`素` 之子集計數（兩者總和恆等於 `有效正取人數`）。 | `REQ-01`、`REQ-03`、`REQ-06` |
| **報名與統計** | **當期候補人數與第 1 順位候補** | 同場次活動中 `pay_status == 候補` 之報名紀錄總筆數稱為**當期候補人數**；在所有 `pay_status == 候補` 之紀錄中，**`seq_no` 最小**之唯一一筆紀錄定義為當下**第 1 順位候補**（First-in-Line Waitlisted Record）。 | `REQ-01`、`REQ-03`、`REQ-06` |
| **報名與統計** | **本人當期目標報名紀錄（Caller Target Record）** | 針對攜帶有效 `id_token` 之呼叫者 `(activity_id, line_sub)`：(1) 若存在非 `取消` 紀錄（`pay_status IN {未繳, 對帳中, 已繳, 候補}`，依不變量至多 1 筆），以**該筆非 `取消` 紀錄**為本人當期目標報名紀錄（供本人狀態查詢及末五碼回報定位，絕不被同帳號先前已 `取消` 之舊列遮蔽）；(2) 若無非 `取消` 紀錄但有歷史 `取消` 紀錄，本人狀態查詢回傳 `seq_no` 最大之最新一筆 `取消` 紀錄（此時允許重新報名，但拒絕末五碼回報）；(3) 若完全無紀錄，視為當期未報名。 | `REQ-03`、`REQ-04`、`REQ-05` |
| **去識別與對帳** | **遮罩姓名（Masked Name）** | 後端對公開名冊與本人摘要輸出之去識別化姓名（先去除原始真實姓名首尾空白後依字元數轉換）：1 字姓名轉為 `Ｏ`（`陳` → `Ｏ`）；2 字姓名遮罩第 2 字（`王美` → `王Ｏ`）；3 字（含）以上姓名固定遮罩第 2 字並保留第 1 字與第 3 字起全部字元（`林志豪` → `林Ｏ豪`、`歐陽修明` → `歐Ｏ修明`）。 | `REQ-04` |
| **去識別與對帳** | **匯款帳號末五碼（`last5`）** | 正取山友轉帳後回報之本人匯款帳戶末 5 碼，格式嚴格限定為 **5 碼純 ASCII 數字（`^[0-9]{5}$`）**，允許前導零（如 `01234`、`00508`）。試算表儲存格強制以純文字儲存，讀回恆為 5 字元字串，僅限呼叫者本人與私密試算表授權幹部可見。 | `REQ-04`、`REQ-05`、`REQ-06` |
| **併發與通知** | **全域排隊鎖、單格權杖原子 CAS 指令消費與失敗補償協定（Global Queue Lock、`CMD-C1` & `CMD-H1`）** | 後端針對所有權威欄讀寫交易強制取得同一全系統互斥鎖；針對幹部於鎖外 UI 編輯之指令格（`admin_action`、`member_action`，設為非嚴格下拉驗證 `strict: false` 以允許寫入處理權杖，且試算表 API 寫入平台保證不觸發 `onEdit`），**全面禁止非原子之「先 `getValue()` 再 `setValue("")`」**，改以 Google Sheets API v4 `Spreadsheets.batchUpdate`（官方保證同一 `batchUpdate` 內所有子請求全有全無原子生效）於試算表伺服器端執行不可分割之原子 Compare-and-Swap（CAS）：<br>1. **鎖內持久化預誌、同批次臨時保護鎖格與單格原子認領（`CMD-C1a` / `CAS-CLAIM` — 消除跨儲存區預誌中斷視窗）**：任何觸發器或 `CMD-H1` 進入全域排隊鎖後，先執行步驟 0 崩潰復原（見第 4 點），再依不可變主鍵定位目標列並讀取指令格 `C`。若 `C` 非空且不以 `"⏳處理中#"` 開頭（認領前若幹部自行將草稿 `CmdA` 改為 `CmdB`，以格內當前值 `CmdB` 為準；若改回 `""` 視為撤回），先於 `ScriptProperties` 寫入 `CMD_CLAIM:<row_key> = { claim_uuid, cmd_value, pre_epoch: row.cmd_epoch, state: "PRE_CAS" }`，隨即對試算表發送**單一原子 `Spreadsheets.batchUpdate`（內含 2 個不可分割子請求）**：<br>   - 子請求 (i)：對單格 `C` 執行 `FindReplaceRequest(find = cmd_value, replacement = "⏳處理中#" + claim_uuid, matchEntireCell: true, matchCase: true, searchByRegex: false, includeFormulas: false)`；<br>   - 子請求 (ii)：同批次對單格 `C` 新增臨時硬保護範圍 `AddProtectedRangeRequest(description = "CAS_LOCK:" + claim_uuid, warningOnly: false, editors = [GAS 擁有者])`（於 `state = "CLAIMED"` 落盤前暫時凍結單格 `C`，確保若處理器於寫入 `CLAIMED` 前崩潰，幹部絕不可能覆寫抹除格內認領證據）；<br>   - 收到回應後：若 `occurrencesChanged == 1`，**嚴格先將 `CMD_CLAIM:<row_key>.state` 持久化寫為 `"CLAIMED"` 完成後，才呼叫 `DeleteProtectedRangeRequest` 解除該格臨時保護**（僅耗時數十毫秒，故後續數秒業務執行與外部推播期間幹部仍可隨時於該格併發改選下一指令）；若 `occurrencesChanged == 0`（`batchUpdate` 前一微秒幹部已改選他值 `Cmd2`，該值已被同批次 `CAS_LOCK` 原封不動凍結於格內），**嚴格先刪除 `ScriptProperties` 內之 `PRE_CAS` 完成後，才呼叫 `DeleteProtectedRangeRequest` 解除 `CAS_LOCK`** 並於同鎖立即重讀認領 `Cmd2`；<br>2. **鎖內單次原子提交與完成標記置尾鐵律（`CMD-C1b` — 杜絕世代已推進但副作用未落盤）**：針對已 `CLAIMED` 之 `cmd_value` 執行狀態核驗與轉移時，**`cmd_epoch = pre_epoch + 1` 必須與該指令之最終試算表權威欄位變更置於同一次原子 `Spreadsheets.batchUpdate` 提交（嚴禁先推進 `cmd_epoch` 後再寫入 `effective_bind_code`、`pay_status`、`notify_state` 或 `Notifications` 稽核列）**——單階段轉移（`MEM-T2` 試算表側、`REG-T5`、`REG-T8`、各拒絕攔截）於單一 `batchUpdate` 一次提交全部目標權威欄與 `cmd_epoch = pre_epoch + 1`；兩階段外部推播（`NTF-T1`／`NTF-T5`）於第 1 階段僅原子寫入 `(pay_status = 已繳, notify_state = SENDING, notify_retry_key)`（**保持 `cmd_epoch == pre_epoch` 不變**），待外部呼叫返回後於第 3 階段以單一原子 `batchUpdate` 同步提交最終 `notify_state`、`notified_at`、`Notifications` 分頁紀錄列、`admin_action_result` 與 `cmd_epoch = pre_epoch + 1`；<br>3. **唯一權杖原子比對清除與同鎖接續迴圈（`CMD-C1c` / `CAS-CLEAR` — 零覆寫保證）**：落盤後對單格 `C` 呼叫 `Spreadsheets.batchUpdate` `FindReplaceRequest(find = "⏳處理中#" + claim_uuid, replacement = "", matchEntireCell: true, matchCase: true, searchByRegex: false, includeFormulas: false)` 並刪除 `CMD_CLAIM:<row_key>`：<br>   - 因任何幹部下拉指令（含**再次輸入完全相同之指令字串**、改選不同指令或 `A → B → A`）皆絕不可能等於含隨機 UUID 之 `"⏳處理中#" + claim_uuid"`，故在 `CLAIMED` 解鎖後至 `CAS-CLEAR` 完成前任何微秒幹部所做之新編輯，試算表伺服器對 `CAS-CLEAR` 必原子回傳 **`occurrencesChanged == 0`（新指令 100% 原封不動保留於儲存格內，即使新 `onEdit` 完全漏發或尚未啟動亦絕不被清掉）**；若新編輯發生於 `CAS-CLEAR` 完成後，則係寫入已清空之儲存格，同樣完整保留於格內。且每當 `CAS-CLEAR` 回傳 `occurrencesChanged == 0`，當前持鎖執行緒**立即於同鎖迴圈回到 `CMD-C1a` 接續認領並執行格內新指令**；<br>4. **無歧義崩潰復原與觸發器漏發定時補償巡檢（`CMD-H1`）**：安裝型定時補償觸發器（每 1～5 分鐘取得全域排隊鎖）及每次進鎖步驟 0 依序檢查：(a) 若存在殘留 `CMD_CLAIM:<row_key>`：先查當下工作表是否存在 `description == "CAS_LOCK:" + claim_uuid` 之臨時保護範圍——(i) 若 `state == "PRE_CAS"` 且**無**該 `CAS_LOCK`，證明原子 `batchUpdate` 未曾送達生效（且因解鎖永遠晚於狀態更新或刪鍵，絕不可能為已生效後提前解鎖），直接刪除 `PRE_CAS` 後重讀儲存格；(ii) 若 `state == "PRE_CAS"` 且**有**該 `CAS_LOCK`，因該格自原子 `batchUpdate` 起即受硬保護凍結無任何幹部覆寫，格內現值**必 100% 忠實反映認領結果**：若格內等於 `"⏳處理中#" + claim_uuid"` 則**先將 `state` 持久化升格為 `"CLAIMED"` 後再解除 `CAS_LOCK`** 繼續執行，若不等於則證明 `occurrencesChanged == 0`（格內仍為未認領新值），**先刪除 `PRE_CAS` 後再解除 `CAS_LOCK`** 並重讀認領；(iii) 對所有已處於 `"CLAIMED"` 之紀錄（若有殘留 `CAS_LOCK` 先予解除），若 `row.cmd_epoch > pre_epoch` 代表業務已落盤，直接補跑冪等 `CAS-CLEAR` 並刪鍵；若 `row.cmd_epoch == pre_epoch` 則立即補完該筆 `cmd_value` 轉移（`SENDING` 通知依 `INV-07` 收斂為 `UNKNOWN_LOCKED` 不重發）後 `CAS-CLEAR` 並刪鍵；(iv) 清理任何在 `ScriptProperties` 已無對應 `CMD_CLAIM` 之孤兒 `"CAS_LOCK:*"` 臨時保護範圍（補償刪鍵後解鎖前之中斷）；(b) 掃描所有非空且未處於 `"⏳處理中#"` 之 `admin_action`／`member_action` 直接認領消費（徹底補償漏發或等鎖逾時之 `onEdit`）及 `configured_*` 未審計列，並執行 `ACT-H1`、`MEM-H1` 自癒。 | `REQ-02`、`REQ-03`、`REQ-05`、`REQ-06`、`REQ-07` |

---

## 二、角色定義、操作權限與資料可見性矩陣（Roles & Privileges）

### 2.1 系統角色與信任等級定義

1. **未登入訪客（Anonymous Visitor）**：未攜帶 `id_token` 開啟活動頁或呼叫公開查詢之一般使用者。僅具公開去識別化資訊唯讀權。
2. **已驗證 LINE 非會員（Authenticated Guest）**：攜帶經後端向 LINE 官方驗證有效之 `id_token`（取得可信 `line_sub`），且該 `line_sub` 當下未存在於私密會員名冊任何一列之使用者。
3. **已綁定社員（Authenticated Bound Member）**：攜帶經後端向 LINE 官方驗證有效之 `id_token`，且於私密會員名冊存在唯一一列通過 `VALID_MEMBER_BINDING`（含硬保護權威欄、`bind_sig` 與 `BINDING_REGISTRY` `ACTIVE` 雙重吻合且 `effective_bind_code == ""`）之使用者。
4. **授權會務幹部（Authorized Club Officer — 總幹事／財務）**：以名列私密 Google 試算表「受限（Restricted）」共用授權清單之 Google 帳號操作試算表之幹部（非試算表擁有者）。擁有完整未遮罩明細檢視權及「幹部設定／指令欄（`configured_*`、`member_action`、`admin_action`）」編輯權；受 GAS 擁有者硬性保護範圍（Hard Range Protection）限制，**技術上無權直接改寫任何系統權威欄或變更權威欄之保護／驗證規則**。
5. **GAS 系統權威執行體（GAS System Authority — 試算表擁有者與觸發器／Web App 執行身分）**：持有私密試算表所有權與硬保護範圍唯一寫入權、試算表外私密 `BINDING_REGISTRY`／`BIND_HMAC_SECRET` 及全域排隊鎖之受信服務主體，為唯一允許於鎖內修改系統權威欄之角色。
6. **異常／未授權呼叫主體（Rejected / Unauthorized Principal — 攔截對象）**：
   - **憑證缺漏或無效之需驗章請求呼叫者**：針對需驗章操作（本人專屬狀態查詢、會員首次綁定、報名送出、末五碼回報）未帶 `id_token`、帶空字串，或於**任何請求**中帶入無效／過期／偽造 `id_token` 者，**一律直接拒絕並回傳錯誤（`status = "error"`），絕不靜默降級為未登入訪客放行**（嚴格對應 `AC-02a` 與 `AC-04a` 之區隔）。
   - **未獲授權之外部或第三方 Google 帳號**：未登入 Google 或未列入私密試算表共用清單之任何第三方帳號，對試算表檢視、匯出（如 `/export?format=csv`）與寫入均完全阻斷（`AC-06a`）。

### 2.2 角色 × 操作權限與活動狀態前置矩陣

| 操作項目 | 未登入訪客 | 已驗證非會員 | 已綁定社員 | 授權會務幹部 | GAS 系統權威 | 活動 `effective_status` 前置要求 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **公開活動配置、統計與遮罩名冊查詢**（無 `id_token`） | ✅ 允許 | ✅ 允許 | ✅ 允許 | ✅ 允許 | ✅ 執行讀取與遮罩 | `Open` 或最後一列 `Closed`（無核准活動列時回錯誤） |
| **本人綁定狀態與當期本人報名摘要查詢**（須有效 `id_token`） | ❌ 拒絕（回錯誤） | ✅ 允許（僅本人） | ✅ 允許（僅本人） | —（直接查表） | ✅ 驗章後讀取本人 | `Open` 或最後一列 `Closed`（無核准活動列時回錯誤） |
| **首次會員綁定**（`id_token` + 姓名 + 手機 + `bind_code`） | ❌ 拒絕 | ✅ 允許（綁定未佔用會員列） | ❌ 拒絕（禁止重複／跨列綁定） | — | ✅ 鎖內核驗寫入並清碼 | 不限（獨立於當期活動 `Open/Closed`，允許活動開放前預先綁定） |
| **名冊維護與解綁重設**（編輯 `configured_*` 個資／配碼，並以 `member_action = 解除綁定` 觸發 GAS 鎖內清空 `line_sub`／`bound_at`） | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ✅ 僅編輯輸入與指令欄 | ✅ 鎖內核驗同步至 `effective_*`、執行解綁撤銷與清欄位 | 不限 |
| **線上送出報名**（單筆本人報名） | ❌ 拒絕 | ✅ 允許（須填齊 5 項投保資料，適用 `guest_price`） | ✅ 允許（名冊須齊備 5 項投保資料，適用 `member_price`） | — | ✅ 鎖內防重、判正候補並給 `seq_no` | **嚴格僅限 `Open`**（`Closed` 或無活動一律拒絕） |
| **回報／更正本人匯款末五碼**（5 碼純數字字串） | ❌ 拒絕 | ✅ 僅限本人目標列為 `未繳`／`對帳中` | ✅ 僅限本人目標列為 `未繳`／`對帳中` | — | ✅ 鎖內純文字寫入並設 `對帳中` | **嚴格僅限 `Open`**（`Closed` 一律拒絕） |
| **山友前端自助取消報名** | ❌ 本版排除 | ❌ 本版排除（`OUT-03`） | ❌ 本版排除（`OUT-03`） | — | ❌ 不提供此入口 | 本版不支援（統一由幹部下達 `標記取消`） |
| **編輯活動設定輸入欄**（`configured_max_people`、`configured_status` 等） | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ✅ 於試算表編輯 | ✅ 鎖內核驗同步至權威欄 | `Draft`、`Open`、`Closed` 皆可依轉移規則變更 |
| **下達報名管理與對帳指令**（`admin_action` 四種指令） | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ✅ 於試算表選取指令 | ✅ 鎖內核驗更新權威欄與推播 | `Open` 與 `Closed` 皆允許（報名截止後幹部仍須對帳銷帳與遞補） |
| **直接手改系統權威欄**（`effective_snapshot_json`、`effective_member_snapshot_json`、`effective_*`、`line_sub`、`bound_at`、`bind_sig`、`pay_status`、`notify_*`、`seq_no`、`cmd_epoch`） | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ❌ **硬性工作表保護阻擋寫入** | ✅ **唯一合法寫入主體** | 僅限全域鎖內狀態轉移寫入 |
| **查閱完整未遮罩真實全名、投保個資與他人末五碼** | ❌ 嚴格禁止 | ❌ 嚴格禁止 | ❌ 嚴格禁止（含本人投保欄位亦不經 API 回傳） | ✅ 僅限私密試算表內檢視 | ✅ 僅內部處理、嚴禁輸出至 API | 不經任何公開／前端 API 暴露 |

---

## 三、全系統狀態不變量（Global Invariants：`INV-01` ～ `INV-07`）

在任何單筆請求、併發請求或安裝型觸發器於全域排隊鎖內執行前後，系統資料必須恆滿足以下 7 條不變量：

- **`INV-01` 單一開放活動不變量**：任一時刻，活動設定表中系統權威開放狀態 `effective_status == Open` 之活動列數恆 `<= 1`（嚴格落實 `OUT-02`）。
- **`INV-02` 正取容量上限不變量**：對任一已核准活動，其 `effective_max_people` 恆為 `>= 1` 之正整數，且同場次 `count(pay_status IN {未繳, 對帳中, 已繳}) <= effective_max_people` 恆成立（零短暫超額視窗）。
- **`INV-03` 新報名防插隊不變量**：對任一 `effective_status == Open` 之活動，新報名請求進入全域鎖判定當下，只要 `有效正取人數 >= effective_max_people` **或** `count(pay_status == 候補) > 0`，新報名列之初始 `pay_status` 必為 `候補`（即便正取剛取消釋出空位，只要場上仍有 `候補` 等待幹部遞補，新線上報名絕不得插隊成為 `未繳`）。
- **`INV-04` 候補嚴格 FIFO 遞補不變量**：對任一活動，任一報名列由 `pay_status == 候補` 轉移為正取（`未繳` 或 `已繳`）時，鎖內必須**同時滿足** `有效正取人數 + 1 <= effective_max_people` **且**同場次不存在任何 `seq_no` 更小且 `pay_status == 候補` 之紀錄（無論多個觸發器以何種順序競爭取得全域鎖，後序候補絕不可能搶先佔用前序候補之空位）。
- **`INV-05` 單一有效報名與取消單向終態不變量**：對任一 `(activity_id, line_sub)`，`count(pay_status IN {未繳, 對帳中, 已繳, 候補}) <= 1` 恆成立；任何已轉入 `pay_status == 取消` 之紀錄列均為該列單向終態，**永不透過任何指令或 API 原列復活為正取或候補**（重新參加者須送出新報名產生更大 `seq_no` 之新列排入隊尾），且歷史 `seq_no` 永不重用或重排。
- **`INV-06` 會員硬保護權威綁定、單格個資快照、鎖內原子解綁撤銷與全序列化不變量**：名冊之 `effective_member_snapshot_json`、`effective_*`、`effective_bind_code`、`line_sub`、`bound_at`、`bind_sig`、`cmd_epoch` 均由 GAS 擁有者硬性保護（幹部無寫入或改規則權限），所有查詢與報名（`REG-T1`）均於全域排隊鎖內僅讀取 `effective_member_snapshot_json`、硬保護綁定欄與試算表外 `BINDING_REGISTRY`，與幹部指令佇列（`CMD-C1`／`CMD-H1`）嚴格序列化（杜絕 UI 直接改格與已持鎖 API 之競態，亦杜絕多欄個資部分落盤）。任何取得 `會員` 資格或帶入名冊投保個資之列**必滿足 `VALID_MEMBER_BINDING`**（含 `effective_bind_code == ""`、`BINDING_REGISTRY.status == "ACTIVE"` 及當代 `bind_sig` 吻合）；解綁（`MEM-T2`）由 GAS 於單一全域鎖內**同步將 `BINDING_REGISTRY` 設為 `REVOKED`（`bind_epoch += 1`）並清空 `line_sub`、`bound_at`、`bind_sig`**，不存在任何「欄位已清空但世代未撤銷」之過渡窗或舊簽章重放路徑。
- **`INV-07` 收款通知至多一次（At-Most-Once）與取消終態正交不變量**：對任一報名列，唯有在 `pay_status` 為 `已繳`（含同次鎖內合法轉為 `已繳`）且 `notify_state` 處於 `{EMPTY, FAILED_RETRYABLE}` 時，方允許於同一全域鎖持有期間內依序完成「寫入 `notify_state = SENDING` 與新 UUID `notify_retry_key` 並 `flush()` → 有界逾時呼叫外部 LINE Push → 收斂寫回 `{SENT, FAILED_RETRYABLE, UNKNOWN_LOCKED}` 並 `flush()`」；一旦 `notify_state` 處於 `{SENDING, SENT, UNKNOWN_LOCKED}`，後續任何併發觸發或重試指令一律於鎖內拒絕發送（`0` 次外部 Push 呼叫、絕不改寫 `notify_retry_key`）；且若寫回或重入時該列 `pay_status` 已為 `取消`，寫回邏輯絕不將 `pay_status` 改回 `已繳`（嚴格保持 `INV-05` 取消終態）。

---

## 四、各實體狀態定義與合法／非法轉移規格（State Machines & Transitions）

### 4.1 活動配置與開放狀態機（Activity State Machine）

#### 1. 狀態定義、單格 JSON 不可分割原子提交點（`effective_snapshot_json`）與 `ACT-H1` 鏡像自癒規則
- **單格 JSON 權威提交點 ＋ 10 項硬保護鏡像顯示欄**：
  - 每一活動列擁有 10 項幹部設定輸入欄（`configured_*`）、**1 個硬保護單一儲存格權威提交欄 `effective_snapshot_json`**，以及 10 項供幹部於試算表檢視之硬保護鏡像顯示欄（`effective_activity_id`、`effective_title`、`effective_datetime`、`effective_location`、`effective_description`、`effective_max_people`、`effective_member_price`、`effective_guest_price`、`effective_bank_info`、`effective_status`）。
  - **為什麼絕不發生「部分欄位落盤之新舊混合讀取」**：`effective_snapshot_json` 以單一儲存格保存完整 10 項生效欄位 JSON、單調遞增 `snapshot_version` 與 `sha256` 校驗碼。**所有對外查詢（`REQ-01`）、新報名費用快照（`REQ-03`）、末五碼開放狀態（`REQ-05`）與容量核驗（`REQ-06`）100% 僅解析並驗算單一儲存格 `effective_snapshot_json`**（絕不直接拼湊讀取 10 個分離顯示格！）：
    1. **原子提交點（Step 1）**：當 `VALID_ACTIVITY_CONFIG(row)` 通過時，GAS 於全域排隊鎖內先以**單一儲存格 `Range.setValue(jsonString)` 寫入 `effective_snapshot_json` 並 `flush()`**。因單一儲存格字串替換在試算表儲存層為不可分割操作（非舊完整 JSON 即新完整 JSON，不存在 5 欄舊、5 欄新之撕裂狀態；若空白或無有效校驗快照則視為 `Draft`），10 項生效值在此單步即完成全有全無原子切換。
    2. **顯示欄鏡像投影與中斷自癒（Step 2 & `ACT-H1`）**：Step 1 提交完成後，同鎖緊接將 `effective_snapshot_json` 內之 10 項值投影寫入 10 個 `effective_*` 硬保護顯示欄並 `flush()`。若程式於 Step 1 落盤後、Step 2 多欄鏡像中途崩潰，**對外 API 因只讀 `effective_snapshot_json` 故已一致讀到完整新版本（零新舊混合）**；且下次任何觸發器或 `CMD-H1` 定時補償進鎖時，前置自癒 **`ACT-H1`** 比對發現 10 個顯示欄與 `effective_snapshot_json` 不一致，立即自動以 `effective_snapshot_json` 重新覆寫補齊 10 個 `effective_*` 顯示欄。若程式於 Step 1 完成前崩潰，`effective_snapshot_json` 仍為完整前次版本，10 項生效值零變更。
- **統一整筆合法性謂詞 `VALID_ACTIVITY_CONFIG(row)`**：安裝型編輯觸發器（或 `CMD-H1` 補償巡檢）於全域排隊鎖內對該列全部 10 項 `configured_*` 進行**全有全無（All-or-Nothing）整筆核驗**，必須**同時滿足以下 5 條條件**：
  1. **必填文字非空**：`configured_activity_id`、`configured_title`、`configured_datetime`、`configured_location`、`configured_description`、`configured_bank_info` 去首尾空白後皆非空；
  2. **活動代碼唯一且核准後不可竄改**：若該列原為 `Draft`（`effective_snapshot_json` 為空），`configured_activity_id` 於全表（含設定欄與已生效快照）必須唯一；若該列原已核准（快照 `status IN {Open, Closed}`），`configured_activity_id` 必須與快照內原 `activity_id` **完全相同**（禁止修改既有活動代碼以免與既有報名紀錄斷鏈）；
  3. **費用合法整數**：`configured_member_price` 與 `configured_guest_price` 均為合法非負整數（`>= 0`）；
  4. **正取容量上限合法**：`configured_max_people` 為合法正整數（`>= 1`）且 **`>= 當下同場次有效正取人數`**（`INV-02`）；
  5. **開放狀態與單一開放約束**：`configured_status` 嚴格屬於 `{Open, Closed}`；且當 `configured_status == Open` 時，全表**不存在任何其他活動列之 `effective_snapshot_json` 處於 `status == Open`**（`INV-01`）。
- **整筆核准或整筆拒絕（杜絕混合編輯部分生效歧義）**：
  - 當 `VALID_ACTIVITY_CONFIG(row)` 全部 5 條成立時，鎖內以單格寫入更新 `effective_snapshot_json` 並投影至 10 項 `effective_*` 顯示欄，於 `config_audit_result` 記錄核准版本與時間。
  - 當違反上述任一條時（含同次編輯同時設 `Closed` 且非法下調名額至低於有效正取人數等任何混合錯誤），鎖內執行**整筆拒絕**：**`effective_snapshot_json` 與 10 項 `effective_*` 100% 保持前次已核准快照不變**，並於 `config_audit_result` 寫入拒絕原因。
- **權威狀態三態定義**（由 `effective_snapshot_json` 唯一決定）：
  - **`Draft`（草稿／待核准初始態）**：新增列尚未通過首次 `VALID_ACTIVITY_CONFIG` 核准（`effective_snapshot_json` 為空白）；對外查詢完全忽略 `Draft` 列，不受理報名或末五碼回報。
  - **`Open`（開放報名態）**：`effective_snapshot_json` 校驗有效且 `status == "Open"`，全表唯一允許受理線上報名（`REQ-03`）與本人匯款末五碼回報（`REQ-05`）。
  - **`Closed`（已截止態）**：`effective_snapshot_json` 校驗有效且 `status == "Closed"`，停止受理一切線上新報名與末五碼回報；若全表無 `Open` 活動，最後一列 `Closed` 活動以其 `effective_snapshot_json` 內之 10 項生效值供前端唯讀展示，且授權幹部仍可執行 `admin_action` 對帳、取消與候補遞補作業。

```mermaid
stateDiagram-v2
    [*] --> Draft : 幹部新增活動設定列（觸發器核准前，單格 effective_snapshot_json 為空）
    Draft --> Open : 鎖內整筆通過 VALID_ACTIVITY_CONFIG 且 configured_status=Open（單格寫入 effective_snapshot_json 原子提交 + 鏡像10項 effective_*）
    Draft --> Closed : 鎖內整筆通過 VALID_ACTIVITY_CONFIG 且 configured_status=Closed（單格寫入 effective_snapshot_json 原子提交 + 鏡像10項 effective_*）
    Open --> Open : 鎖內整筆通過 VALID_ACTIVITY_CONFIG 且 configured_status=Open（單格覆寫 effective_snapshot_json 原子切換 + 鏡像10項 effective_*）
    Open --> Closed : 鎖內整筆通過 VALID_ACTIVITY_CONFIG 且 configured_status=Closed（單格覆寫 effective_snapshot_json 原子切換並截止 + 鏡像）
    Closed --> Open : 鎖內整筆通過 VALID_ACTIVITY_CONFIG 且 configured_status=Open（無其他 Open、容量與10項皆合法，單格覆寫 effective_snapshot_json）
    Closed --> Closed : 鎖內整筆通過 VALID_ACTIVITY_CONFIG 且 configured_status=Closed（單格覆寫 effective_snapshot_json 原子切換 + 鏡像）
```

#### 2. 活動狀態與 10 項生效配置允許／禁止轉移明細表

| 轉移編號 | 原權威狀態 | 觸發事件與執行角色 | 鎖內必要前置條件（All-or-Nothing） | 目標權威狀態與副作用 | 違反任一前置條件時之唯一拒絕結果（Fail-Closed） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **ACT-T1** | `Draft` | 幹部編輯新增列並設 `configured_status = Open` → GAS 編輯觸發器／`CMD-H1`（全域鎖） | 整筆滿足 `VALID_ACTIVITY_CONFIG(row)` 條件 1～5（含 10 項齊備、`activity_id` 唯一、費用 `>= 0`、`configured_max_people >= 1`、全表無其他快照 `status == Open`） | **單格原子寫入 `effective_snapshot_json`（`status = "Open"` 與其餘 9 項生效值、`snapshot_version = 1`、`sha256`）並 `flush()`**，再鏡像投影至 10 項 `effective_*` 顯示欄與 `config_audit_result` | **整筆拒絕**：`effective_snapshot_json` 維持空白（`Draft`，10 項 `effective_*` 全維持未生效），`config_audit_result` 寫入拒絕原因與輸入雜湊 |
| **ACT-T2** | `Draft` | 幹部編輯新增列並設 `configured_status = Closed` → GAS 編輯觸發器／`CMD-H1`（全域鎖） | 整筆滿足 `VALID_ACTIVITY_CONFIG(row)` 條件 1～5（`configured_status == Closed`） | **單格原子寫入 `effective_snapshot_json`（`status = "Closed"` 與其餘 9 項生效值）並 `flush()`**，再鏡像投影至 10 項 `effective_*` 顯示欄與 `config_audit_result` | **整筆拒絕**：`effective_snapshot_json` 維持空白（`Draft`）並記錄拒絕原因 |
| **ACT-T3** | `Open` 或 `Closed` | 幹部修改活動描述、費用或 `configured_max_people`（狀態維持原 `Open` 或 `Closed`）→ GAS 編輯觸發器／`CMD-H1`（全域鎖） | 整筆滿足 `VALID_ACTIVITY_CONFIG(row)` 條件 1～5（特別包含：`configured_activity_id == snapshot.activity_id`、費用 `>= 0` 整數、`configured_max_people` 為正整數且 **`>= max(1, 當下同場次有效正取人數)`**） | 維持原 `Open`/`Closed`；**以單格 `setValue` 覆寫 `effective_snapshot_json`（`snapshot_version += 1`）完成全部 10 項生效值不可分割原子切換**，再鏡像投影至 10 項 `effective_*`；新費用僅適用後續新報名（不改寫既有報名列快照，`AC-06b(2)`） | **整筆拒絕**：若 `configured_max_people < 當下有效正取人數` 或非正整數，或任一描述清空／費用非法／改動 `activity_id`，**`effective_snapshot_json` 與 10 項 `effective_*` 100% 維持前次核准快照不變**，記錄拒絕原因（`AC-06b(1)`） |
| **ACT-T4** | `Open` | 幹部將 `configured_status` 改為 `Closed`（單獨修改或連同其他欄位一起修改）→ GAS 編輯觸發器／`CMD-H1`（全域鎖） | 整筆滿足 `VALID_ACTIVITY_CONFIG(row)` 條件 1～5（若同次編輯亦改動 `configured_max_people`、描述或費用，該等欄位**亦必須全數合法**） | **單格原子覆寫 `effective_snapshot_json`（`status = "Closed"` 及合法修改項）並 `flush()`**，再鏡像至 10 項 `effective_*`；即刻阻斷該場次一切線上新報名與末五碼回報（`AC-06b(3)`） | **整筆拒絕（無部分套用）**：若同次編輯夾帶非法容量下調（如正取 2 人卻同時設 `Closed` + 名額 `1`）或非法欄位，**整筆拒絕——`effective_snapshot_json`（維持 `Open`）與全部 10 項 `effective_*` 維持原核准值不變**，於 `config_audit_result` 提示修正非法欄位後再截止 |
| **ACT-T5** | `Closed` | 幹部將 `configured_status` 改為 `Open` → GAS 編輯觸發器／`CMD-H1`（全域鎖） | 整筆滿足 `VALID_ACTIVITY_CONFIG(row)` 全部條件 1～5（10 項欄位齊備合法、`configured_activity_id == snapshot.activity_id`、費用 `>= 0` 整數、`configured_max_people` 為正整數且 `>= max(1, 當下有效正取人數)`、且全表**無任何其他活動列之 `effective_snapshot_json` 處於 `status == Open`**） | **單格原子覆寫 `effective_snapshot_json`（`status = "Open"` 與全部 10 項生效值）並 `flush()`**，再鏡像至 10 項 `effective_*`，恢復受理線上報名與末五碼回報 | **整筆拒絕**：若已有另一場 `Open` 活動、或容量／描述／費用任一項不合法，**整筆拒絕——`effective_snapshot_json`（維持 `Closed`）與全部 10 項 `effective_*` 維持原核准值不變**，記錄拒絕原因 |
| **ACT-X1（禁止／中斷自癒）** | 任意狀態 | 觸發器尚未執行、執行逾時或於寫入中途崩潰 | — | **單格快照原子切換與 `ACT-H1` 鏡像自癒** | (1) 單格 `effective_snapshot_json` 寫入落盤前崩潰：前次快照 100% 原封不動，零變更（且漏發／失敗觸發由 `CMD-H1` 定時巡檢補執行）；<br>(2) `effective_snapshot_json` 單格落盤後、10 個顯示欄鏡像中途崩潰：對外 API 僅讀 `effective_snapshot_json` 故**絕不出現新舊混合欄位**，`ACT-H1` 於下次進鎖自動重投影補齊顯示欄 |

---

### 4.2 會員名冊綁定狀態機（Member Binding State Machine）

#### 1. 狀態空間完整劃分（硬保護權威欄 ＋ GAS 鎖內原子解綁撤銷，徹底消除未撤銷過渡窗與 UI 競態）
為從根源同時消除「幹部手填 `line_sub`」、「清空後撤銷前填回重放舊簽章」與「幹部 UI 改格未與 GAS 持鎖交易序列化」三類問題，私密會員名冊與活動表、報名表採用**完全一致之硬保護權威欄與指令觸發架構**（精確落實 Gate 1 `REQ-02`／`AC-02d` 幹部於試算表解綁清空 `line_sub`、`bound_at` 並配新碼之流程）：
- **權限、單格個資快照與單格權杖原子 CAS 指令邊界**：試算表所有權歸屬 **GAS 系統權威帳號**；名冊權威區（單格個資權威提交欄 `effective_member_snapshot_json`、鏡像顯示欄 `effective_member_id`／`effective_name`／`effective_phone`／`effective_national_id`／`effective_birthday`／`effective_emergency_contact`、`effective_bind_code`、`line_sub`、`bound_at`、`bind_sig`、`cmd_epoch`、`member_audit_result`）設為**僅 GAS 擁有者可寫入之硬性範圍保護（Hard Range Protection）**。授權幹部僅能編輯輸入與指令區（`configured_member_id`、`configured_name`、`configured_phone`、`configured_national_id`、`configured_birthday`、`configured_emergency_contact`、`configured_bind_code` 及非嚴格下拉指令欄 `member_action = 解除綁定`），技術上無法直接改寫 `line_sub`／`bound_at` 或修改保護規則。`effective_member_snapshot_json`（含 `member_id` 與 5 項個資、版本號與 `sha256`）採與 `Activities.effective_snapshot_json` 完全相同之**單格 `setValue` 原子提交點**（API 僅解析該單格，鏡像顯示欄若中途崩潰由 `MEM-H1` 自動重投影補齊）；且 `member_action` 指令消費完全採用 **`CMD-C1`（單格 `FindReplaceRequest` 原子認領 `CAS-CLAIM` 替換為 `"⏳處理中#<claim_uuid>"`、`cmd_epoch` 推進、唯一權杖原子清除 `CAS-CLEAR`）與 `CMD-H1`（定時補償復原與未認領掃描）**，確保任何名冊變更、解綁與線上報名（`REG-T1`）100% 嚴格序列化且零指令覆寫遺失。
- **跨儲存區兩階段寫入與鎖內前置自癒協定（`MEM-H1` — 解決 `BINDING_REGISTRY` 與試算表間之中斷不一致）**：
  - 因試算表外 `BINDING_REGISTRY`（GAS `ScriptProperties`）與 Google 試算表硬保護欄分屬兩個獨立儲存系統（不具單一底層 ACID 交易），所有接觸名冊之持鎖操作（查詢、`MEM-T0`、`MEM-T1`、`MEM-T2`、`REG-T1`）於**取得全域排隊鎖後之第 1 步**必先執行 **`MEM-H1` 自癒收斂檢核**：
    1. **綁定寫入中斷回滾與清碼中斷舊碼條件式原子清理（Partial `MEM-T1` Rollback & `CODE-CAS-CLEAR` Consumed-Code Cleanup）**：`MEM-T1` 先寫入 `BINDING_REGISTRY = ACTIVE (new_epoch, epoch_code_hash = SHA256(bind_code))`，再寫入試算表硬保護欄 `(line_sub, bound_at, bind_sig, effective_bind_code = "")` 並 `flush()`，接著對 `configured_bind_code` 執行 **`CODE-CAS-CLEAR`**（僅當讀得之 `raw_val` 滿足 `SHA256(trim(raw_val)) ∈ consumed_code_hashes` 時，以單格 `FindReplaceRequest(find = raw_val, replacement = "", matchEntireCell: true)` 條件式清除，絕不覆寫幹部併發預置之合法未消費新碼）。若在試算表三綁定欄（`line_sub`、`bound_at`、`bind_sig`）**全部完整落盤吻合前中斷**（含三欄全空，或部分落盤如 `line_sub` 已寫但缺 `bound_at`／`bind_sig`），`MEM-H1` 判定該代未提交（不將 `epoch_code_hash` 列入 `consumed_code_hashes`），將 `BINDING_REGISTRY` 前推撤銷為 `{ status: "REVOKED", active_line_sub: "", active_bound_at: "", bind_epoch: reg.bind_epoch + 1 }`、**同步清空所有部分落盤之殘留硬保護欄 `line_sub`／`bound_at`／`bind_sig` 回 `""`**，並**保留原有效 `effective_bind_code` 不變**，收斂回 `UNBOUND_ISSUED` 供會員持原碼重試成功；反之，一旦三綁定欄已完整吻合 `reg.bind_epoch`，`epoch_code_hash` 即永久併入 `consumed_code_hashes`——若在清碼前中斷使 `configured_bind_code` 仍殘留已消費舊碼 `raw_old`，`MEM-H1` 核對 `SHA256(trim(raw_old)) ∈ consumed_code_hashes` **以 `CODE-CAS-CLEAR`（`FindReplaceRequest(find = raw_old, replacement = "")`）條件式清除該舊碼**（若微秒間幹部恰好改填合法未消費新碼，因字串不相等必回傳 `occurrencesChanged == 0` 完整保留新碼不誤刪），並補清任何殘留硬保護欄 `effective_bind_code = ""`，收斂至 `BOUND` 且確保後續解綁絕不將舊碼重啟。
    2. **解綁寫入中斷補完與未綁定配碼自癒對齊（Partial `MEM-T2` Completion & Unbound Code Reconciliation）**：`MEM-T2` 先將 `BINDING_REGISTRY` 設為 `REVOKED (prev_epoch + 1)`（並對非法／已消費 `configured_bind_code` 先執行 `CODE-CAS-CLEAR`），再以**單一原子 `Spreadsheets.batchUpdate` 同步提交「清空 `(line_sub, bound_at, bind_sig)` ＋ 寫入合法未消費新 `effective_bind_code`（或置空）＋ `cmd_epoch = pre_epoch + 1`」**。若在註冊表設為 `REVOKED` 後、該原子 `batchUpdate` 提交前中斷，期間 `VALID_MEMBER_BINDING` 已為 `false`，且 `cmd_epoch` 仍為 `pre_epoch`，下次進鎖時 `CMD-H1` 步驟 0 與 `MEM-H1` 冪等補完（無論三綁定欄仍有殘留或已清空，只要 `reg` 為 `REVOKED`／不存在、綁定欄為空且該列 `configured_*` 個資合法，凡存在合法未消費之 `configured_bind_code` 而 `effective_bind_code` 尚未對齊者，一律自動同步寫入 `effective_bind_code`），確定收斂至 `UNBOUND_ISSUED` 或 `UNBOUND_LOCKED`（絕不卡在預置碼未啟用之半成品態）。
- **解綁指令與新配碼之無順序相依設計（Order-Independent Rebind Staging）**：
  - 已處於 `BOUND` 之會員列，若幹部**先在 `configured_bind_code` 填入合法新碼**（尚未選取 `member_action = 解除綁定`），觸發器（`MEM-T3`）**保留該預置之 `configured_bind_code` 不清除**，同時維持權威欄 `effective_bind_code == ""`（故在選取 `解除綁定` 前既不影響現有 `BOUND` 狀態、亦絕不可被提前拿來綁定）；待幹部隨後選取 `member_action = 解除綁定` 時，`MEM-T2` 即自動將該預置碼轉入 `effective_bind_code` 生效進入 `UNBOUND_ISSUED`。反之，若幹部**先選 `member_action = 解除綁定`**（進入 `UNBOUND_LOCKED`）**再填 `configured_bind_code`**，第二次觸發即由 `MEM-T0` 生效進入 `UNBOUND_ISSUED`；**同時填寫兩欄**則由 `MEM-T2` 一次到位進入 `UNBOUND_ISSUED`。三種編輯順序 100% 收斂至相同結果。
- **單一會員列權威狀態定義**（經 `MEM-H1` 前置自癒後，依硬保護權威區與 `BINDING_REGISTRY[effective_member_id]` 唯一判定）：
  - **`UNBOUND_LOCKED`（未綁定鎖定／待核准初始態）**：`line_sub == ""`、`bound_at == ""`、`bind_sig == ""`、`effective_bind_code == ""`，且 `BINDING_REGISTRY` 不存在或處於 **`status == "REVOKED"`**。不具 `會員` 資格且拒絕一切線上綁定。
  - **`UNBOUND_ISSUED`（待綁定／已配有效碼正常態）**：`effective_member_id`、`effective_name`、`effective_phone`（10 碼純數字）皆已核准生效、`line_sub == ""`、`bound_at == ""`、`bind_sig == ""`、`effective_bind_code` 符合 **`^[A-Za-z0-9]{6,}$`**（6 碼以上無上限純英數），且 `BINDING_REGISTRY` 不存在或已處於 **`status == "REVOKED"`**。可接受 `MEM-T1` 線上綁定。
  - **`BOUND`（已雙重權威核准綁定正常態，含可選預置待啟用 `configured_bind_code`）**：滿足 **`VALID_MEMBER_BINDING`** 全部條件——(a) 硬保護權威區 `effective_member_id` 與 `line_sub` 非空且全表唯一、`bound_at != ""`、`effective_bind_code == ""`；(b) 試算表外 `BINDING_REGISTRY[effective_member_id]` 處於 **`status == "ACTIVE"`** 且 `active_line_sub == line_sub`、`active_bound_at == bound_at`；(c) **`bind_sig == HMAC-SHA256(BIND_HMAC_SECRET, effective_member_id + "|" + line_sub + "|" + bound_at + "|" + bind_epoch)`**。此為**唯一**授予 `會員` 識別及允許 `REG-T1` 於鎖內讀取 `effective_*` 投保個資快照之狀態。
  - **`PARTIAL_OR_CORRUPTED_AUTHORITY`（跨儲存區未完成提交／權威不一致暫態）**：鎖外發生中斷使硬保護欄與 `BINDING_REGISTRY` 不一致時之讀取暫態；讀取當下 `VALID_MEMBER_BINDING == false`（Fail-Closed），並於下一次進入全域鎖時由 **`MEM-H1`** 自動確定性收斂回 `UNBOUND_ISSUED`、`UNBOUND_LOCKED` 或 `BOUND`。

```mermaid
stateDiagram-v2
    [*] --> UNBOUND_LOCKED : 幹部新增名冊列（觸發器核准前，或未填合法 configured_bind_code）
    UNBOUND_LOCKED --> UNBOUND_ISSUED : MEM-T0 幹部填妥 configured_* 與合法 configured_bind_code ^[A-Za-z0-9]{6,}$ -> GAS 鎖內寫入 effective_*
    UNBOUND_ISSUED --> UNBOUND_LOCKED : MEM-T0 幹部清空 configured_bind_code -> GAS 鎖內清空 effective_bind_code
    UNBOUND_ISSUED --> BOUND : MEM-T1 山友線上綁定（先寫 BINDING_REGISTRY ACTIVE 再寫權威欄並清碼；中斷由 MEM-H1 自癒回滾重試）
    BOUND --> BOUND : MEM-T0/MEM-T3/MEM-S1 更新個資或預置合法 configured_bind_code（暫存不清除，effective_bind_code 恆空）
    BOUND --> UNBOUND_LOCKED : MEM-T2a 選 member_action=解除綁定（無合法預置碼；後續再填新碼即經 MEM-T0 轉 UNBOUND_ISSUED）
    BOUND --> UNBOUND_ISSUED : MEM-T2b 選 member_action=解除綁定（同時填碼或已有預置 configured_bind_code -> 直接啟用 effective_bind_code）
```

#### 2. 會員名冊自癒、核准、綁定、無序解綁配碼與拒絕轉移明細表

| 轉移／規則編號 | 原權威狀態 | 觸發操作與角色 | 全域鎖內必要前置條件（進鎖先跑 `MEM-H1`） | 目標權威狀態與同鎖副作用（含 `CMD-C1` 比對清除） | 非法／邊界保護保證（Fail-Closed） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **MEM-H1（跨儲存區中斷自癒、鏡像補齊與未綁定配碼／殘留舊碼對齊）** | `PARTIAL_OR_CORRUPTED_AUTHORITY`（或鏡像未對齊、已消費碼殘留、或已解綁列之合法預置碼尚未同步至 `effective_bind_code`） | 任何查詢、綁定、報名、名冊觸發器或 `CMD-H1` 定時補償取得全域鎖時自動前置執行 | 檢出 `effective_*` 顯示欄與單格 `effective_member_snapshot_json` 不一致、`BINDING_REGISTRY` 與試算表硬保護欄不一致、`SHA256(trim(configured_bind_code)) ∈ consumed_code_hashes`，或未綁定列之 `effective_bind_code` 與合法未消費 `configured_bind_code` 未對齊 | 0. 若 6 個 `effective_*` 顯示欄與有效 `effective_member_snapshot_json` 不一致：立即由 `effective_member_snapshot_json` 重新投影覆寫補齊；<br>1. `reg.status == ACTIVE` 但試算表三綁定欄未完整落盤吻合：設 `reg = REVOKED (epoch+1)`（不列已消費）、**清空所有部分落盤之硬保護欄 `line_sub`／`bound_at`／`bind_sig` 回 `""`** 並**保留原 `effective_bind_code`**，收斂回 **`UNBOUND_ISSUED`**（或無碼時 `UNBOUND_LOCKED`）；<br>2. 試算表三綁定欄皆吻合 `ACTIVE`：將 `epoch_code_hash` 併入 `consumed_code_hashes`，補清硬保護欄 `effective_bind_code = ""`，並對屬 `consumed_code_hashes` 之 `raw_code` 執行 **`CODE-CAS-CLEAR`（單格 `FindReplaceRequest(find = raw_code, replacement = "", matchEntireCell: true)`）**（若回傳 `0` 代表幹部剛填入新值，同鎖立即重讀依 `MEM-T3` 保留合法未消費預置新碼），收斂至 **`BOUND`**；<br>3. `reg` 為 `REVOKED`／不存在（**無論試算表三綁定欄仍有殘留或已全為空 `""`**）：若仍有殘留綁定欄先補清空；只要該列 `effective_member_snapshot_json` 有效且當前 `configured_*` 個資合法，當 `trim(configured_bind_code)` 符合 `^[A-Za-z0-9]{6,}$` 且不在 `consumed_code_hashes` 內時**自動對齊寫入 `effective_bind_code = trim(configured_bind_code)`**（收斂至 **`UNBOUND_ISSUED`**，徹底消除預置新碼因先前已審計或中斷而停在 `UNBOUND_LOCKED` 之可能），若屬非法或已消費 `raw_code` 則設 `effective_bind_code = ""` 並以 **`CODE-CAS-CLEAR`** 條件式清除（回傳 `0` 則同鎖重讀新值判定），收斂至 **`UNBOUND_LOCKED`** | 徹底解決個資多欄鏡像中斷、跨儲存區寫入／清碼中途崩潰與解綁預置碼啟用中斷，且 `CODE-CAS-CLEAR` 保證絕不抹除幹部併發填入之合法未消費新碼（`AC-02d`、`AC-02e`、`G02-014`、`G02-015`） |
| **MEM-T0（名冊建檔與個資／配碼核准）** | `UNBOUND_LOCKED`、`UNBOUND_ISSUED` 或 `BOUND` | 幹部編輯 `configured_*`（由編輯觸發器或 `CMD-H1` 未審計設定巡檢觸發，全域鎖） | 1. 先完成 `MEM-H1` 與該列 `CMD_CLAIM` 崩潰復原；`configured_member_id` 非空且全表唯一（若 `effective_member_snapshot_json` 已存在則必須與原 `member_id` 相等）；<br>2. `configured_name` 非空、`configured_phone` 正規化符合 `^09[0-9]{8}$`；<br>3. **絕不修改或清空 `member_action` 欄**（若該列儲存格當下有未認領之 `member_action == "解除綁定"`，同鎖立即銜接 `CMD-C1` 認領執行 `MEM-T2`，零解綁指令遺失） | - 原為未綁定：**單格原子寫入 `effective_member_snapshot_json` 並鏡像至 6 項 `effective_*`**；讀取 `raw_code = configured_bind_code`，若 `trim(raw_code)` 符合 `^[A-Za-z0-9]{6,}$` 且**不在 `consumed_code_hashes` 內**則寫入 `effective_bind_code = trim(raw_code)` 進入 **`UNBOUND_ISSUED`**（支援先解綁後補填新碼），否則設 `effective_bind_code = ""`（若 `raw_code` 非空則以 **`CODE-CAS-CLEAR` `FindReplaceRequest(find = raw_code, replacement = "")`** 條件式清除非法／已消費碼；若回傳 `0` 立即同鎖重讀重判）進入 **`UNBOUND_LOCKED`**。<br>- 原為 `BOUND`：單格原子更新 `effective_member_snapshot_json` 並鏡像至 `effective_*`；若同時填有 `configured_bind_code` 依 `MEM-T3` 處理 | 未合法之個資修改整筆拒絕（`effective_member_snapshot_json` 與 `effective_*` 維持原核准快照）；已消費舊碼永不可再次啟用；`CODE-CAS-CLEAR` 與 `CMD-H1` 確保併發填入之合法新碼絕不遺失 |
| **MEM-T1（線上首次／重綁核准）** | `UNBOUND_ISSUED` | 已驗證非會員送出綁定請求 → GAS（全域鎖） | 1. 先執行 `MEM-H1` 自癒與 `CMD_CLAIM` 復原／排空任何未認領 `member_action`；`id_token` 官方驗章有效得 `caller_sub`；<br>2. 鎖內檢查名冊權威區確認 `caller_sub` **未出現於任何一列**（`0` 列相符）；<br>3. 目標列 `line_sub == ""`、`member_action == ""`、`BINDING_REGISTRY` 無 `ACTIVE` 綁定、`effective_bind_code` 符合 **`^[A-Za-z0-9]{6,}$`** 且雜湊不在 `consumed_code_hashes` 內；<br>4. 去空白姓名、正規化手機與 `bind_code` 與目標列 `effective_member_snapshot_json` 之 `name`、`phone` 及 `effective_bind_code` **100% 相符** | **`BOUND`**：(1) 先寫入 `BINDING_REGISTRY[member_id] = { status: "ACTIVE", active_line_sub: caller_sub, active_bound_at: now, active_bound_ms: now_ms, bind_epoch: prev_epoch + 1, epoch_code_hash: SHA256(bind_code) }`；(2) 寫入硬保護欄 `line_sub = caller_sub`、`bound_at = now`、含 `new_epoch` 之 `bind_sig`、`effective_bind_code = ""` 並 `flush()`（三欄落盤即併入 `consumed_code_hashes`）；(3) 若當下讀得 `raw_code = configured_bind_code` 屬已消費或非法碼（如原 `bind_code`），以 **`CODE-CAS-CLEAR`（單格 `FindReplaceRequest(find = raw_code, replacement = "")`）** 條件式清除（若微秒間幹部已改填合法未消費預置新碼，`occurrencesChanged == 0` 完整保留該新碼不誤刪，`AC-02b(3)`、`AC-02d`、`AC-02e`） | 三欄落盤前（含部分落盤）中斷由 `MEM-H1` 清空殘留綁定欄並保留原碼供重試；三欄落盤後清碼中斷由 `MEM-H1` 依 `consumed_code_hashes` 與 `CODE-CAS-CLEAR` 條件式清除殘留舊碼，既防舊碼重啟亦不抹除新預置碼 |
| **MEM-T2（鎖內同步權威解綁與預置碼同批次原子啟用）** | `BOUND`（或本筆 `CLAIMED` 解綁復原中之已撤銷態） | 授權幹部於試算表選取 **`member_action = 解除綁定`** → 名冊觸發器或 `CMD-H1` 定時補償（全域鎖） | 先執行 `MEM-H1`；鎖內依 `CMD-C1a` 對 `member_action` 執行單格原子 **`CAS-CLAIM`（`FindReplaceRequest`: `"解除綁定"` → `"⏳處理中#" + claim_uuid` + 同批次 `CAS_LOCK`）取得 `occurrencesChanged == 1`**（或由步驟 0 復原 `cmd_epoch == pre_epoch` 之未完成 `CLAIMED` 紀錄），且 `effective_member_snapshot_json.member_id` 非空 | **`UNBOUND_ISSUED`**（若當下 `trim(configured_bind_code)` 符合 `^[A-Za-z0-9]{6,}$` 且不在 `consumed_code_hashes` 內）或 **`UNBOUND_LOCKED`**（若為空或屬非法／已消費舊碼）：<br>1. 若 `BINDING_REGISTRY[member_id]` 仍為 `ACTIVE`，先將其設為 **`status = "REVOKED"`、`bind_epoch = prev_epoch + 1`**（若為 `CLAIMED` 中斷重入已屬 `REVOKED` 則冪等保持）；<br>2. 讀取 `raw_code = configured_bind_code`：若非空但屬非法／已消費碼，先執行 **`CODE-CAS-CLEAR`（`FindReplaceRequest(find = raw_code, replacement = "")`）**（若回傳 `occurrencesChanged == 0` 代表幹部恰好於該微秒改填新碼，同鎖立即重讀 `raw_code`），由此決定目標生效碼 `next_effective_code`（合法且未消費則為 `trim(raw_code)`，否則為 `""`）；<br>3. **單一原子 `Spreadsheets.batchUpdate` 同步提交**：一次寫入硬保護欄 **`line_sub = ""`、`bound_at = ""`、`bind_sig = ""`、`effective_bind_code = next_effective_code`、`member_audit_result` 及最終完成標記 `cmd_epoch = pre_epoch + 1`**（全有全無同時落盤，絕不可能出現 `cmd_epoch` 已推進但 `effective_bind_code` 未寫入之中斷態）；<br>4. 依 **`CMD-C1c` 對 `member_action` 執行單格原子 `CAS-CLEAR`** 並刪除 `CMD_CLAIM` 鍵（`AC-02d`、`AC-02e(3)`） | **三種配碼順序皆保證可重綁、完成標記與新碼啟用同批次原子落盤（`G02-015`），併發新碼與新指令零抹除零遺失** |
| **MEM-S1（跨世代延遲／重複觸發保護）** | `BOUND` 或 `UNBOUND_*` | 前次解綁之延遲或重複 `onEdit(e)` 於前次 `MEM-T2`（乃至後續新世代 `MEM-T1`）完成 `CAS-CLEAR` 後才取得全域鎖 | 鎖內讀取 `member_action` 儲存格（絕不單憑過期 `e.value` 執行）：(a) 若格內當下為 `""`，因前次解綁早已由 `CAS-CLAIM` 認領並由 `CAS-CLEAR` 清空，該遲到觸發器無可認領之非空指令；(b) 若列當下已為 `UNBOUND_*` 而幹部重複選取 `解除綁定`，`CAS-CLAIM` 認領後不變動 `REVOKED` 狀態僅提示已解綁並 `CAS-CLEAR` | **No-Op 安全結案**：當 `member_action == ""` 時 `0` 次寫入、**嚴禁對已由 `MEM-T1` 綁定之新世代 `BOUND` 列再次撤銷 `BINDING_REGISTRY` 或清空新世代綁定欄**；反之若幹部對新世代**真實再次選取** `member_action = 解除綁定`，格內值必為 `"解除綁定"`（絕不被舊處理器之 `CAS-CLEAR` 誤清），必成功經 `CAS-CLAIM` 執行解綁 | 單靠伺服器端唯一權杖 `CAS-CLAIM`/`CAS-CLEAR` 同時 100% 滿足「舊遲到事件不誤撤新綁定（`G02-007`）」與「新選取指令零覆寫零遺失（`G02-012`）」 |
| **MEM-T3（已綁定列預置新碼暫存／非法或舊碼條件式原子清理）** | `BOUND` | 幹部於選取 `解除綁定` 前，先在 `configured_bind_code` 填入值 → 名冊觸發器或 `CMD-H1` 定時巡檢（全域鎖） | 鎖內檢出該列為 `BOUND`、無待處理 `member_action == "解除綁定"` 且讀得 `raw_code = configured_bind_code != ""` | **維持 `BOUND`（`effective_bind_code` 嚴格維持 `""` 不變）**：<br>- 若 `trim(raw_code)` 符合 `^[A-Za-z0-9]{6,}$` **且不在 `consumed_code_hashes` 內**：**保留 `configured_bind_code` 作為待解綁預置碼不清除**，記錄審計雜湊並提示選取 `解除綁定` 後即啟用；<br>- 若格式不合法或**已存在於 `consumed_code_hashes`**：以 **`CODE-CAS-CLEAR`（單格 `FindReplaceRequest(find = raw_code, replacement = "", matchEntireCell: true)`）** 條件式清除並記錄拒絕原因（若微秒間幹部已改填合法未消費新碼，`occurrencesChanged == 0` 原封不動保留新碼並於同鎖重讀完成預置審計） | 預置合法未消費新碼絕不被誤刪（含清碼微秒競態與 `onEdit` 漏發場景），已消費舊碼條件式清除不留存復活，且解綁前 `effective_bind_code == ""` 絕不可提前綁定 |
| **MEM-X1（禁止）** | 任意狀態 | 無 `id_token`、空 `id_token` 或無效／偽造 `id_token` 送出綁定 | 驗章失敗或缺漏 | **拒絕（維持原狀態）** | 即使附帶偽造 `userId` 或正確 `bind_code` 一律回傳 `status = "error"`（`AC-02a`） |
| **MEM-X2（禁止）** | `UNBOUND_ISSUED` 或 `UNBOUND_LOCKED` | 缺漏 `bind_code`、送空字串 `""`、不符 `^[A-Za-z0-9]{6,}$` 或與 `effective_bind_code` 不符／已作廢舊碼 | `effective_bind_code` 為空或不相等 | **拒絕（維持原狀態）** | 防堵冒綁與舊碼／空碼配對漏洞（`AC-02b(1)`、`AC-02b(4)`、`AC-02d(2)`） |
| **MEM-X3（禁止）** | `BOUND` 或任何 `line_sub != ""` 之列 | 任何帳號嘗試線上綁定 `line_sub != ""` 之會員列（含已預置 `configured_bind_code` 但尚未執行 `MEM-T2` 解綁時） | 目標列 `line_sub != ""`（且 `effective_bind_code == ""`） | **拒絕（維持原列不被覆寫）** | 解綁完成前預置碼未生效，已綁定列絕不可經線上 API 覆寫轉綁（`AC-02b(4)`） |
| **MEM-X4（禁止）** | `UNBOUND_ISSUED`（另一列 M2） | 已存在於名冊另一列 M1 之帳號持 M2 正確資料與 `bind_code` 嘗試再綁定 M2 | 鎖內（`MEM-H1` 後）檢查 `caller_sub` 已出現於名冊任一列 | **拒絕（M1、M2 均不變）** | 禁止單一 LINE 帳號綁定多筆會員（`AC-02b(5)`、`INV-06`） |
| **MEM-X5（禁止）** | `PARTIAL_OR_CORRUPTED_AUTHORITY` | 鎖外讀取觀察到權威欄與 `BINDING_REGISTRY` 不一致 | `VALID_MEMBER_BINDING == false` | **Fail-Closed 攔截**（且進鎖即由 `MEM-H1` 自癒收斂） | 未完全吻合當代 `ACTIVE` 註冊表與 `bind_sig` 者永不授予會員資格或個資 |
| **MEM-X6（禁止）** | 任意狀態 | 名冊觸發器尚未取得全域鎖開始寫入前（或未寫入任何權威儲存即前置失敗） | — | **權威區零變更（Fail-Closed）**（若於跨儲存區寫入中途崩潰則由 `MEM-H1` 於下次進鎖確定性收斂） | 觸發器完成前 `effective_*`、`line_sub`、`bound_at`、`bind_sig` 不提前暴露未核准變更 |

---

### 4.3 報名、候補、繳費與取消狀態機（Registration `pay_status` State Machine）

#### 1. 狀態定義（單筆報名列之系統權威欄 `pay_status`）

| `pay_status` 值 | 狀態分類 | 計入有效正取人數 | 顯示於公開遮罩名冊 | 阻擋同帳號同場次重報 | 允許山友回報／更正末五碼 | 精確業務語意 |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **`未繳`** | 有效正取 | ✅ 是 | ✅ 是 | ✅ 是 | ✅ 是（僅限活動 `Open`） | 已取得正取名額（線上報名時正取未滿且無候補，或由第 1 順位候補經幹部 `遞補正取` 轉入），尚未回報匯款末五碼 |
| **`對帳中`** | 有效正取 | ✅ 是 | ✅ 是 | ✅ 是 | ✅ 是（僅限活動 `Open`，可更正末五碼） | 正取山友已回報 5 碼純數字匯款末五碼，等待財務幹部核對銀行入帳明細 |
| **`已繳`** | 有效正取 | ✅ 是 | ✅ 是 | ✅ 是 | ❌ 否（已銷帳鎖定末五碼） | 授權幹部已下達 `確認收款已繳` 完成對帳銷帳（同步觸發 `REQ-07` 至多一次收款通知流程） |
| **`候補`** | 候補隊列 | ❌ 否 | ✅ 是 | ✅ 是 | ❌ 否（未獲正取前禁填末五碼） | 報名當下正取已滿或場上已有既有候補人員，依單調遞增 `seq_no` 排入候補隊列等待幹部依序遞補 |
| **`取消`** | **單向終態** | ❌ 否 | ❌ 否（排除） | ❌ 否（允許建新列重報） | ❌ 否 | 經授權幹部下達 `標記取消` 之單向終態紀錄，已釋出正取名額或候補順位；**此列永不可原列恢復為正取或候補** |

```mermaid
stateDiagram-v2
    [*] --> 未繳 : 山友線上報名 [活動 Open、無未取消舊列、有效正取 < effective_max_people 且 候補人數 == 0]
    [*] --> 候補 : 山友線上報名 [活動 Open、無未取消舊列、有效正取 >= effective_max_people 或 候補人數 > 0]
    未繳 --> 對帳中 : 本人線上回報 5 碼末五碼 [活動 Open、有效 id_token]
    對帳中 --> 對帳中 : 本人線上更正 5 碼末五碼 [活動 Open、有效 id_token]
    未繳 --> 已繳 : 幹部指令 admin_action=確認收款已繳（鎖內更新並觸發 REQ-07 通知狀態機）
    對帳中 --> 已繳 : 幹部指令 admin_action=確認收款已繳（鎖內更新並觸發 REQ-07 通知狀態機）
    已繳 --> 已繳 : 幹部重複下達 確認收款已繳 或 重試收款通知（pay_status 不變，依 REQ-07 判斷略過或重試 4xx）
    候補 --> 未繳 : 幹部指令 admin_action=遞補正取 [鎖內：有效正取+1 <= effective_max_people 且 為最小 seq_no 之候補]
    候補 --> 已繳 : 幹部指令 admin_action=確認收款已繳 [鎖內：有效正取+1 <= effective_max_people 且 為最小 seq_no 之候補]
    未繳 --> 取消 : 幹部指令 admin_action=標記取消（釋出正取名額）
    對帳中 --> 取消 : 幹部指令 admin_action=標記取消（釋出正取名額）
    已繳 --> 取消 : 幹部指令 admin_action=標記取消（釋出正取名額）
    候補 --> 取消 : 幹部指令 admin_action=標記取消（放棄候補，釋出第 1 順位予下一序號候補）
    取消 --> [*] : 單向終態（若欲再次參加，須於活動 Open 時重新報名產生全新 seq_no 排入隊尾）
```

#### 2. `pay_status` 全部允許轉移（Allowed Transitions）明細表

| 轉移編號 | 原 `pay_status` | 觸發動作與執行角色 | 鎖內必要前置條件（必須全數滿足） | 目標 `pay_status` | 鎖內原子副作用（Side Effects） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **REG-T1** | （新列建立） | 已驗證社員／非會員於前端送出報名 → GAS（全域鎖） | 1. 當期活動 `effective_status == Open`；<br>2. `id_token` 驗章通過得 `line_sub`；<br>3. 同場次該 `line_sub` **無任何 `pay_status != 取消` 之紀錄**（`INV-05`）；<br>4. 名冊核驗無異常（若名冊有 `row.line_sub == line_sub` 則必須唯一且通過 `VALID_MEMBER_BINDING` 含 `bind_sig` 驗章，否則走 `REG-X9` 拒絕）；餐飲為合法 `葷`／`素`，且 5 項投保個資完整合法（社員自該唯一簽章核准列取且齊備，非會員由請求提供且齊備）；<br>5. **`當下有效正取人數 < effective_max_people` 且 `當下候補人數 == 0`**（`INV-02`、`INV-03`） | **`未繳`** | 指派全新最大 `seq_no`；寫入身分與應繳金額快照（`effective_member_price` 或 `effective_guest_price`）、投保個資、純文字手機、`last5 = ""`、`notify_state = EMPTY` |
| **REG-T2** | （新列建立） | 已驗證社員／非會員於前端送出報名 → GAS（全域鎖） | 滿足 `REG-T1` 條件 1～4，但當下 **`有效正取人數 >= effective_max_people` 或 `當下候補人數 > 0`**（含正取剛取消釋出空位、但場上仍有既有 `候補` 待遞補時，`AC-06d(2)`） | **`候補`** | 指派全新最大 `seq_no`（排入候補隊尾，絕不插隊）；寫入身分與應繳金額快照、投保個資、`last5 = ""`、`notify_state = EMPTY` |
| **REG-T3** | `未繳` | 報名者本人送出匯款末五碼 → GAS（全域鎖） | 1. 當期活動 `effective_status == Open`；<br>2. `id_token` 驗章通過且本人當期目標紀錄即為此列（嚴格 `caller_sub == row.line_sub`）；<br>3. `last5` 符合 `^[0-9]{5}$`（5 碼純 ASCII 數字，支援前導零） | **`對帳中`** | 末五碼儲存格強制以**純文字格式**寫入完整 5 碼字串（如 `"01234"`），更新回報時間（`AC-05a`） |
| **REG-T4** | `對帳中` | 報名者本人再次送出更正匯款末五碼 → GAS（全域鎖） | 同 `REG-T3` 條件 1～3 | **`對帳中`** | 末五碼儲存格以純文字覆寫更新為新 5 碼字串（如 `"00508"`），維持 `對帳中`（`AC-05a`） |
| **REG-T5** | `候補` | 幹部選取 `admin_action = 遞補正取` → GAS 編輯觸發器或 `CMD-H1` 定時補償（全域鎖，先經 `CMD-C1a` `CAS-CLAIM` + `CAS_LOCK` 認領為 `"⏳處理中#" + claim_uuid`） | 1. **`當下有效正取人數 + 1 <= effective_max_people`**（容量條件，`INV-02`）；<br>2. **此列為同場次所有 `pay_status == 候補` 紀錄中 `seq_no` 最小者**（FIFO 第 1 順位條件，`INV-04`） | **`未繳`** | 以**單一原子 `Spreadsheets.batchUpdate` 同步寫入 `pay_status = 未繳`、`admin_action_result` 與完成標記 `cmd_epoch = pre_epoch + 1`**；依 **`CMD-C1c` 對 `admin_action` 執行單格原子 `CAS-CLEAR`（僅匹配 `"⏳處理中#" + claim_uuid` → `""`）**；不發送收款通知（`AC-06d(3)`、`AC-07c(1)`） |
| **REG-T6** | `未繳` 或 `對帳中` | 幹部選取 `admin_action = 確認收款已繳` → GAS 編輯觸發器或 `CMD-H1` 定時補償（全域鎖，先經 `CMD-C1a` `CAS-CLAIM` + `CAS_LOCK` 認領） | 原狀態屬於有效正取 `{未繳, 對帳中}`（不增加有效正取總人數） | **`已繳`** | 嚴格遵循 `CMD-C1b` 兩階段提交：(1) 第 1 階段以單一原子 `batchUpdate` 同步寫入 `pay_status = 已繳`、`notify_state = SENDING`、新 `notify_retry_key`（**保持 `cmd_epoch == pre_epoch` 不推進**）；(2) 同鎖呼叫 4.4 節 LINE Push API；(3) 第 3 階段（`NTF-T2`/`T3`/`T4`）以單一原子 `batchUpdate` 同步提交最終 `notify_state`、`Notifications` 紀錄列、`admin_action_result` 與 **`cmd_epoch = pre_epoch + 1`**，再執行 **`CMD-C1c` 單格原子 `CAS-CLEAR`**（`AC-07a`） |
| **REG-T7** | `候補` | 幹部直接對候補列選取 `admin_action = 確認收款已繳` → GAS 觸發器或 `CMD-H1`（全域鎖，先經 `CMD-C1a` `CAS-CLAIM` + `CAS_LOCK` 認領） | 必須**同時滿足 `REG-T5` 之兩項條件**：<br>1. `當下有效正取人數 + 1 <= effective_max_people`；<br>2. 此列為同場次所有 `pay_status == 候補` 紀錄中 `seq_no` 最小之第 1 順位 | **`已繳`** | **與 `REG-T6`／`NTF-T1` 完全相同之兩階段提交（嚴禁於推播前先推進 `cmd_epoch`）**：(1) 第 1 階段以單一原子 `batchUpdate` 同步將 `pay_status = 已繳`、`notify_state = SENDING` 與新 `notify_retry_key` 一次落盤（**保持 `cmd_epoch == pre_epoch` 不變**，故若推播前或推播中崩潰，既無 `(已繳, EMPTY)` 半成品，亦必由 `CMD-H1` 步驟 0 依 `pre_epoch` 收斂至 `UNKNOWN_LOCKED`）；(2) 同鎖呼叫 LINE Push API；(3) 通知結果確定後於 `NTF-T2`/`T3`/`T4` 同批次提交最終 `notify_state`、`Notifications` 紀錄列、`admin_action_result` 與 **`cmd_epoch = pre_epoch + 1`**，最後執行 **`CMD-C1c` `CAS-CLEAR`** |
| **REG-T8** | `未繳`、`對帳中`、`已繳` 或 `候補` | 幹部選取 `admin_action = 標記取消` → GAS 編輯觸發器或 `CMD-H1` 定時補償（全域鎖，`CAS-CLAIM` + `CAS_LOCK` 認領） | 原狀態非 `取消`（若於前次推播期間幹部改選 `標記取消`，前次 `CAS-CLEAR` 必回 `occurrencesChanged == 0` 保留 `"標記取消"` 於格內，由同鎖迴圈或 `CMD-H1` 立即認領執行） | **`取消`** | 以**單一原子 `Spreadsheets.batchUpdate` 同步寫入 `pay_status = 取消`、取消結果與 `cmd_epoch = pre_epoch + 1`**（**保留既有 `notify_state`、`notify_retry_key` 與 `notified_at` 稽核值**；若遇前次崩潰殘留 `SENDING` 則於同批次同步收斂為 `UNKNOWN_LOCKED` 並補記 `Notifications` 告警列），再依 `CMD-C1c` 執行單格原子 `CAS-CLEAR`；釋出正取額度或候補第 1 順位，轉為 `取消` 後依 `NTF-X2` 永久禁止通知重試（`AC-06d`、`AC-07c(1)`） |

#### 3. `pay_status` 全部禁止轉移與邊界／併發攔截（Forbidden Transitions）明細表

| 攔截編號 | 原狀態／情境 | 嘗試之非法操作 | 鎖內攔截規則與保證結果（原狀態與試算表權威欄零污染） | 對應驗收條件 |
| :--- | :--- | :--- | :--- | :--- |
| **REG-X1** | 任意／未報名 | 活動 `effective_status != Open`（如 `Closed` 或無活動）時送出線上報名或末五碼回報 | 後端直接拒絕回傳 `status = "error"`，不新增報名列、不修改末五碼 | `AC-01b`、`AC-03a(1)`、`AC-05b(3)`、`AC-06b(3)` |
| **REG-X2** | 本人已有 `未繳`／`對帳中`／`已繳`／`候補` 紀錄 | 同一 `line_sub` 於同場次重複點擊、網路逾時重送或再次送出報名請求 | 全域鎖內檢出已有非 `取消` 紀錄，拒絕新增並回傳 `status = "error"`；原紀錄之 `seq_no`、`pay_status`、餐飲與末五碼完全不變 | `AC-03c(1)`、`INV-05` |
| **REG-X3** | 僅剩最後 `K` 個正取名額（如 `K=1`）、候補 `0` 人 | `M` 個（`M > K`，如 3 個）不同有效帳號同時併發送出報名請求 | 全域排隊鎖強制將 `M` 筆請求依取得鎖先後序列化：前 `K` 筆走 `REG-T1` 成為 `未繳`（使有效正取精準等於 `effective_max_people`），第 `K+1` 至第 `M` 筆於鎖內見正取已滿走 `REG-T2` 成為 `候補`；`M` 筆全數寫入無掉單、無覆蓋、零超收 | `AC-03d`、`INV-02` |
| **REG-X4** | `候補`、`已繳`、`取消` 或無報名／他人紀錄 | 送出末五碼回報（或夾帶參數企圖修改他人報名列，或格式非 `^[0-9]{5}$`） | 鎖內拒絕回傳 `status = "error"`：`候補` 未獲正取禁填、`已繳` 已銷帳禁改、`取消` 已失效禁填、他人資料依 `caller_sub` 強制隔離；試算表零變更 | `AC-05b(4)`～`(12)` |
| **REG-X5** | `候補`（當下 `有效正取人數 >= effective_max_people`） | 幹部對候補列下達 `遞補正取` 或 `確認收款已繳`（含觸發器執行前／觸發器失敗／觸發器鎖內執行） | (1) 觸發器執行前或失敗時：幹部僅改 `admin_action`，`pay_status` 始終為 `候補`（零超額視窗）；<br>(2) 觸發器（或 `CMD-H1`）取得鎖並經 `CAS-CLAIM` 認領後：檢出 `有效正取人數 + 1 > effective_max_people`，拒絕變更（維持 `候補`）、不發推播、於 `admin_action_result` 寫入 `拒絕：正取名額已滿`、推進 `cmd_epoch = pre_epoch + 1` 並依 **`CMD-C1c` 單格原子 `CAS-CLEAR` 清除該認領權杖** | `AC-06c`、`INV-02` |
| **REG-X6** | `候補`（非第 1 順位，即存在 `seq_no` 更小之 `候補` 列 D 尚未處理） | 場上有空位時，幹部單獨對後序候補 H 下達 `遞補正取`／`確認收款已繳`，或同時對 D 與 H 下達指令而 **H 之觸發器搶先取得全域鎖** | H 之觸發器於鎖內認領後檢出前序 D 仍為 `pay_status == 候補`，違反 `INV-04`，**立即拒絕越序遞補**（H 維持 `候補` 不佔用空位、記錄 `拒絕：須依候補序號依序遞補，前序候補放棄請先標記取消`、推進 `cmd_epoch` 並依 `CMD-C1c` `CAS-CLEAR` 清除權杖）；隨後（或同鎖巡檢）D 取得處理時空位仍在且 D 為最小 `seq_no`，故任何競爭順序下均保證僅第 1 順位 D 遞補成功 | `AC-06d(3)`、`INV-04` |
| **REG-X7** | `取消`（單向終態） | 幹部對已 `取消` 之紀錄下達 `遞補正取`、`確認收款已繳` 或 `重試收款通知`，或嘗試原列恢復 | 鎖內認領後一律拒絕變更（`pay_status` 永久維持 `取消`、不發推播、記錄 `拒絕：已取消紀錄為終態不得原列恢復，請重新報名`、推進 `cmd_epoch` 並依 `CMD-C1c` `CAS-CLEAR` 清除權杖），徹底杜絕舊序號 `取消` 列復活插隊跳過既有 `候補` | `AC-06d(1)`、`INV-05` |
| **REG-X8** | `未繳`、`對帳中` 或 `已繳` | 幹部誤對非 `候補` 之正取列下達 `遞補正取`，或山友嘗試自前端呼叫取消 | 對正取列下達 `遞補正取` 於鎖內認領後拒絕／略過（維持原正取狀態不變、記錄提示、推進 `cmd_epoch` 並依 `CMD-C1c` `CAS-CLEAR` 清除權杖）；前端無自助取消入口（`OUT-03`） | `OUT-03`、`REQ-06` |
| **REG-X9** | 名冊存在手填未簽章／衝突 `line_sub`（`ANOMALY_*`） | 帳號於名冊有 `row.line_sub == caller_sub` 但未通過 `VALID_MEMBER_BINDING`（如幹部手動填入 `line_sub` 缺合法 `bind_sig`，且觸發器尚未清理或失敗）時送出報名 | 鎖內檢出 `VALID_MEMBER_BINDING == false`，**立即拒絕報名回傳 `status = "error"`**（0 筆新增，絕不授予 `effective_member_price`、絕不讀取或複製該列投保個資） | `REQ-02`、`REQ-03`、`INV-06` |

---

### 4.4 收款通知鎖定狀態機（Payment Notification `notify_state` State Machine）

#### 1. 狀態定義（單筆報名列之系統權威通知欄 `notify_state`）
- **`EMPTY`（未發送初始態）**：尚未執行過任何收款確認推播嘗試；`notify_retry_key` 與 `notified_at` 均為空白。
- **`SENDING`（先佔位發送在途態）**：觸發器於全域排隊鎖內已指派唯一 UUID `notify_retry_key`、將 `notify_state` 寫為 `SENDING` 並完成強制落盤（`flush`），正準備或正在呼叫外部 LINE Messaging Push API。**若因執行環境超時或崩潰導致殘留 `SENDING`，後續任何觸發進入鎖內均將殘留 `SENDING` 視為結果未明之不可重送鎖定態（等同 `UNKNOWN_LOCKED`），絕不重發或產生新 UUID**。
- **`SENT`（已送達／已受理終態）**：LINE Push API 回傳明確成功（HTTP `200`）或同重試鍵已受理（HTTP `409 Conflict`）；已寫入非空 `notified_at` 時間戳記並新增 `SUCCESS` 通知紀錄，永久禁止再次發送。
- **`FAILED_RETRYABLE`（明確未投遞可重試態）**：LINE Push API 回傳明確拒絕受理且保證未投遞之用戶端／關係錯誤（HTTP `400` / `401` / `403` / `404`，如山友尚未加官方帳號好友或封鎖官方帳號）；`notified_at` 維持空白並寫入 `FAILED` 通知紀錄。此為除 `EMPTY` 外**唯一允許後續重試發送**之狀態。
- **`UNKNOWN_LOCKED`（結果未明永久鎖定終態）**：外部 Push 呼叫發生網路逾時、連線中斷、HTTP `5xx` 或其他無法排除 LINE 伺服器已收件投遞之異常；寫入 `UNKNOWN_LOCKED` 告警紀錄，`notified_at` 維持空白，**永久鎖定禁止任何重送與新 UUID 產生**，嚴格兌現「每筆報名至多 1 則收款推播（`<= 1`）」承諾（此時該列 `pay_status` 已為 `已繳`，山友可於活動頁檢視本人已繳狀態，幹部亦可依告警紀錄人工確認）。

```mermaid
stateDiagram-v2
    [*] --> EMPTY : 報名紀錄建立（pay_status 為 未繳 或 候補）
    EMPTY --> SENDING : 幹部確認收款已繳（鎖內 pay_status 轉為 已繳 + 寫入唯一 notify_retry_key + flush 落盤）
    SENDING --> SENT : LINE Push 回傳 HTTP 200 或同鍵 HTTP 409（寫入 notified_at 與 SUCCESS 紀錄）
    SENDING --> FAILED_RETRYABLE : LINE Push 回傳明確未投遞 HTTP 400/401/403/404（notified_at 維持空、寫入 FAILED 紀錄）
    SENDING --> UNKNOWN_LOCKED : LINE Push 逾時 / 斷線 / HTTP 5xx / 未知異常（寫入 UNKNOWN_LOCKED 告警、永久禁重送）
    FAILED_RETRYABLE --> SENDING : 幹部下達 重試收款通知 或 確認收款已繳 [鎖內核驗 pay_status == 已繳，配新 notify_retry_key + flush 落盤]
    SENT --> SENT : 任何重試或重複確認收款指令（鎖內直接略過，0 次外部 API 呼叫）
    UNKNOWN_LOCKED --> UNKNOWN_LOCKED : 任何重試或重複確認收款指令（鎖內永久拒絕，0 次外部 API 呼叫）
    SENDING --> SENDING : 併發第2執行緒或崩潰殘留 SENDING 後收到重試指令（鎖內視同結果未明永久拒絕，0 次外部 API 呼叫）
```

#### 2. 全域鎖持有時序、取消交錯保護與 `notify_state` 允許／禁止轉移明細表

- **全域排隊鎖持有、釋放時點與 `CMD-C1`／`CMD-H1` 單格權杖原子 CAS 保護**：
  - 執行 `確認收款已繳`（`NTF-T1`）或 `重試收款通知`（`NTF-T5`）時（無論由 `onEdit` 觸發或 `CMD-H1` 定時補償觸發），GAS **於單次全域排隊鎖持有期間內不釋放鎖**，連續完成四個步驟：(0) 先依 `CMD-C1a` 對 `admin_action` 單格執行 `Spreadsheets.batchUpdate`（`CAS-CLAIM` + `CAS_LOCK`：將指令原子替換為唯一權杖 `"⏳處理中#" + claim_uuid`、持久化 `CLAIMED` 後解除臨時鎖）；(1) 狀態核驗後以單一原子 `batchUpdate` 先寫入 `pay_status = 已繳`（若原未為 `已繳`）、`notify_state = SENDING`、新 UUID `notify_retry_key`（**此時保持 `cmd_epoch == pre_epoch` 不推進**，確保若外部呼叫中途崩潰，步驟 0 復原必進入 `SENDING → UNKNOWN_LOCKED` 收斂分支）；(2) 以有界短逾時（例如 `<= 10` 秒）呼叫外部 LINE Push API；(3) 依回應以**單一原子 `Spreadsheets.batchUpdate` 同步寫回最終 `notify_state`（`SENT` + `notified_at` / `FAILED_RETRYABLE` / `UNKNOWN_LOCKED`）、`Notifications` 分頁對應稽核紀錄列、`admin_action_result` 及最終完成標記 `cmd_epoch = pre_epoch + 1`**，再依 **`CMD-C1c` 對 `admin_action` 單格執行 `FindReplaceRequest`（`CAS-CLEAR`：僅當儲存格仍等於 `"⏳處理中#" + claim_uuid` 時才原子替換為 `""`）** 並刪除 `CMD_CLAIM:<row_key>`。若推播執行期間或 `CAS-CLEAR` 前一微秒幹部於 UI 改選 `標記取消` 或再次選取相同指令，因格內值已不匹配該唯一權杖，`CAS-CLEAR` 於試算表伺服器原子回傳 `occurrencesChanged == 0`（**即使新 `onEdit` 完全漏發或尚未啟動，新指令亦 100% 保留於儲存格內絕不被清掉**），且當前持鎖執行緒立即於同鎖迴圈接續 `CAS-CLAIM` 認領執行完畢後才釋放全域排隊鎖。
- **極端異常交錯下之 `取消` 終態不覆寫保護（Post-Call Re-Read Rule）**：
  - 步驟 (3) 寫回前，程式必須再次讀取該列當下 `pay_status`：萬一因執行環境異常失去鎖而使該列已被 `REG-T8` 改為 `取消`（即當下為 `(取消, SENDING)` 或已被正規化為 `(取消, UNKNOWN_LOCKED)`），步驟 (3) **絕對不得改寫 `pay_status`**（嚴格保持 `pay_status == 取消` 單向終態，`INV-05`），僅單獨更新 `notify_state` 與新增通知稽核紀錄；且一旦 `pay_status == 取消`，即便 `notify_state` 記為 `FAILED_RETRYABLE`，後續亦依 `NTF-X2` 永久拒絕一切重試通知。

| 轉移／攔截編號 | 原 `(pay_status, notify_state)` | 觸發指令與情境 | 鎖內先佔位與外部呼叫行為 | 目標 `(pay_status, notify_state)` 與紀錄結果 | 對應驗收條件 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **NTF-T1（首次先佔位）** | `({未繳, 對帳中} 或通過容量+第1順位之 候補, EMPTY)` | `admin_action = 確認收款已繳`（`REG-T6`／`REG-T7`） | 全域鎖持有期間內先經 `CAS-CLAIM` + `CAS_LOCK` 認領 `admin_action`，再以**單一原子 `batchUpdate` 同步寫入 `pay_status = 已繳`、`notify_state = SENDING`、唯一 UUID `notify_retry_key`（保持 `cmd_epoch == pre_epoch` 不推進）**後，於同一鎖內帶 `X-Line-Retry-Key` 以有界逾時呼叫 LINE Push API | 先進入 `(已繳, SENDING)`，再於同一鎖釋放前依 HTTP 回應由 `NTF-T2`、`NTF-T3` 或 `NTF-T4` 同批次寫入最終狀態與 `cmd_epoch = pre_epoch + 1`，最後依 `CMD-C1c` `CAS-CLEAR` 清除權杖 | `AC-07a`、`AC-07b(1)` |
| **NTF-T2（明確成功）** | `(已繳, SENDING)`（或極端異常交錯下之 `(取消, SENDING)`） | LINE Push 回傳 HTTP `200` 或同鍵 HTTP `409` | 同一鎖內以**單一原子 `Spreadsheets.batchUpdate`** 寫回（寫回前重檢 `pay_status`，若已為 `取消` 則絕不改回 `已繳`） | **`(原 pay_status [已繳 或 取消], SENT)`**：同批次原子寫入非空 `notified_at`、`Notifications` 分頁 `SUCCESS` 紀錄列、`admin_action_result` 及 **`cmd_epoch = pre_epoch + 1`** | `AC-07a` |
| **NTF-T3（明確 4xx 未投遞）** | `(已繳, SENDING)`（或極端異常交錯下之 `(取消, SENDING)`） | LINE Push 回傳 HTTP `400` / `401` / `403` / `404` | LINE 官方保證 `0` 則投遞；寫回前重檢 `pay_status` 不覆寫 `取消`，以**單一原子 `batchUpdate`** 提交 | **`(原 pay_status [已繳 或 取消], FAILED_RETRYABLE)`**：`notified_at` 維持空，同批次原子新增 `Notifications` 分頁 `FAILED` 與狀態碼、`admin_action_result` 及 **`cmd_epoch = pre_epoch + 1`**（若 `pay_status == 取消`，後續由 `NTF-X2` 禁重試） | `AC-07c(2)` |
| **NTF-T4（結果未明鎖定）** | `(已繳, SENDING)`（或極端異常交錯下之 `(取消, SENDING)`） | LINE Push 發生逾時、網路中斷、HTTP `5xx`，或 **`CMD-H1` 步驟 0／`REG-T8` 收斂前次推播中途崩潰殘留之 `(SENDING, cmd_epoch == pre_epoch)`** | 無法排除伺服器已投遞，禁止自動或人工重送；寫回前重檢 `pay_status` 不覆寫 `取消`，以**單一原子 `batchUpdate`** 提交 | **`(原 pay_status [已繳 或 取消], UNKNOWN_LOCKED)`**：`notified_at` 維持空，同批次原子新增 `Notifications` 分頁 `UNKNOWN_LOCKED` 告警列、`admin_action_result` 及 **`cmd_epoch = pre_epoch + 1`** | `AC-07b(2)` |
| **NTF-T5（合法 4xx 後重試）** | `(已繳, FAILED_RETRYABLE)` | 山友加好友後，幹部下達 `重試收款通知` 或 `確認收款已繳` | 全域鎖持有期間內確認 **`pay_status == 已繳` 且 `notify_state == FAILED_RETRYABLE`**，以單一原子 `batchUpdate` 指派新 UUID `notify_retry_key`、寫入 `notify_state = SENDING`（**保持 `cmd_epoch == pre_epoch` 不推進**）後於同一鎖內呼叫 LINE Push API | 先進入 `(已繳, SENDING)`，再於同一鎖釋放前由 `NTF-T2`/`T3`/`T4` 同批次收斂並推進 `cmd_epoch = pre_epoch + 1` | `AC-07c(2)` |
| **NTF-X1（併發雙觸發／已送達／未明終態攔截）** | `(已繳, {SENDING, SENT, UNKNOWN_LOCKED})` | 併發第 2 個觸發執行緒、幹部重複點選 `確認收款已繳`，或於逾時／崩潰殘留 `SENDING`／`UNKNOWN_LOCKED` 後點選 `重試收款通知` | 若為併發第 2 執行緒見 `admin_action` 已空或已認領則直接 No-Op；若為新認領之重選指令，全域鎖內見 `notify_state` 為 `SENDING`、`SENT` 或 `UNKNOWN_LOCKED`，**立即拒絕發送（`0` 次外部 Push API 呼叫、絕不改寫 `notify_retry_key`）**，推進 `cmd_epoch` 並依 `CMD-C1c` 單格原子 `CAS-CLEAR` 清除該認領權杖 | 維持原 `(已繳, SENDING / SENT / UNKNOWN_LOCKED)`（若為前次崩潰殘留 `SENDING`，可於鎖內同步標註收斂為 `UNKNOWN_LOCKED` 永久鎖定） | `AC-07a`、`AC-07b(1)`、`AC-07b(2)`、`INV-07` |
| **NTF-X2（非已繳狀態與已取消列禁重試通知）** | `(pay_status != 已繳, 任意 notify_state)`（含 `未繳`、`對帳中`、`候補`，以及原為 `(已繳, FAILED_RETRYABLE)` 後經 `REG-T8` 轉為 **`(取消, FAILED_RETRYABLE)`** 之列） | 幹部誤對尚未銷帳或已 `取消` 之列下達 `重試收款通知`（或對 `取消` 列下達 `確認收款已繳`） | 全域鎖內認領後檢出 `pay_status != 已繳`，**立即拒絕（`0` 次外部 Push API 呼叫）**，推進 `cmd_epoch` 並依 `CMD-C1c` 單格原子 `CAS-CLEAR` 清除該認領權杖 | 原 `(pay_status, notify_state)` 完全不變，`admin_action_result` 記錄 `拒絕：僅限「已繳」且通知狀態為可重試失敗之紀錄可重試通知` | `AC-07c(1)`、`INV-05`、`INV-07` |

---

## 五、與 Gate 1 需求規格之完整追溯對照表（Traceability to Gate 1）

| Gate 1 需求／排除項 | 本文件對應章節、狀態機與不變量 | 一致性檢核結論 |
| :--- | :--- | :--- |
| **`REQ-01`** 開頁、活動 10 項配置與 4 項名額／餐飲統計 | 第 1 節（當期活動、單格 `effective_snapshot_json`、`effective_max_people`、有效正取與葷素統計）、第 4.1 節活動狀態機與 `ACT-H1` | 100% 對齊（所有查詢僅讀單格 `effective_snapshot_json` 零半成品撕裂；`取消` 與 `候補` 嚴格排除於有效正取與正取葷素統計外） |
| **`REQ-02`** `id_token` 驗章、`bind_code` 防冒綁與幹部解綁復原 | 第 1 節（`line_sub`、正規化手機、`bind_code`、`BINDING_REGISTRY`、`effective_member_snapshot_json`）、第 2 節角色矩陣、第 4.2 節 `MEM-H1`～`MEM-X6`、`INV-06` | 100% 對齊（硬保護權威欄＋`member_action = 解除綁定` 經 `CMD-C1` 單格權杖原子 CAS 與 `CMD-H1` 定時補償觸發鎖內同步撤銷 `BINDING_REGISTRY` 並清空 `line_sub`／`bound_at`，跨儲存區中斷由 `MEM-H1` 自癒收斂） |
| **`REQ-03`** 報名檢核、正候補邊界、防插隊、重送防呆與併發鎖 | 第 1 節（`seq_no`、快照、目標紀錄）、第 4.3 節 `REG-T1`、`REG-T2`、`REG-X1`～`REG-X3`、`INV-02`、`INV-03`、`INV-05` | 100% 對齊（含 `取消` 終態重報給新 `seq_no` 排隊尾、新紀錄不被歷史 `取消` 列遮蔽） |
| **`REQ-04`** 公開遮罩名冊（1/2/3+ 字規則）、本人查詢與個資隔離 | 第 1 節（投保必要個資、遮罩姓名、本人目標紀錄）、第 2.2 節可見性矩陣 | 100% 對齊（投保個資單向入表永不經 API 回傳，他人末五碼嚴格隔離） |
| **`REQ-05`** 前導零 5 碼末五碼純文字儲存與狀態／越權攔截 | 第 1 節（`last5`）、第 4.3 節 `REG-T3`、`REG-T4`、`REG-X1`、`REG-X4` | 100% 對齊（僅限活動 `Open` 且本人目標列為 `未繳`／`對帳中`） |
| **`REQ-06`** 私密試算表權限、兩階段容量下調保護與 FIFO 候補遞補 | 第 1 節（單格 JSON 原子快照、`CMD-C1` 單格權杖原子 CAS 與 `CMD-H1` 定時補償）、第 2 節、第 4.1 節 `ACT-T3`/`ACT-X1`/`ACT-H1`、第 4.3 節 `REG-T5`/`REG-T7`/`REG-T8`/`REG-X5`～`REG-X8`、`INV-02`、`INV-04` | 100% 對齊（零短暫超額視窗、零十欄部分落盤混合讀取、伺服器端唯一權杖原子 `FindReplaceRequest` 確保零清格覆寫新指令與觸發器漏發自動補償、鎖內容量＋最小 `seq_no` 雙重核驗） |
| **`REQ-07`** 幹部收款確認與嚴格至多一次（`<= 1`）LINE 推播 | 第 4.3 節 `REG-T6`/`REG-T7`、第 4.4 節 `NTF-T1`～`NTF-X2`、`INV-07` | 100% 對齊（先佔位落盤、4xx 可連續多次 `重試收款通知` 不被誤濾、逾時/5xx/殘留 `SENDING` 永久鎖定禁重送） |
| **`OUT-01` ～ `OUT-05`** 排除範圍 | `INV-01`（禁多場 `Open`）、`REG-X8`（禁前端自助取消與自動遞補）、`INV-05`（一人一 LINE 單筆有效報名）、無金流與獨立管理後台角色 | 100% 對齊（無任何偷加或遺漏範圍） |
