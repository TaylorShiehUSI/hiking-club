# 登山社活動網頁與 LINE 報名對帳系統（Hiking Club）

> **目前專案狀態：Gate 7（正式合併版本 `@12` 之雲端與手機 LINE 端對端驗收完成，最終驗收 PR 送審中）**
> 本儲存庫採用 **Antigravity（執行開發）× Codex CLI（獨立唯讀審查）× PM（PR 簽核合併）** 之 Stage-Gate 關卡制推進。Gate 0 至 Gate 6（含硬保護修復 PR #9 `a0ae6f7`，及 PM 依 `AGENTS.md` §1.3 於 `main` `b40e6ef`、`119f37a` 簽核之 `docs/01-requirements.md` §四 第 1～4 點等效驗收裁決）均已合併入 `main`；本分支（`gate-07-verification`）已完成線上正式合併版本（`@12`）之雲端與手機真機端對端實測並檢附完整脫敏證據，待本 PR 通過 Codex CLI 唯讀審查並由 PM 合併入 `main` 後即完成 Gate 0–7 全流程交付。

---

## 一、各關卡進度與驗收狀態

| 關卡 | 交付標的 | 目前狀態 | 備註 |
| :--- | :--- | :---: | :--- |
| **Gate 0** | `AGENTS.md`、`scripts/review-gate.ps1`、裁決 JSON Schema、演練紀錄 | ✅ 已合併 | PR #1 已合併入 `main`（`6c0efbb`） |
| **Gate 1** | `docs/01-requirements.md`（需求、範圍、完成條件與 §四 PM 等效驗收裁決） | ✅ 已合併 | PR #2、PR #3（`a3d9e6a`）及 PM 簽核附註（`b40e6ef`、`119f37a`）已入 `main` |
| **Gate 2** | `docs/02-definitions.md`（名詞、角色、狀態與允許轉移） | ✅ 已合併 | PR #4 已合併入 `main`（`db0ff3e`） |
| **Gate 3** | `docs/03-architecture.md`（最小架構與本版範圍） | ✅ 已合併 | PR #5 已合併入 `main`（`6f526ca`） |
| **Gate 4** | `docs/04-modules.md`（前端、GAS 與試算表各分頁職責） | ✅ 已合併 | PR #6 已合併入 `main`（`f7b69d5`） |
| **Gate 5** | `docs/05-interfaces.md`（試算表欄位型別、API 合約與錯誤行為） | ✅ 已合併 | PR #7 已合併入 `main`（`16b515d`） |
| **Gate 6** | `index.html`、`assets/*`、`gas/Code.gs`、`tests/*`、`docs/06-implementation-and-dev-test.md` | ✅ 已合併 | PR #8（`76ed350`）及硬保護修復 PR #9（`a0ae6f7`）已合併入 `main` |
| **Gate 7** | `docs/07-verification.md`、`docs/evidence/*`（正式部署版本 `@12` 端對端雲端與手機脫敏驗收紀錄） | 🔄 最終審查中 | 已依 `main`（`119f37a`）對正式部署 `@12` 完成雲端、雙 Google 帳號與手機真機驗收 |

---

## 二、已驗收正式部署版本與端對端實測範圍摘要（如實揭露無誇大）

### 2.1 受驗收之正式合併版本識別
- **基準 Git SHA（`origin/main`）**：`119f37a2a0b44fef7803e2db32c7e01e7cb6770a`（Gate 6 PR #9 合併提交 `a0ae6f71e8b037b9cc5a4e5fea4fe4636a53564b`、程式碼定版提交 `414e146314bae4715d92a1e20807df8c1f1efd7e`）
- **靜態前端正式部署（GitHub Pages `main` 分支）**：`https://taylorshiehusi.github.io/hiking-club/`（`FRONTEND_BUILD_SHA = "fe-sha256-7ee3d744375723b4"`，線上 4 檔 LF SHA-256 與 `origin/main` 逐位元一致）
- **LINE LIFF 與官方帳號**：`https://liff.line.me/2013051274-JUk5VG8s`（同屬 `HikingClubTest` Provider，串接 Login Channel `2013051274` 與 Messaging API 官方帳號 `@209feeqm`）
- **GAS Web App 正式部署 `@12`**：Deployment `AKfycbwz4IGvyYZjoDn6gMV6mBsq8StcoF-uqw5MdJLBb2-ean0GhD2zlLSI1LGY4e3B9O6TCQ`（凍結版本 **`@12`**，`backend_version = "gas-008654ea5c70-v12"`，`Code.gs` LF SHA-256 `008654ea5c708ba4d52528064c76ee55dac8a9de7b57f3e5152905ff191baded` 與 `origin/main` 100% 一致）
- **受限私密測試 Google 試算表**：`1riwalb46RhtFiNJgTw5SZCLw9VxIhfd0xT2M2GVLuls`

### 2.2 真實雲端＋手機 LINE 實測通過項目與 `docs/01-requirements.md` §四 等效驗收邊界
1. **正式部署雲端 `@12` 與手機真機已直接實測通過項目**（完整請求／回覆 JSON、緊鄰前後 `.xlsx` 四分頁零寫入快照與 15 張脫敏截圖詳見 [`docs/07-verification.md`](docs/07-verification.md) 及 [`docs/evidence/`](docs/evidence/)）：
   - **手機 LINE 真機開頁與活動／截止狀態**：手機 LINE 內建瀏覽器（LIFF）正常載入活動 10 項配置、4 項統計與頁尾版本 `fe-sha256-7ee3d744375723b4 · gas-008654ea5c70-v12`；全表 `Closed` 自動回退顯示最後一列截止狀態，且 `Closed` 下新報名與末五碼回報雙雙回傳 `ACTIVITY_CLOSED`；空表回傳 `NO_ACTIVE_ACTIVITY`。
   - **LINE OIDC 驗章閘門與一次性私密綁定碼**：4 類需驗章動作 × 2 類憑證異常共 **8 筆線上請求**全數攔截且前後 `.xlsx` 驗證 `0` 寫入；解綁重配新碼後以含連字號手機 `"0900-123-456"` 綁定成功並經 `CODE-CAS-CLEAR` 自動清碼，歷史已消費舊碼 `K9P4X2`、錯碼與跨列重綁全數拒絕；未綁定（`1100` 元）與已綁定（`500` 元）`me_query` 分流計價且回應零敏感個資。
   - **報名寫入、缺身分證會員攔截、正候補邊界、FIFO 順位鎖與雲端併發序列化**：`Closed` 報名、非會員缺 6 必填欄及**已綁定缺身分證會員 `M002` 報名（`INCOMPLETE_MEMBER_PROFILE`）共 8 筆異常報名全數雲端攔截且 `0` 新增**；同時發射 `Promise.all` **3 筆併發 `POST register` 寫入請求**經線上 `LockService` 序列化僅新增 `1` 列 `未繳`、另 `2` 筆回 `DUPLICATE_REGISTRATION`；正取滿額重報自動寫入 `候補`；名額合法調升至 `3` 即時生效、下調低於現有正取（`INV-02`）與滿額遞補及第 2 順位越序遞補均於鎖內拒絕，前序取消後合法遞補為 `未繳`。
   - **公開去識別化遮罩、他人資料隔離、前導零末五碼與全 12 項異常末五碼緊鄰零寫入攔截**：`1～4` 字姓名精準遮罩為 `Ｏ`、`王Ｏ`、`林Ｏ豪`、`歐Ｏ修明` 並排除 `取消` 列，完全隔離他人末五碼（`"09876"`）與投保個資；本人送出 `"01234"` 再更正為雙前導零 `"00508"` 於 `.xlsx` 與 API 均純文字保留前導零；**`AC-05b` 全部 12 種異常末五碼（缺憑證、偽造憑證、`Closed`、未報名、越權指定他人、4 種格式錯誤、`候補`、`已繳`、`取消`）12/12 全數於雲端 `@12` 實測拒絕且逐例具備緊鄰前後 `.xlsx` 零寫入證明**。
   - **雙 Google 帳號三層試算表權限隔離、同列雙重確認單次推播與 4xx 重試恢復**：匿名存取／匯出回 HTTP `401`、未授權第 2 個 Google 帳號遭拒「需要存取權」、授權幹部 `writer` 可讀明細且全部 8 組硬保護規則鎖定 `🔒 僅供檢視` 並阻擋手改 `Registrations!P6`；**對全新正取列（`#7`）觸發兩次 `確認收款已繳`（首次寫入 `SENT`、`cmd_epoch = 1` 與 `Notifications` 唯一 `1` 列 `SUCCESS | 200`；第 2 次於鎖內檢出 `SENT` 直接略過推進 `cmd_epoch = 2` 並記錄 `INV-07` 禁止重複推播且 `Notifications` 零新增列）**；明確 LINE API HTTP `401` 未投遞寫入 `FAILED_RETRYABLE` 後，對同一列執行 `重試收款通知` 成功轉為 `SENT`（HTTP `200`），再次重試遭 `NTF-X1` 鎖定零重送。
2. **依 `origin/main:docs/01-requirements.md` §四（`b40e6ef`、`119f37a`）PM 簽核之單一帳號、無 Cloud Logging 與故障注入等效驗收邊界（如實標註）**：
   - 因實測環境僅配置 PM 單一真實手機 LINE 帳號（無第 2、第 3 組真人 LINE 帳號），依 `docs/01-requirements.md` §四(1)(2)，「3 個不同 `sub` 同時搶最後 1 名額產出 `1 未繳 + 2 候補`（`AC-03d`）」與跨 `sub` 分支由單帳號雲端 `3×` 併發鎖內序列化實測搭配同版 `gas/Code.gs`（SHA `008654ea5c70...`）契約測試共同驗收，`AC-07c(2)` 由雲端明確 HTTP `401` 未投遞後同列重試轉 `SENT` 等效驗收。
   - 依 `docs/01-requirements.md` §四(3)(4)，因正式版 `gas/Code.gs` 遵守零個資入日誌原則不輸出 `console.log`／Cloud Logging 且封閉 GAS 雲端無外部網路封包計數器，`AC-07b(1)` 由上述雲端同列雙重確認（`cmd_epoch: 1 → 2`、`INV-07` 略過、`Notifications` 唯一 1 列）搭配同版契約測試直接斷言外部推播呼叫計數器 `pushHistory.length === 1` 完成驗收；跨儲存區半提交中斷自癒（`AC-02e`）與推播 `5xx`／中途崩潰收斂 `UNKNOWN_LOCKED` 永久禁重送（`AC-07b(2)`）由同版契約故障注入測試套件（`npm test` `10 / 10` 全數通過）驗收。
   - 全程實測均於**隔離測試環境與 100% 合成資料**下完成；社團未來正式對外營運前，須另行建立正式營運試算表與正式 LINE Channel／LIFF（本儲存庫不含任何真實個資或正式營運密鑰）。

---

## 三、既有未驗收原型封存聲明與專案文件索引

- 初始提交 `359d46f00f11dc27759aa9f720b64450b665c158` 之早期未驗收原型已於 Gate 0 封存至 [`archive/unverified-prototype-359d46f/`](archive/unverified-prototype-359d46f/)，不作為任何已驗收功能依據。
- **治理、規格、實作與驗收文件索引**：
  - 協作與關卡治理規範：[`AGENTS.md`](AGENTS.md)、[`scripts/gate-rules.json`](scripts/gate-rules.json)、[`schemas/review-verdict.schema.json`](schemas/review-verdict.schema.json)、[`docs/00-gate0-governance-and-drill.md`](docs/00-gate0-governance-and-drill.md)
  - Gate 1–5 已核准規格：[`docs/01-requirements.md`](docs/01-requirements.md)、[`docs/02-definitions.md`](docs/02-definitions.md)、[`docs/03-architecture.md`](docs/03-architecture.md)、[`docs/04-modules.md`](docs/04-modules.md)、[`docs/05-interfaces.md`](docs/05-interfaces.md)
  - Gate 6 實作與自動化測試紀錄：[`docs/06-implementation-and-dev-test.md`](docs/06-implementation-and-dev-test.md)
  - Gate 7 最終雲端與手機端對端實測驗收報告：[`docs/07-verification.md`](docs/07-verification.md)（隨附脫敏證據包：[`docs/evidence/`](docs/evidence/)）
