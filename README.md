# 登山社活動網頁與 LINE 報名對帳系統（Hiking Club）

> **目前專案狀態：Gate 5（試算表欄位型別、API JSON 合約與錯誤行為審查中）**
> 本儲存庫採用 **Antigravity（執行開發）× Codex CLI（獨立唯讀審查）× PM（PR 簽核合併）** 之 Stage-Gate 關卡制推進。Gate 0 至 Gate 4 已合併；**Gate 5 審查中，Gate 6 至 Gate 7 目前均為「待實作／未驗收」狀態**，尚未建立或部署正式生產環境。

---

## 一、各關卡進度與驗收狀態

| 關卡 | 交付標的 | 目前狀態 | 備註 |
| :--- | :--- | :---: | :--- |
| **Gate 0** | `AGENTS.md`、`scripts/review-gate.ps1`、裁決 JSON Schema、演練紀錄 | ✅ 已合併 | PR #1 已合併入 `main`（`6c0efbb`） |
| **Gate 1** | `docs/01-requirements.md`（需求、範圍與可查驗完成條件） | ✅ 已合併 | PR #2、PR #3 已合併入 `main`（`a3d9e6a`） |
| **Gate 2** | `docs/02-definitions.md`（名詞、角色、狀態與允許轉移） | ✅ 已合併 | PR #4 已合併入 `main`（`db0ff3e`） |
| **Gate 3** | `docs/03-architecture.md`（最小架構與本版範圍） | ✅ 已合併 | PR #5 已合併入 `main`（`6f526ca`） |
| **Gate 4** | `docs/04-modules.md`（前端、GAS 與試算表各分頁職責） | ✅ 已合併 | PR #6 已合併入 `main`（`f7b69d5`） |
| **Gate 5** | `docs/05-interfaces.md`（試算表欄位型別、API 合約與錯誤行為） | 🔄 審查中 | 定案四分頁精確欄位型別、雙層儲存與 API JSON／錯誤碼合約 |
| **Gate 6** | 依合併規格實作前端、LIFF、GAS 與隔離私密測試試算表 | ⏳ 待實作 | Gate 1–5 期間嚴禁提前實作或部署 |
| **Gate 7** | `docs/07-verification.md`（實際部署版本之脫敏雲端與手機驗收紀錄） | ⏳ 待實作 | 須待 Gate 6 合併至 `main` 後執行驗收 |

---

## 二、既有未驗收原型封存聲明（基線 `359d46f`）

- 初始提交 `359d46f00f11dc27759aa9f720b64450b665c158` 中之 5 個檔案（原 `index.html`、`gas/Code.gs`、`docs/deployment-and-secretary-guide.md`、`登山社活動網頁與LINE報名對帳系統_專案提案書.md` 與舊版 `README.md`）均屬**未經規格簽核與真實雲端環境驗收之早期原型草稿**。
- 為避免未驗收程式碼留存於正式工作樹造成誤導，除本 `README.md` 改寫為如實狀態聲明外，其餘 4 份原型檔案已於 Gate 0 透過 `git mv` 封存至 [`archive/unverified-prototype-359d46f/`](archive/unverified-prototype-359d46f/)，完整保留原始 Git 歷史供 PM 裁定，**不得將該封存目錄內任何內容視為已驗收功能或規格依據**。
- **已知發布影響說明**：本儲存庫目前已設為 `Private`（GitHub 免費個人帳號下之公開 GitHub Pages 已隨私密化停止對外服務）；將原根目錄 `index.html` 移入 `archive/unverified-prototype-359d46f/` 後，在 Gate 6 正式實作合規前端並重新部署前，根路徑 `/` 不提供活動報名網頁。

---

## 三、治理與審查入口

- 協作與關卡規範：[`AGENTS.md`](AGENTS.md)
- 關卡路徑與檢核規則：[`scripts/gate-rules.json`](scripts/gate-rules.json)
- 裁決輸出 JSON Schema：[`schemas/review-verdict.schema.json`](schemas/review-verdict.schema.json)
- 工作樹外可信啟動器原始碼：[`scripts/trusted-launcher.ps1`](scripts/trusted-launcher.ps1)（部署於工作樹外 `%LOCALAPPDATA%\hiking-club-gate-runner\bin\invoke-gate.ps1`，為 Gate 1–7 唯一合法執行入口）
- 自動唯讀審查與續跑核心腳本：[`scripts/review-gate.ps1`](scripts/review-gate.ps1)（由可信啟動器自已核准 `origin/main` 提取至暫存目錄並以 `pwsh` 7.4+ 執行）
- Gate 0 演練與環境驗證紀錄：[`docs/00-gate0-governance-and-drill.md`](docs/00-gate0-governance-and-drill.md)
