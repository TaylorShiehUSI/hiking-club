# 登山社活動網頁與 LINE 報名對帳系統（Hiking Club）

> **目前專案狀態：Gate 6（前後端程式實作、自動化契約／故障注入測試與隔離雲端測試環境開發測試完成，送審中）**
> 本儲存庫採用 **Antigravity（執行開發）× Codex CLI（獨立唯讀審查）× PM（PR 簽核合併）** 之 Stage-Gate 關卡制推進。Gate 0 至 Gate 5 已合併；**Gate 6 審查中，Gate 7（合併後正式版本之雲端與手機端對端實測驗收）目前仍為「待執行／未驗收」狀態**。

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
| **Gate 6** | `index.html`、`assets/*`、`gas/Code.gs`、`tests/*`、`docs/06-implementation-and-dev-test.md` | 🔄 審查中 | 已完成自動化契約／故障注入測試（`10/10` 通過）與隔離雲端測試環境合成資料實測 |
| **Gate 7** | `docs/07-verification.md`（實際部署版本之脫敏雲端與手機驗收紀錄） | ⏳ 待驗收 | 須待 Gate 6 合併至 `main` 後執行雲端與手機真機驗收 |

---

## 二、既有未驗收原型封存聲明與靜態託管裁決說明

- 初始提交 `359d46f00f11dc27759aa9f720b64450b665c158` 中之 5 個檔案（原 `index.html`、`gas/Code.gs`、`docs/deployment-and-secretary-guide.md`、`登山社活動網頁與LINE報名對帳系統_專案提案書.md` 與舊版 `README.md`）均屬**未經規格簽核與真實雲端環境驗收之早期原型草稿**。
- 為避免未驗收程式碼留存於正式工作樹造成誤導，除本 `README.md` 改寫為如實狀態聲明外，其餘 4 份原型檔案已於 Gate 0 透過 `git mv` 封存至 [`archive/unverified-prototype-359d46f/`](archive/unverified-prototype-359d46f/)，完整保留原始 Git 歷史供 PM 裁定，**不得將該封存目錄內任何內容視為已驗收功能或規格依據**。
- **公開靜態託管說明**：經掃描確認全 Git 歷史零密鑰與零真實個資後，PM 已於 Gate 6 依 `AGENTS.md` 第 1.3 節裁決將本儲存庫設為 `Public`，直接透過 **GitHub Pages（`https://taylorshiehusi.github.io/hiking-club/`）** 提供零密鑰純靜態前端託管（詳見 [`docs/06-implementation-and-dev-test.md`](docs/06-implementation-and-dev-test.md) 第 1.2 節）。

---

## 三、治理與審查入口

- 協作與關卡規範：[`AGENTS.md`](AGENTS.md)
- 關卡路徑與檢核規則：[`scripts/gate-rules.json`](scripts/gate-rules.json)
- 裁決輸出 JSON Schema：[`schemas/review-verdict.schema.json`](schemas/review-verdict.schema.json)
- 工作樹外可信啟動器原始碼：[`scripts/trusted-launcher.ps1`](scripts/trusted-launcher.ps1)（部署於工作樹外 `%LOCALAPPDATA%\hiking-club-gate-runner\bin\invoke-gate.ps1`，為 Gate 1–7 唯一合法執行入口）
- 自動唯讀審查與續跑核心腳本：[`scripts/review-gate.ps1`](scripts/review-gate.ps1)（由可信啟動器自已核准 `origin/main` 提取至暫存目錄並以 `pwsh` 7.4+ 執行）
- Gate 0 演練與環境驗證紀錄：[`docs/00-gate0-governance-and-drill.md`](docs/00-gate0-governance-and-drill.md)
