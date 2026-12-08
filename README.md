# 登山社活動網頁與 LINE 報名對帳系統（Hiking Club）

> **目前專案狀態：Gate 7（正式合併版本 `@12` 之雲端與手機 LINE 端對端實測驗收完成，最終驗收 PR 送審中）**
> 本儲存庫採用 **Antigravity（執行開發）× Codex CLI（獨立唯讀審查）× PM（PR 簽核合併）** 之 Stage-Gate 關卡制推進。Gate 0 至 Gate 6（含於 Gate 7 雙 Google 帳號實測發現硬保護協作者繼承缺陷並依 `AGENTS.md` 第 2 節退回 Gate 6 修復合併之 PR #9）已全數通過真實本機 Codex CLI 唯讀審查並合併入 `main`（`a0ae6f71e8b037b9cc5a4e5fea4fe4636a53564b`）；本分支（`gate-07-verification`）已完成線上正式合併版本（`@12`）之雲端與手機真機端對端實測驗收並檢附完整脫敏證據，待本 PR 通過 Codex CLI 唯讀審查並由 PM 合併入 `main` 後即完成 Gate 0–7 全流程交付。

---

## 一、各關卡進度與驗收狀態

| 關卡 | 交付標的 | 目前狀態 | 備註 |
| :--- | :--- | :---: | :--- |
| **Gate 0** | `AGENTS.md`、`scripts/review-gate.ps1`、裁決 JSON Schema、演練紀錄 | ✅ 已合併 | PR #1 已合併入 `main`（`6c0efbb`） |
| **Gate 1** | `docs/01-requirements.md`（需求、範圍與可查驗完成條件） | ✅ 已合併 | PR #2、PR #3 已合併入 `main`（`a3d9e6a`） |
| **Gate 2** | `docs/02-definitions.md`（名詞、角色、狀態與允許轉移） | ✅ 已合併 | PR #4 已合併入 `main`（`db0ff3e`） |
| **Gate 3** | `docs/03-architecture.md`（最小架構與本版範圍） | ✅ 已合併 | PR #5 已合併入 `main`（`6f526ca`） |
| **Gate 4** | `docs/04-modules.md`（前端、GAS 與試算表各分頁職責） | ✅ 已合併 | PR #6 已合併入 `main`（`f7b69d5`） |
| **Gate 5** | `docs/05-interfaces.md`（試算表欄位型別、API 合約與錯誤行為） | ✅ 已合併 | PR #7 已合併入 `main`（`16b515d`） |
| **Gate 6** | `index.html`、`assets/*`、`gas/Code.gs`、`tests/*`、`docs/06-implementation-and-dev-test.md` | ✅ 已合併 | PR #8（`76ed350`）及硬保護修復 PR #9（`a0ae6f7`）已合併入 `main` |
| **Gate 7** | `docs/07-verification.md`、`docs/evidence/*`（正式部署版本 `@12` 端對端雲端與手機脫敏驗收紀錄） | 🔄 最終審查中 | 已對 `main`（`a0ae6f7`）線上正式部署 `@12` 完成雲端、雙 Google 帳號與手機真機實測取證 |

---

## 二、已驗收正式部署版本與端對端實測範圍摘要（如實揭露無誇大）

### 2.1 受驗收之正式合併版本識別
- **基準程式碼 Git SHA（`origin/main`）**：`a0ae6f71e8b037b9cc5a4e5fea4fe4636a53564b`（程式碼定版提交 `414e146314bae4715d92a1e20807df8c1f1efd7e`）
- **靜態前端正式部署（GitHub Pages `main` 分支）**：`https://taylorshiehusi.github.io/hiking-club/`（`FRONTEND_BUILD_SHA = "fe-sha256-7ee3d744375723b4"`，線上 4 檔 LF SHA-256 與 `origin/main` 逐位元一致）
- **LINE LIFF 與官方帳號**：`https://liff.line.me/2013051274-JUk5VG8s`（同屬 `HikingClubTest` Provider，串接 Login Channel `2013051274` 與 Messaging API 官方帳號 `@209feeqm`）
- **GAS Web App 正式部署 `@12`**：Deployment `AKfycbwz4IGvyYZjoDn6gMV6mBsq8StcoF-uqw5MdJLBb2-ean0GhD2zlLSI1LGY4e3B9O6TCQ`（凍結版本 **`@12`**，`backend_version = "gas-008654ea5c70-v12"`，`Code.gs` LF SHA-256 `008654ea5c708ba4d52528064c76ee55dac8a9de7b57f3e5152905ff191baded` 與 `origin/main` 100% 一致）
- **受限私密測試 Google 試算表**：`1riwalb46RhtFiNJgTw5SZCLw9VxIhfd0xT2M2GVLuls`

### 2.2 真實雲端＋手機 LINE 實測通過項目與邊界說明
1. **正式部署雲端 `@12` 與手機真機已直接實測通過項目**（完整請求／回覆 JSON、前後 `.xlsx` 四分頁快照與 13 張脫敏截圖詳見 [`docs/07-verification.md`](docs/07-verification.md) 及 [`docs/evidence/`](docs/evidence/)）：
   - **手機 LINE 真機開頁與活動／截止狀態**：手機 LINE 內建瀏覽器（LIFF）正常載入活動 10 項配置、4 項統計與頁尾版本 `fe-sha256-7ee3d744375723b4 · gas-008654ea5c70-v12`；全表 `Closed` 自動回退顯示最後一列截止狀態；空表回傳 `NO_ACTIVE_ACTIVITY`。
   - **LINE OIDC 驗章閘門與一次性私密綁定碼**：4 類需驗章動作 × 2 類憑證異常（缺憑證與夾帶偽造 `userId` 之偽造憑證）共 **8 筆線上請求**全數攔截且前後 `.xlsx` 驗證 `0` 寫入；解綁重配新碼 `R7M3Q8` 後以含連字號手機 `"0900-123-456"` 綁定成功並經 `CODE-CAS-CLEAR` 自動清碼，歷史已消費舊碼 `K9P4X2`、錯碼與跨列重綁全數拒絕；未綁定（`1100` 元）與已綁定（`500` 元）`me_query` 分流計價且回應零敏感個資。
   - **報名寫入、正候補邊界、FIFO 順位鎖與同帳號雲端併發寫入序列化**：非會員缺 6 必填欄全數回 `INVALID_INPUT`；同時發射 `Promise.all` **3 筆併發 `POST register` 寫入請求**經線上 `LockService` 序列化僅新增 `1` 列 `未繳`、另 `2` 筆回 `DUPLICATE_REGISTRATION`；`#1` 標記取消後於 `2/2` 正取滿額下重報自動寫入 `#5 候補`；名額合法調升至 `3` 即時生效、下調低於現有正取（`INV-02`）與 `2/2` 滿額遞補及第 2 順位越序遞補均於鎖內拒絕，前序取消後合法遞補為 `未繳`。
   - **公開去識別化遮罩、他人資料隔離與前導零末五碼**：`1～4` 字姓名精準遮罩為 `Ｏ`、`王Ｏ`、`林Ｏ豪`、`歐Ｏ修明` 並排除 `取消` 列，完全隔離他人末五碼（`"09876"`）與投保個資；本人送出 `"01234"` 再更正為雙前導零 `"00508"`，試算表 `.xlsx` 儲存格與 API 讀回均以純文字完整保留前導零，越權指定他人 `seq_no`/`userId` 與 4 種格式錯誤末五碼均回傳對應錯誤且零寫入。
   - **雙 Google 帳號三層試算表權限隔離與至多一次收款推播**：匿名存取／匯出回 HTTP `401`、已登入未授權第 2 個 Google 帳號遭拒「需要存取權」、授權會務幹部 `writer` 可讀明細且全部 8 組硬保護規則均鎖定 `🔒 僅供檢視` 並阻擋手改 `Registrations!P6`（併附 `@12` 鎖內巡檢 8 組規則前後讀回軌跡）；收款推播實測明確 **HTTP `401` 未投遞拒絕寫入 `FAILED_RETRYABLE` → 恢復後執行 `重試收款通知` 成功送達轉為 `SENT`（HTTP `200`）→ 再次重試遭 `NTF-X1` 鎖定零重送**。
2. **驗收環境物理邊界與同版本決定性自動化測試互補說明（不誇大宣稱）**：
   - 本次驗收由 PM 以**單一真實個人 LINE 帳號**及 **2 個 Google 帳號（擁有者 ＋ 受邀測試幹部 `writer`）**搭配隔離試算表內合成測試夾具列執行；依 `AGENTS.md` 第 1.3 節 PM 裁決，需 3 個獨立真實 LINE 帳號同時搶最後 1 名額之 `AC-03d`（`1 未繳 + 2 候補`），由上述單帳號雲端 `3×` 併發寫入鎖定實測搭配同一 `gas/Code.gs` SHA（`008654ea5c70...`）之本機 3 帳號決定性併發測試共同驗收。
   - 針對無法於正常運行之線上 Google／LINE 伺服器非破壞性觸發之「跨 `ScriptProperties`／Drive／Sheets 寫入中途斷電（`AC-02e`、`CMD-C1`）」、「LINE Push `5xx`／`360s` 強殺收斂 `UNKNOWN_LOCKED`（`AC-07b(2)`）」及「其餘狀態列舉與 `300` 名會員冷檔切換（`STORE-01/02`）」，均由與雲端 `@12` 逐位元一致之自動化測試套件（`npm test` `10 / 10` 全數通過）驗證，並於 [`docs/07-verification.md`](docs/07-verification.md) 第 三 節逐列明示區分。
   - 全程實測均於**隔離測試環境與 100% 合成資料**下完成；社團未來正式對外營運前，須另行建立正式營運試算表與正式 LINE Channel／LIFF（本儲存庫不含任何真實個資或正式營運密鑰）。

---

## 三、既有未驗收原型封存聲明與專案文件索引

- 初始提交 `359d46f00f11dc27759aa9f720b64450b665c158` 之早期未驗收原型已於 Gate 0 封存至 [`archive/unverified-prototype-359d46f/`](archive/unverified-prototype-359d46f/)，不作為任何已驗收功能依據。
- **治理、規格、實作與驗收文件索引**：
  - 協作與關卡治理規範：[`AGENTS.md`](AGENTS.md)、[`scripts/gate-rules.json`](scripts/gate-rules.json)、[`schemas/review-verdict.schema.json`](schemas/review-verdict.schema.json)、[`docs/00-gate0-governance-and-drill.md`](docs/00-gate0-governance-and-drill.md)
  - Gate 1–5 已核准規格：[`docs/01-requirements.md`](docs/01-requirements.md)、[`docs/02-definitions.md`](docs/02-definitions.md)、[`docs/03-architecture.md`](docs/03-architecture.md)、[`docs/04-modules.md`](docs/04-modules.md)、[`docs/05-interfaces.md`](docs/05-interfaces.md)
  - Gate 6 實作與自動化測試紀錄：[`docs/06-implementation-and-dev-test.md`](docs/06-implementation-and-dev-test.md)
  - Gate 7 最終雲端與手機端對端實測驗收報告：[`docs/07-verification.md`](docs/07-verification.md)（隨附脫敏證據包：[`docs/evidence/`](docs/evidence/)）
