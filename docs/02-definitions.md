# Gate 2 — 領域名詞、角色權限、狀態機與允許／禁止轉移定義（Domain Definitions & State Machines）

> **目前專案狀態聲明**：本文件依據已合併入 `main` 之 Gate 1 需求規格（`docs/01-requirements.md`），嚴格定義本版（v1）之領域核心名詞、角色權限邊界、各實體狀態機、合法／非法狀態轉移條件（含併發競爭與異常邊界）及全域狀態不變量。**截至本文件提交時，僅 Gate 0 與 Gate 1 已合併；Gate 3（系統架構）至 Gate 7（實測驗收）以及所有前端、LINE LIFF、Google Apps Script（GAS）與私密試算表均屬「待實作／未驗收」狀態**，未撰寫任何應用程式碼，亦未引用 `archive/unverified-prototype-359d46f/` 封存原型作為依據。

---

## 一、領域核心名詞定義（Domain Glossary）

本系統所有後續規格（Gate 3–5）、程式實作（Gate 6）與實測驗收（Gate 7）均須嚴格採用以下唯一定義，不得混用或自行擴張語意：

| 分類 | 標準名詞（識別稱謂） | 精確定義與判定／計算規則 | 對應 Gate 1 需求 |
| :--- | :--- | :--- | :--- |
| **身分與綁定** | **LINE 帳號唯一識別（`line_sub`）** | 由前端自 LINE LIFF 取得 `id_token` 送交後端，經後端向 LINE 官方驗證服務驗章成功後取回之使用者唯一主體識別碼（Subject Identifier）。前端自行傳入之任何未驗章 `userId` 一律視為不可信輸入並予忽略／拒絕。 | `REQ-02` |
| **身分與綁定** | **正規化聯絡手機（Normalized Phone）** | 將原始輸入去除空白與半形連字號 `-` 後之純 ASCII 數字字串（台灣行動電話格式 `^09[0-9]{8}$`，共 10 碼並保留前導 `0`）。所有儲存格寫入強制採純文字格式；首次會員綁定比對時，輸入值與名冊值均先經此正規化再做完全相等比對（例如 `0912-345-678` 正規化為 `0912345678`）。 | `REQ-02`、`REQ-03` |
| **身分與綁定** | **私密一次性綁定碼（`bind_code`）** | 會務幹部預先配發於私密會員名冊、私下交付會員本人之高熵英數碼（去除首尾空白後須為至少 6 碼之純英數字串，不含空白）。比對採**非空且字元完全一致**；一旦綁定成功立即於全域鎖內清空為空字串 `""`（一次性作廢）。`bind_code` 為空字串之會員列永遠不得與任何輸入（含空字串）配對成功。 | `REQ-02` |
| **身分與綁定** | **當下會員身分（Current Membership Role）** | 依呼叫者經官方驗章之 `line_sub` 於私密會員名冊即時查表判定：若名冊存在唯一一列其 `line_sub` 與呼叫者完全相符，當下識別為 **`會員`**（適用當期 `member_price`）；否則一律識別為 **`非會員`**（適用當期 `guest_price`）。若幹部於名冊清空原 `line_sub`，該帳號於下一次查詢或新報名立即降為 `非會員`。 | `REQ-02` |
| **身分與綁定** | **投保必要個資（Insurance PII）** | 辦理旅行平安險所需之 5 項個人敏感欄位：`真實姓名`、`聯絡手機`、`身分證字號`、`出生年月日`、`緊急聯絡人與電話`。採**「單向寫入私密試算表、任何 API 永不回傳」**保護原則。已綁定 `會員` 報名時由後端自名冊讀取快照寫入（若名冊缺漏任一項則拒絕報名）；`非會員` 報名時須於請求完整填報。 | `REQ-02`、`REQ-03`、`REQ-04`、`REQ-06` |
| **活動與容量** | **幹部設定欄 vs. 系統權威欄** | 試算表中由幹部直接編輯之輸入欄位（如活動之 `configured_max_people`、`configured_status`，報名列之 `admin_action`）稱為**幹部設定／指令欄**；受工作表保護範圍保護、僅由 GAS 於全域排隊鎖內驗證通過後寫入之欄位（如 `effective_max_people`、`effective_status`、`pay_status`、`notify_state`、`notify_retry_key`、`notified_at`、`seq_no`）稱為**系統權威欄**。所有對外查詢、名額統計與狀態轉移前置判斷，一律僅以**系統權威欄**為唯一依據（Fail-Closed）。 | `REQ-01`、`REQ-06`、`REQ-07` |
| **活動與容量** | **當期活動（Current Activity）** | 系統對外服務之目標活動列，依活動設定表之系統權威開放狀態（`effective_status`）唯一決定：(1) 若存在唯一一列 `effective_status == Open`，該列即為當期活動；(2) 若全表無 `effective_status == Open` 之列，但存在至少一列 `effective_status == Closed`，取**最後一列** `effective_status == Closed` 之活動列作為截止展示對象；(3) 若全表無任何 `effective_status` 為 `Open` 或 `Closed` 之活動列（例如空表或僅有尚未核准生效之草稿列），視為「無當期活動」並回傳明確錯誤。 | `REQ-01`、`OUT-02` |
| **活動與容量** | **生效正取名額上限（`effective_max_people`）** | 當期活動經全域鎖核准生效之正取人數上限（正整數 `>= 1`）。幹部修改 `configured_max_people` 時，唯有滿足正整數且 `>= 當下同場次有效正取人數` 方能同步更新至 `effective_max_people`；未執行或核驗失敗期間維持原值不變。 | `REQ-01`、`REQ-03`、`REQ-06` |
| **報名與統計** | **報名序號（`seq_no`）** | 同一 `activity_id` 下，新報名紀錄於全域排隊鎖內成立並附加寫入時，由系統指派之嚴格單調遞增正整數（`1, 2, 3, ...`）。**即使後續任何紀錄轉為 `取消`，既有與後續紀錄之 `seq_no` 亦永不重用、永不重排**；`取消` 後重新報名者一律取得當下隊尾之全新更大 `seq_no`。 | `REQ-03`、`REQ-04`、`REQ-06` |
| **報名與統計** | **報名身分與應繳金額快照（Registration Snapshot）** | 報名成立寫入當下固定記錄於該報名列之身分（`會員`／`非會員`）、應繳標準金額（`member_price` 或 `guest_price`）及投保個資快照。後續活動調整費用或名冊解綁**不溯及既往改寫**已成立報名列之快照金額（候補遞補為正取時亦沿用該列報名時記錄之應繳標準金額；若屬冒綁爭議列則由幹部標記 `取消`）。 | `REQ-02`、`REQ-03`、`REQ-06` |
| **報名與統計** | **有效正取人數（Effective Confirmed Count）** | 同場次活動中，系統權威狀態 `pay_status` 屬於 **`{未繳, 對帳中, 已繳}`** 三態之一之報名紀錄總筆數（`pay_status` 為 `候補` 或 `取消` 者一律不計入）。其中 `正取葷食人數` 與 `正取素食人數` 為上述有效正取集合內分別依餐飲為 `葷`、`素` 之子集計數（兩者總和恆等於 `有效正取人數`）。 | `REQ-01`、`REQ-03`、`REQ-06` |
| **報名與統計** | **當期候補人數與第 1 順位候補** | 同場次活動中 `pay_status == 候補` 之報名紀錄總筆數稱為**當期候補人數**；在所有 `pay_status == 候補` 之紀錄中，**`seq_no` 最小**之唯一一筆紀錄定義為當下**第 1 順位候補**（First-in-Line Waitlisted Record）。 | `REQ-01`、`REQ-03`、`REQ-06` |
| **報名與統計** | **本人當期目標報名紀錄（Caller Target Record）** | 針對攜帶有效 `id_token` 之呼叫者 `(activity_id, line_sub)`：(1) 若存在非 `取消` 紀錄（`pay_status IN {未繳, 對帳中, 已繳, 候補}`，依不變量至多 1 筆），以**該筆非 `取消` 紀錄**為本人當期目標報名紀錄（供本人狀態查詢及末五碼回報定位，絕不被同帳號先前已 `取消` 之舊列遮蔽）；(2) 若無非 `取消` 紀錄但有歷史 `取消` 紀錄，本人狀態查詢回傳 `seq_no` 最大之最新一筆 `取消` 紀錄（此時允許重新報名，但拒絕末五碼回報）；(3) 若完全無紀錄，視為當期未報名。 | `REQ-03`、`REQ-04`、`REQ-05` |
| **去識別與對帳** | **遮罩姓名（Masked Name）** | 後端對公開名冊與本人摘要輸出之去識別化姓名（先去除原始真實姓名首尾空白後依字元數轉換）：1 字姓名轉為 `Ｏ`（`陳` → `Ｏ`）；2 字姓名遮罩第 2 字（`王美` → `王Ｏ`）；3 字（含）以上姓名固定遮罩第 2 字並保留第 1 字與第 3 字起全部字元（`林志豪` → `林Ｏ豪`、`歐陽修明` → `歐Ｏ修明`）。 | `REQ-04` |
| **去識別與對帳** | **匯款帳號末五碼（`last5`）** | 正取山友轉帳後回報之本人匯款帳戶末 5 碼，格式嚴格限定為 **5 碼純 ASCII 數字（`^[0-9]{5}$`）**，允許前導零（如 `01234`、`00508`）。試算表儲存格強制以純文字儲存，讀回恆為 5 字元字串，僅限呼叫者本人與私密試算表授權幹部可見。 | `REQ-04`、`REQ-05`、`REQ-06` |
| **併發與通知** | **全域排隊鎖（Global Queue Lock）** | 後端針對所有跨列讀取後寫入之關鍵交易（會員綁定、活動配置核准、報名寫入與名額判定、末五碼回報、幹部指令處理與收款通知先佔位）強制取得之全系統互斥鎖，確保任何併發請求與安裝型觸發器均嚴格序列化執行，無競態超收或雙重佔位。 | `REQ-02`、`REQ-03`、`REQ-05`、`REQ-06`、`REQ-07` |

---

## 二、角色定義、操作權限與資料可見性矩陣（Roles & Privileges）

### 2.1 系統角色與信任等級定義

1. **未登入訪客（Anonymous Visitor）**：未攜帶 `id_token` 開啟活動頁或呼叫公開查詢之一般使用者。僅具公開去識別化資訊唯讀權。
2. **已驗證 LINE 非會員（Authenticated Guest）**：攜帶經後端向 LINE 官方驗證有效之 `id_token`（取得可信 `line_sub`），且該 `line_sub` 當下未存在於私密會員名冊任何一列之使用者。
3. **已綁定社員（Authenticated Bound Member）**：攜帶經後端向 LINE 官方驗證有效之 `id_token`，且其 `line_sub` 唯一存在於私密會員名冊某一會員列之使用者。
4. **授權會務幹部（Authorized Club Officer — 總幹事／財務）**：以名列私密 Google 試算表「受限（Restricted）」共用授權清單之 Google 帳號操作試算表之幹部。擁有完整未遮罩明細檢視權及「幹部設定／指令欄」編輯權，但**不得直接手動覆寫受保護之系統權威欄**。
5. **GAS 系統權威執行體（GAS System Authority）**：負責執行後端請求與安裝型編輯觸發器之受信服務身分，為唯一允許於全域排隊鎖內寫入系統權威欄、讀寫私密試算表與呼叫外部 LINE 官方驗證／推播介面之主體。
6. **異常／未授權呼叫主體（Rejected / Unauthorized Principal — 攔截對象）**：
   - **憑證缺漏或無效之需驗章請求呼叫者**：針對需驗章操作（本人專屬狀態查詢、會員首次綁定、報名送出、末五碼回報）未帶 `id_token`、帶空字串，或於**任何請求**中帶入無效／過期／偽造 `id_token` 者，**一律直接拒絕並回傳錯誤（`status = "error"`），絕不靜默降級為未登入訪客放行**（嚴格對應 `AC-02a` 與 `AC-04a` 之區隔）。
   - **未獲授權之外部或第三方 Google 帳號**：未登入 Google 或未列入私密試算表共用清單之任何第三方帳號，對試算表檢視、匯出（如 `/export?format=csv`）與寫入均完全阻斷（`AC-06a`）。

### 2.2 角色 × 操作權限與活動狀態前置矩陣

| 操作項目 | 未登入訪客 | 已驗證非會員 | 已綁定社員 | 授權會務幹部 | GAS 系統權威 | 活動 `effective_status` 前置要求 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **公開活動配置、統計與遮罩名冊查詢**（無 `id_token`） | ✅ 允許 | ✅ 允許 | ✅ 允許 | ✅ 允許 | ✅ 執行讀取與遮罩 | `Open` 或最後一列 `Closed`（無核准活動列時回錯誤） |
| **本人綁定狀態與當期本人報名摘要查詢**（須有效 `id_token`） | ❌ 拒絕（回錯誤） | ✅ 允許（僅本人） | ✅ 允許（僅本人） | —（直接查表） | ✅ 驗章後讀取本人 | `Open` 或最後一列 `Closed`（無核准活動列時回錯誤） |
| **首次會員綁定**（`id_token` + 姓名 + 手機 + `bind_code`） | ❌ 拒絕 | ✅ 允許（綁定未佔用會員列） | ❌ 拒絕（禁止重複／跨列綁定） | — | ✅ 鎖內核驗寫入並清碼 | 不限（獨立於當期活動 `Open/Closed`，允許活動開放前預先綁定） |
| **名冊維護與解綁重設**（清空 `line_sub`/`bound_at`、配新 `bind_code`） | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ✅ 於試算表編輯 | ✅ 讀取最新名冊 | 不限 |
| **線上送出報名**（單筆本人報名） | ❌ 拒絕 | ✅ 允許（須填齊 5 項投保資料，適用 `guest_price`） | ✅ 允許（名冊須齊備 5 項投保資料，適用 `member_price`） | — | ✅ 鎖內防重、判正候補並給 `seq_no` | **嚴格僅限 `Open`**（`Closed` 或無活動一律拒絕） |
| **回報／更正本人匯款末五碼**（5 碼純數字字串） | ❌ 拒絕 | ✅ 僅限本人目標列為 `未繳`／`對帳中` | ✅ 僅限本人目標列為 `未繳`／`對帳中` | — | ✅ 鎖內純文字寫入並設 `對帳中` | **嚴格僅限 `Open`**（`Closed` 一律拒絕） |
| **山友前端自助取消報名** | ❌ 本版排除 | ❌ 本版排除（`OUT-03`） | ❌ 本版排除（`OUT-03`） | — | ❌ 不提供此入口 | 本版不支援（統一由幹部下達 `標記取消`） |
| **編輯活動設定輸入欄**（`configured_max_people`、`configured_status` 等） | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ✅ 於試算表編輯 | ✅ 鎖內核驗同步至權威欄 | `Draft`、`Open`、`Closed` 皆可依轉移規則變更 |
| **下達報名管理與對帳指令**（`admin_action` 四種指令） | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ✅ 於試算表選取指令 | ✅ 鎖內核驗更新權威欄與推播 | `Open` 與 `Closed` 皆允許（報名截止後幹部仍須對帳銷帳與遞補） |
| **直接手改系統權威欄**（`pay_status`、`effective_*`、`notify_*`、`seq_no`） | ❌ 禁止 | ❌ 禁止 | ❌ 禁止 | ❌ 工作表保護禁止手改 | ✅ **唯一合法寫入主體** | 僅限鎖內狀態轉移寫入 |
| **查閱完整未遮罩真實全名、投保個資與他人末五碼** | ❌ 嚴格禁止 | ❌ 嚴格禁止 | ❌ 嚴格禁止（含本人投保欄位亦不經 API 回傳） | ✅ 僅限私密試算表內檢視 | ✅ 僅內部處理、嚴禁輸出至 API | 不經任何公開／前端 API 暴露 |

---

## 三、全系統狀態不變量（Global Invariants：`INV-01` ～ `INV-07`）

在任何單筆請求、併發請求或安裝型觸發器於全域排隊鎖內執行前後，系統資料必須恆滿足以下 7 條不變量：

- **`INV-01` 單一開放活動不變量**：任一時刻，活動設定表中系統權威開放狀態 `effective_status == Open` 之活動列數恆 `<= 1`（嚴格落實 `OUT-02`）。
- **`INV-02` 正取容量上限不變量**：對任一已核准活動，其 `effective_max_people` 恆為 `>= 1` 之正整數，且同場次 `count(pay_status IN {未繳, 對帳中, 已繳}) <= effective_max_people` 恆成立（零短暫超額視窗）。
- **`INV-03` 新報名防插隊不變量**：對任一 `effective_status == Open` 之活動，新報名請求進入全域鎖判定當下，只要 `有效正取人數 >= effective_max_people` **或** `count(pay_status == 候補) > 0`，新報名列之初始 `pay_status` 必為 `候補`（即便正取剛取消釋出空位，只要場上仍有 `候補` 等待幹部遞補，新線上報名絕不得插隊成為 `未繳`）。
- **`INV-04` 候補嚴格 FIFO 遞補不變量**：對任一活動，任一報名列由 `pay_status == 候補` 轉移為正取（`未繳` 或 `已繳`）時，鎖內必須**同時滿足** `有效正取人數 + 1 <= effective_max_people` **且**同場次不存在任何 `seq_no` 更小且 `pay_status == 候補` 之紀錄（無論多個觸發器以何種順序競爭取得全域鎖，後序候補絕不可能搶先佔用前序候補之空位）。
- **`INV-05` 單一有效報名與取消單向終態不變量**：對任一 `(activity_id, line_sub)`，`count(pay_status IN {未繳, 對帳中, 已繳, 候補}) <= 1` 恆成立；任何已轉入 `pay_status == 取消` 之紀錄列均為該列單向終態，**永不透過任何指令或 API 原列復活為正取或候補**（重新參加者須送出新報名產生更大 `seq_no` 之新列排入隊尾），且歷史 `seq_no` 永不重用或重排。
- **`INV-06` 會員唯一綁定與綁定碼一次性作廢不變量**：私密會員名冊中，任一非空 `line_sub` 全表出現列數恆 `<= 1`；且任何 `line_sub` 非空（已綁定）之會員列，其 `bind_code` 必為空字串 `""`。
- **`INV-07` 收款通知至多一次（At-Most-Once）不變量**：對任一報名列，唯有在 `pay_status` 為 `已繳`（含同次鎖內合法轉為 `已繳`）且 `notify_state` 處於 `{EMPTY, FAILED_RETRYABLE}` 時，方允許於鎖內先寫入 `notify_state = SENDING` 與新 UUID `notify_retry_key` 並完成落盤（`flush`）後發送外部 LINE Push；一旦 `notify_state` 處於 `{SENDING, SENT, UNKNOWN_LOCKED}`，後續任何併發觸發或重試指令一律於鎖內拒絕發送（`0` 次外部 Push 呼叫、絕不覆寫或新發第二組 `notify_retry_key`）。

---

## 四、各實體狀態定義與合法／非法轉移規格（State Machines & Transitions）

### 4.1 活動配置與開放狀態機（Activity State Machine）

#### 1. 狀態定義（以系統權威欄 `effective_status` 與 `effective_max_people` 為準）
- **`Draft`（草稿／待核准初始態，對應尚未完成首次合法核准之新增活動列）**：幹部剛新增列或尚未通過觸發器鎖內完整性核驗（此時 `effective_status` 為空白／`Draft`、`effective_max_people` 尚未生效）；對外查詢完全忽略 `Draft` 列，不可受理報名或末五碼回報。
- **`Open`（開放報名態）**：全表唯一允許受理線上報名（`REQ-03`）與本人匯款末五碼回報（`REQ-05`）之生效活動狀態，且具備合法正整數 `effective_max_people` 與完整 10 項活動配置。
- **`Closed`（已截止態）**：停止受理一切線上新報名與末五碼回報；若全表無 `Open` 活動，最後一列 `Closed` 活動仍供前端與查詢 API 唯讀展示截止資訊與公開遮罩名冊，且授權幹部仍可於試算表執行 `admin_action` 對帳、取消與候補遞補作業。

```mermaid
stateDiagram-v2
    [*] --> Draft : 幹部新增活動設定列（觸發器核准前）
    Draft --> Open : 鎖內核驗10項欄位齊備合法、configured_max_people>=1 且全表無其他 Open 活動
    Draft --> Closed : 鎖內核驗10項欄位齊備合法、configured_max_people>=1 且 configured_status=Closed
    Open --> Open : 鎖內更新活動描述／費用或調升/維持 configured_max_people >= 當下有效正取人數
    Open --> Closed : 幹部設 configured_status=Closed（鎖內核准截止）
    Closed --> Open : 幹部設 configured_status=Open（鎖內核驗全表無其他 Open 且 configured_max_people >= 當下有效正取人數）
    Closed --> Closed : 鎖內更新活動描述／費用或合法調整 configured_max_people >= max(1, 當下有效正取人數)
```

#### 2. 活動狀態與容量允許／禁止轉移明細表

| 轉移編號 | 原權威狀態 | 觸發事件與執行角色 | 鎖內必要前置條件（Preconditions） | 目標權威狀態與副作用 | 違反前置條件時之拒絕行為（Fail-Closed） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **ACT-T1** | `Draft` | 幹部填妥新增活動列並設 `configured_status = Open` → GAS 編輯觸發器（全域鎖） | 1. 10 項活動欄位齊備、`activity_id` 全表唯一、費用為 `>= 0` 整數；<br>2. `configured_max_people` 為 `>= 1` 正整數；<br>3. 全表目前**無其他活動列處於 `effective_status == Open`**（`INV-01`） | `effective_status` 設為 `Open`，`effective_max_people = configured_max_people`，寫入核准結果 | **拒絕生效**：`effective_status` 維持 `Draft`，設定結果欄寫入明確拒絕原因（如欄位缺漏、名額非正整數，或已有另一場 `Open` 活動未關閉） |
| **ACT-T2** | `Draft` | 幹部填妥新增活動列並設 `configured_status = Closed` → GAS 編輯觸發器（全域鎖） | 10 項活動欄位齊備、`activity_id` 全表唯一、費用為 `>= 0` 整數、`configured_max_people` 為 `>= 1` 正整數 | `effective_status` 設為 `Closed`，`effective_max_people = configured_max_people` | **拒絕生效**：維持 `Draft` 並記錄拒絕原因 |
| **ACT-T3** | `Open` 或 `Closed` | 幹部修改 `configured_max_people` 或活動描述／費用欄位 → GAS 編輯觸發器（全域鎖） | 1. `configured_max_people` 為正整數且 **`>= max(1, 當下同場次有效正取人數)`**（`INV-02`）；<br>2. 必填描述非空、費用為 `>= 0` 整數 | 維持原 `Open`/`Closed`；`effective_max_people` 更新為新值，新費用僅適用後續新報名（不改寫既有報名快照） | **拒絕下調／非法修改**：若 `configured_max_people < 當下有效正取人數` 或非正整數（如已有 2 名正取卻改為 `1` 或 `0`），**`effective_max_people` 嚴格保持原核准值不變**，並於設定結果欄記錄拒絕原因（提示須先取消多餘正取再下調，`AC-06b`） |
| **ACT-T4** | `Open` | 幹部將 `configured_status` 改為 `Closed` → GAS 編輯觸發器（全域鎖） | 該列配置合法（且若同時修改 `configured_max_people` 亦滿足 `>= max(1, 當下有效正取人數)`） | `effective_status` 更新為 `Closed`；即刻阻斷該場次一切線上新報名與末五碼回報（`AC-06b(3)`） | 若同時夾帶非法容量下調，拒絕容量下調（維持原 `effective_max_people`）並記錄告警 |
| **ACT-T5** | `Closed` | 幹部將 `configured_status` 改為 `Open` → GAS 編輯觸發器（全域鎖） | 全表目前**無任何其他活動列處於 `effective_status == Open`**（`INV-01`），且 `configured_max_people >= max(1, 當下有效正取人數)` | `effective_status` 更新為 `Open`，恢復受理線上報名與末五碼回報 | **拒絕雙開**：若已有另一場 `Open` 活動，拒絕轉為 `Open`（維持 `Closed`）並記錄 `拒絕：同一時間僅允許單一 Open 活動` |
| **ACT-X1（禁止）** | 任意狀態 | 觸發器尚未執行、執行逾時或中途崩潰 | — | **零變更（Fail-Closed）** | 在觸發器於全域鎖內核准寫入前，`effective_max_people` 與 `effective_status` 恆保持前次已核准值，絕不因幹部改格而提前生效 |

---

### 4.2 會員名冊綁定狀態機（Member Binding State Machine）

#### 1. 狀態定義（以私密會員名冊單一會員列之 `(line_sub, bind_code)` 組合判定）
- **`UNBOUND_ISSUED`（待綁定／已配碼態）**：`line_sub == ""` 且 `bind_code != ""`（具備合法高熵私密綁定碼）。此列尚未關聯任何 LINE 帳號，可接受持有正確「姓名＋正規化手機＋`bind_code`」且自身未綁定其他列之使用者完成首次綁定。
- **`BOUND`（已綁定生效態）**：`line_sub != ""` 且 `bind_code == ""`（`bound_at != ""`）。此會員列已唯一綁定至該 `line_sub`，原 `bind_code` 已清空作廢；該 `line_sub` 享有 `會員` 識別，任何線上綁定請求均不得覆寫此列。
- **`UNBOUND_LOCKED`（未綁定鎖定態／解綁待配新碼過渡態）**：`line_sub == ""` 且 `bind_code == ""`（例如幹部剛清空原 `line_sub` 與 `bound_at` 解除舊帳號綁定，但尚未填入新 `bind_code`，或建檔尚未配碼）。此狀態下舊 `line_sub` 已立即喪失 `會員` 資格，同時因無非空 `bind_code`，拒絕一切線上綁定請求，直到幹部配發新 `bind_code` 進入 `UNBOUND_ISSUED`。

```mermaid
stateDiagram-v2
    [*] --> UNBOUND_ISSUED : 幹部建置名冊列並配發非空私密 bind_code（line_sub 空白）
    [*] --> UNBOUND_LOCKED : 幹部建置名冊列但未填 bind_code（line_sub 空白）
    UNBOUND_LOCKED --> UNBOUND_ISSUED : 幹部填入新配發之非空 bind_code
    UNBOUND_ISSUED --> BOUND : 山友持有效 id_token + 姓名 + 正規化手機 + 正確 bind_code（鎖內寫入 line_sub/bound_at 並清空 bind_code）
    BOUND --> UNBOUND_LOCKED : 幹部核實換機／冒綁後於試算表清空 line_sub 與 bound_at（原帳號即刻降為非會員）
    BOUND --> UNBOUND_ISSUED : 幹部清空 line_sub 與 bound_at 並同步填入新 bind_code
```

#### 2. 會員綁定允許／禁止轉移明細表

| 轉移編號 | 原狀態 | 觸發操作與角色 | 鎖內必要前置條件 | 目標狀態與副作用 | 非法／拒絕情境（`status = "error"`，名冊零變更） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **MEM-T1** | `UNBOUND_ISSUED` | 已驗證非會員送出首次綁定請求 → GAS（全域鎖） | 1. `id_token` 經官方驗章有效取得 `caller_sub`；<br>2. `caller_sub` 目前**未出現於名冊任何一列**（`INV-06`）；<br>3. 目標會員列 `line_sub == ""` 且 `bind_code != ""`；<br>4. 請求之去空白姓名、正規化手機（10 碼純數字）與非空 `bind_code` 三者與該列 **100% 相符** | `BOUND`：寫入 `line_sub = caller_sub`、`bound_at = 當前時間戳`，並**原子清空 `bind_code = ""`**（`AC-02b(3)`） | — |
| **MEM-T2** | `BOUND` | 授權幹部於私密試算表執行解綁／換碼復原 | 幹部核實會員本人身分後，清空該列 `line_sub` 與 `bound_at`，並填入新私密 `bind_code`（或先清空進入 `UNBOUND_LOCKED` 再填新碼） | `UNBOUND_ISSUED`（或 `UNBOUND_LOCKED`）：原 `line_sub` 即刻失去 `會員` 身分降為 `非會員`；舊作廢碼永不可重用，真正會員可持新碼走 `MEM-T1` 重綁（`AC-02d`） | — |
| **MEM-X1（禁止）** | 任意狀態 | 無 `id_token`、空 `id_token` 或無效／偽造 `id_token` 送出綁定 | 驗章失敗或缺漏 | **拒絕（維持原狀態）** | 即使請求附帶偽造 `userId` 或正確 `bind_code` 一律拒絕（`AC-02a`） |
| **MEM-X2（禁止）** | `UNBOUND_ISSUED` 或 `UNBOUND_LOCKED` | 第三人僅知姓名與手機，缺漏 `bind_code`、送空字串 `""` 或送錯誤／已作廢舊 `bind_code` | `bind_code` 為空或不相符 | **拒絕（維持原狀態）** | 防堵冒綁與空字串配對漏洞（`AC-02b(1)`、`AC-02b(4)`、`AC-02d(2)`） |
| **MEM-X3（禁止）** | `BOUND` | 任何其他帳號（或原帳號）再次嘗試綁定已處於 `BOUND` 之會員列（即便幹部誤留非空 `bind_code`） | 目標列 `line_sub != ""` | **拒絕（維持 `BOUND`）** | 已綁定列絕不可經線上 API 覆寫轉綁（`AC-02b(4)`） |
| **MEM-X4（禁止）** | `UNBOUND_ISSUED`（另一列 M2） | 已綁定 M1 之社員帳號持 M2 之正確姓名、手機與 `bind_code` 嘗試綁定第 2 筆會員列 M2 | `caller_sub` 已存在於名冊另一列 M1 | **拒絕（M1 維持 `BOUND`、M2 維持 `UNBOUND_ISSUED`）** | 嚴格禁止單一 LINE 帳號重複綁定多個會員身分（`AC-02b(5)`、`INV-06`） |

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
| **REG-T1** | （新列建立） | 已驗證社員／非會員於前端送出報名 → GAS（全域鎖） | 1. 當期活動 `effective_status == Open`；<br>2. `id_token` 驗章通過得 `line_sub`；<br>3. 同場次該 `line_sub` **無任何 `pay_status != 取消` 之紀錄**（`INV-05`）；<br>4. 餐飲為合法 `葷`／`素`，且 5 項投保個資完整合法（社員自名冊取且齊備，非會員由請求提供且齊備）；<br>5. **`當下有效正取人數 < effective_max_people` 且 `當下候補人數 == 0`**（`INV-02`、`INV-03`） | **`未繳`** | 指派全新最大 `seq_no`；寫入身分與應繳金額快照（`member_price` 或 `guest_price`）、投保個資、純文字手機、`last5 = ""`、`notify_state = EMPTY` |
| **REG-T2** | （新列建立） | 已驗證社員／非會員於前端送出報名 → GAS（全域鎖） | 滿足 `REG-T1` 條件 1～4，但當下 **`有效正取人數 >= effective_max_people` 或 `當下候補人數 > 0`**（含正取剛取消釋出空位、但場上仍有既有 `候補` 待遞補時，`AC-06d(2)`） | **`候補`** | 指派全新最大 `seq_no`（排入候補隊尾，絕不插隊）；寫入身分與應繳金額快照、投保個資、`last5 = ""`、`notify_state = EMPTY` |
| **REG-T3** | `未繳` | 報名者本人送出匯款末五碼 → GAS（全域鎖） | 1. 當期活動 `effective_status == Open`；<br>2. `id_token` 驗章通過且本人當期目標紀錄即為此列（嚴格 `caller_sub == row.line_sub`）；<br>3. `last5` 符合 `^[0-9]{5}$`（5 碼純 ASCII 數字，支援前導零） | **`對帳中`** | 末五碼儲存格強制以**純文字格式**寫入完整 5 碼字串（如 `"01234"`），更新回報時間（`AC-05a`） |
| **REG-T4** | `對帳中` | 報名者本人再次送出更正匯款末五碼 → GAS（全域鎖） | 同 `REG-T3` 條件 1～3 | **`對帳中`** | 末五碼儲存格以純文字覆寫更新為新 5 碼字串（如 `"00508"`），維持 `對帳中`（`AC-05a`） |
| **REG-T5** | `候補` | 幹部選取 `admin_action = 遞補正取` → GAS 編輯觸發器（全域鎖） | 1. **`當下有效正取人數 + 1 <= effective_max_people`**（容量條件，`INV-02`）；<br>2. **此列為同場次所有 `pay_status == 候補` 紀錄中 `seq_no` 最小者**（FIFO 第 1 順位條件，`INV-04`） | **`未繳`** | 清空 `admin_action`，`admin_action_result` 寫入遞補核准紀錄與時間戳；不發送收款通知（`AC-06d(3)`、`AC-07c(1)`） |
| **REG-T6** | `未繳` 或 `對帳中` | 幹部選取 `admin_action = 確認收款已繳` → GAS 編輯觸發器（全域鎖） | 原狀態屬於有效正取 `{未繳, 對帳中}`（不增加有效正取總人數） | **`已繳`** | 清空 `admin_action`，更新 `admin_action_result`，並於同一交易銜接執行 4.4 節 `notify_state` 收款推播狀態機（`AC-07a`） |
| **REG-T7** | `候補` | 幹部直接對候補列選取 `admin_action = 確認收款已繳` → GAS 編輯觸發器（全域鎖） | 必須**同時滿足 `REG-T5` 之兩項條件**：<br>1. `當下有效正取人數 + 1 <= effective_max_people`；<br>2. 此列為同場次所有 `pay_status == 候補` 紀錄中 `seq_no` 最小之第 1 順位 | **`已繳`** | 清空 `admin_action`，原子遞補並銷帳為 `已繳`，銜接執行 4.4 節 `notify_state` 收款推播狀態機 |
| **REG-T8** | `未繳`、`對帳中`、`已繳` 或 `候補` | 幹部選取 `admin_action = 標記取消` → GAS 編輯觸發器（全域鎖） | 原狀態非 `取消` | **`取消`** | 清空 `admin_action`，寫入取消結果紀錄；若原為有效正取則釋出 1 名正取額度，若原為前序 `候補` 則釋出第 1 順位予下一 `seq_no` 候補；不發送收款通知（`AC-06d`、`AC-07c(1)`） |

#### 3. `pay_status` 全部禁止轉移與邊界／併發攔截（Forbidden Transitions）明細表

| 攔截編號 | 原狀態／情境 | 嘗試之非法操作 | 鎖內攔截規則與保證結果（原狀態與試算表權威欄零污染） | 對應驗收條件 |
| :--- | :--- | :--- | :--- | :--- |
| **REG-X1** | 任意／未報名 | 活動 `effective_status != Open`（如 `Closed` 或無活動）時送出線上報名或末五碼回報 | 後端直接拒絕回傳 `status = "error"`，不新增報名列、不修改末五碼 | `AC-01b`、`AC-03a(1)`、`AC-05b(3)`、`AC-06b(3)` |
| **REG-X2** | 本人已有 `未繳`／`對帳中`／`已繳`／`候補` 紀錄 | 同一 `line_sub` 於同場次重複點擊、網路逾時重送或再次送出報名請求 | 全域鎖內檢出已有非 `取消` 紀錄，拒絕新增並回傳 `status = "error"`；原紀錄之 `seq_no`、`pay_status`、餐飲與末五碼完全不變 | `AC-03c(1)`、`INV-05` |
| **REG-X3** | 僅剩最後 `K` 個正取名額（如 `K=1`）、候補 `0` 人 | `M` 個（`M > K`，如 3 個）不同有效帳號同時併發送出報名請求 | 全域排隊鎖強制將 `M` 筆請求依取得鎖先後序列化：前 `K` 筆走 `REG-T1` 成為 `未繳`（使有效正取精準等於 `effective_max_people`），第 `K+1` 至第 `M` 筆於鎖內見正取已滿走 `REG-T2` 成為 `候補`；`M` 筆全數寫入無掉單、無覆蓋、零超收 | `AC-03d`、`INV-02` |
| **REG-X4** | `候補`、`已繳`、`取消` 或無報名／他人紀錄 | 送出末五碼回報（或夾帶參數企圖修改他人報名列，或格式非 `^[0-9]{5}$`） | 鎖內拒絕回傳 `status = "error"`：`候補` 未獲正取禁填、`已繳` 已銷帳禁改、`取消` 已失效禁填、他人資料依 `caller_sub` 強制隔離；試算表零變更 | `AC-05b(4)`～`(12)` |
| **REG-X5** | `候補`（當下 `有效正取人數 >= effective_max_people`） | 幹部對候補列下達 `遞補正取` 或 `確認收款已繳`（含觸發器執行前／觸發器失敗／觸發器鎖內執行） | (1) 觸發器執行前或失敗時：幹部僅改 `admin_action`，`pay_status` 始終為 `候補`（零超額視窗）；<br>(2) 觸發器取得鎖後：檢出 `有效正取人數 + 1 > effective_max_people`，拒絕變更（維持 `候補`）、不發推播、清空 `admin_action` 並於 `admin_action_result` 寫入 `拒絕：正取名額已滿` | `AC-06c`、`INV-02` |
| **REG-X6** | `候補`（非第 1 順位，即存在 `seq_no` 更小之 `候補` 列 D 尚未處理） | 場上有空位時，幹部單獨對後序候補 H 下達 `遞補正取`／`確認收款已繳`，或同時對 D 與 H 下達指令而 **H 之觸發器搶先取得全域鎖** | H 之觸發器於鎖內檢出前序 D 仍為 `pay_status == 候補`，違反 `INV-04`，**立即拒絕越序遞補**（H 維持 `候補` 不佔用空位、清空指令並記錄 `拒絕：須依候補序號依序遞補，前序候補放棄請先標記取消`）；隨後（或同輪）D 之觸發器取得鎖時空位仍在且 D 為最小 `seq_no`，故任何競爭順序下均保證僅第 1 順位 D 遞補成功 | `AC-06d(3)`、`INV-04` |
| **REG-X7** | `取消`（單向終態） | 幹部對已 `取消` 之紀錄下達 `遞補正取`、`確認收款已繳` 或 `重試收款通知`，或嘗試原列恢復 | 鎖內一律拒絕變更（`pay_status` 永久維持 `取消`、不發推播、清空指令並記錄 `拒絕：已取消紀錄為終態不得原列恢復，請重新報名`），徹底杜絕舊序號 `取消` 列復活插隊跳過既有 `候補` | `AC-06d(1)`、`INV-05` |
| **REG-X8** | `未繳`、`對帳中` 或 `已繳` | 幹部誤對非 `候補` 之正取列下達 `遞補正取`，或山友嘗試自前端呼叫取消 | 對正取列下達 `遞補正取` 於鎖內拒絕／略過（維持原正取狀態不變並記錄提示）；前端無自助取消入口（`OUT-03`） | `OUT-03`、`REQ-06` |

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

#### 2. `notify_state` 允許／禁止轉移與併發保護明細表

| 轉移／攔截編號 | 原 `(pay_status, notify_state)` | 觸發指令與情境 | 鎖內先佔位與外部呼叫行為 | 目標 `(pay_status, notify_state)` 與紀錄結果 | 對應驗收條件 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **NTF-T1（首次先佔位）** | `({未繳, 對帳中} 或通過容量+第1順位之 候補, EMPTY)` | `admin_action = 確認收款已繳` | 全域鎖內原子更新 `pay_status = 已繳`、`notify_state = SENDING`、產生唯一 UUID `notify_retry_key`、清空 `admin_action` 並**強制 `flush()` 落盤**後，帶 `X-Line-Retry-Key` 呼叫 LINE Push API | 先進入 `(已繳, SENDING)`，再依 HTTP 回應收斂至 `NTF-T2`、`NTF-T3` 或 `NTF-T4` | `AC-07a`、`AC-07b(1)` |
| **NTF-T2（明確成功）** | `(已繳, SENDING)` | LINE Push 回傳 HTTP `200` 或同鍵 HTTP `409` | 鎖定更新最終狀態 | **`(已繳, SENT)`**：寫入非空 `notified_at`，通知紀錄分頁新增 `SUCCESS` | `AC-07a` |
| **NTF-T3（明確 4xx 未投遞）** | `(已繳, SENDING)` | LINE Push 回傳 HTTP `400` / `401` / `403` / `404` | LINE 官方保證 `0` 則投遞 | **`(已繳, FAILED_RETRYABLE)`**：`pay_status` 維持 `已繳`、`notified_at` 維持空，通知紀錄分頁新增 `FAILED` 與狀態碼 | `AC-07c(2)` |
| **NTF-T4（結果未明鎖定）** | `(已繳, SENDING)` | LINE Push 發生逾時、網路中斷或 HTTP `5xx` | 無法排除伺服器已投遞，禁止自動或人工重送 | **`(已繳, UNKNOWN_LOCKED)`**：`notified_at` 維持空，通知紀錄分頁新增 `UNKNOWN_LOCKED` 告警，`admin_action_result` 標示結果未明已鎖定禁重送 | `AC-07b(2)` |
| **NTF-T5（合法 4xx 後重試）** | `(已繳, FAILED_RETRYABLE)` | 山友加好友後，幹部下達 `重試收款通知` 或 `確認收款已繳` | 全域鎖內確認 `pay_status == 已繳` 且 `notify_state == FAILED_RETRYABLE`，指派新 UUID `notify_retry_key`、寫入 `notify_state = SENDING` 並 `flush()` 後呼叫 LINE Push API | 先進入 `(已繳, SENDING)`，再收斂至 `SENT`（或再次 `FAILED_RETRYABLE` / `UNKNOWN_LOCKED`） | `AC-07c(2)` |
| **NTF-X1（併發雙觸發／已送達／未明終態攔截）** | `(已繳, {SENDING, SENT, UNKNOWN_LOCKED})` | 併發第 2 個觸發執行緒、幹部重複點選 `確認收款已繳`，或於逾時／崩潰殘留 `SENDING`／`UNKNOWN_LOCKED` 後點選 `重試收款通知` | 全域鎖內見 `notify_state` 為 `SENDING`、`SENT` 或 `UNKNOWN_LOCKED`，**立即拒絕發送（`0` 次外部 Push API 呼叫、絕不改寫 `notify_retry_key`）** | 維持原 `(已繳, SENDING / SENT / UNKNOWN_LOCKED)`（殘留 `SENDING` 亦可於 `admin_action_result` 明確標記等同 `UNKNOWN_LOCKED` 已永久鎖定） | `AC-07a`、`AC-07b(1)`、`AC-07b(2)`、`INV-07` |
| **NTF-X2（非已繳狀態禁重試通知）** | `(pay_status != 已繳, 任意 notify_state)`（含 `未繳`、`對帳中`、`候補`、或已轉為 `取消` 之列） | 幹部誤對尚未銷帳或已 `取消` 之列下達 `重試收款通知` | 全域鎖內檢出 `pay_status != 已繳`，**立即拒絕（`0` 次外部 Push API 呼叫）**，清空 `admin_action` | 原 `(pay_status, notify_state)` 完全不變，`admin_action_result` 記錄 `拒絕：僅限「已繳」且通知狀態為可重試失敗之紀錄可重試通知` | `AC-07c(1)`、`INV-05`、`INV-07` |

---

## 五、與 Gate 1 需求規格之完整追溯對照表（Traceability to Gate 1）

| Gate 1 需求／排除項 | 本文件對應章節、狀態機與不變量 | 一致性檢核結論 |
| :--- | :--- | :--- |
| **`REQ-01`** 開頁、活動 10 項配置與 4 項名額／餐飲統計 | 第 1 節（當期活動、`effective_max_people`、有效正取人數與葷素統計）、第 4.1 節活動狀態機 | 100% 對齊（`取消` 與 `候補` 嚴格排除於有效正取與正取葷素統計外） |
| **`REQ-02`** `id_token` 驗章、`bind_code` 防冒綁與幹部解綁復原 | 第 1 節（`line_sub`、正規化手機、`bind_code`）、第 2 節角色矩陣、第 4.2 節 `MEM-T1`～`MEM-X4`、`INV-06` | 100% 對齊（含無效憑證不靜默降級、空碼禁配對、一次性清碼與解綁即時降為非會員） |
| **`REQ-03`** 報名檢核、正候補邊界、防插隊、重送防呆與併發鎖 | 第 1 節（`seq_no`、快照、目標紀錄）、第 4.3 節 `REG-T1`、`REG-T2`、`REG-X1`～`REG-X3`、`INV-02`、`INV-03`、`INV-05` | 100% 對齊（含 `取消` 終態重報給新 `seq_no` 排隊尾、新紀錄不被歷史 `取消` 列遮蔽） |
| **`REQ-04`** 公開遮罩名冊（1/2/3+ 字規則）、本人查詢與個資隔離 | 第 1 節（投保必要個資、遮罩姓名、本人目標紀錄）、第 2.2 節可見性矩陣 | 100% 對齊（投保個資單向入表永不經 API 回傳，他人末五碼嚴格隔離） |
| **`REQ-05`** 前導零 5 碼末五碼純文字儲存與狀態／越權攔截 | 第 1 節（`last5`）、第 4.3 節 `REG-T3`、`REG-T4`、`REG-X1`、`REG-X4` | 100% 對齊（僅限活動 `Open` 且本人目標列為 `未繳`／`對帳中`） |
| **`REQ-06`** 私密試算表權限、兩階段容量下調保護與 FIFO 候補遞補 | 第 1 節（幹部設定欄 vs. 系統權威欄）、第 2 節、第 4.1 節 `ACT-T3`/`ACT-X1`、第 4.3 節 `REG-T5`/`REG-T7`/`REG-T8`/`REG-X5`～`REG-X8`、`INV-02`、`INV-04` | 100% 對齊（零短暫超額視窗、觸發器失敗 Fail-Closed、鎖內容量＋最小 `seq_no` 雙重核驗） |
| **`REQ-07`** 幹部收款確認與嚴格至多一次（`<= 1`）LINE 推播 | 第 4.3 節 `REG-T6`/`REG-T7`、第 4.4 節 `NTF-T1`～`NTF-X2`、`INV-07` | 100% 對齊（先佔位落盤、4xx 可重試、逾時/5xx/殘留 `SENDING` 永久鎖定禁重送） |
| **`OUT-01` ～ `OUT-05`** 排除範圍 | `INV-01`（禁多場 `Open`）、`REG-X8`（禁前端自助取消與自動遞補）、`INV-05`（一人一 LINE 單筆有效報名）、無金流與獨立管理後台角色 | 100% 對齊（無任何偷加或遺漏範圍） |
