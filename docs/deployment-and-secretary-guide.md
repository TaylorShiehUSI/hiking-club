# 部署指南與總幹事日常操作手冊

本文件分為兩部分：**第一部分給負責初次架設的技術人員**（約 10～15 分鐘完成，只需做一次）；**第二部分給總幹事與會務幹部**（日常開新團、對帳與匯出保險名冊）。

---

## 第一部分：技術人員初次部署指南（一次性設定）

### 步驟 1：建立私密 Google 試算表與 GAS 後端
1. 使用社團公務 Google 帳號新增一份空白 Google 試算表（權限維持預設**「受限／僅幹部可存取」**，切勿設為公開）。
2. 點選上方選單 **「擴充功能」＞「Apps Script」**，將本專案 `gas/Code.gs` 內容完整貼上並儲存。
3. 在上方函式下拉選單選擇 **`setupSpreadsheet`** 並點選 **「執行」**（首次執行請依畫面提示完成權限核准）。
   - 系統會自動建好 5 個分頁：`Activities`、`Members`、`Registrations`、`Insurance_Export`、`Notifications`，並填入雲嘉五連峰範例設定與下拉選單驗證。

### 步驟 2：設定 LINE Developers（關鍵：必須同一 Provider）
1. 前往 [LINE Developers Console](https://developers.line.biz/)，建立或選擇**同一個 Provider**，並在底下建立兩個 Channel：
   - **LINE Login Channel**：新增一個 LIFF App，將 **Endpoint URL** 設為 GitHub Pages 網址（`https://taylorshiehusi.github.io/hiking-club/`），並勾選 **`openid`**、`profile`、`chat_message.write`（供 `liff.sendMessages` 觸發免費匯款卡）。記下 **`Channel ID`** 與 **`LIFF ID`**。
   - **Messaging API Channel（LINE 官方帳號）**：選擇免費「輕用量（NT\$0／月）」方案，開啟 **Use webhook**，並發行一組長效 **`Channel access token`**。

### 步驟 3：填入 GAS 指令碼屬性並部署 Web App
1. 回到 Apps Script 左側齒輪 **「專案設定」＞「指令碼屬性（Script Properties）」**，新增兩筆屬性：
   - `LINE_LOGIN_CHANNEL_ID`：填入步驟 2 的 LINE Login Channel ID
   - `LINE_CHANNEL_ACCESS_TOKEN`：填入步驟 2 的 Messaging API Channel Access Token
2. 點選右上角 **「部署」＞「新增部署作業」**：
   - 類型選擇 **「網頁應用程式（Web App）」**
   - 執行身分：**「我（Me）」**
   - 誰可以存取：**「所有人（Anyone）」**
3. 複製產生的 **`/exec` 網址**：
   - 貼回 LINE Messaging API 的 **Webhook URL** 欄位。
   - 貼回本專案 `index.html` 內的 `APP_CONFIG.GAS_EXEC_URL` 與 `APP_CONFIG.LIFF_ID`，推送至 GitHub 後即自動切換為正式雲端連線模式！

### 步驟 4：設定「安裝型編輯觸發條件」（讓手機改「已繳」也能發 LINE）
> ⚠️ Google 安全限制規定內建 `onEdit` 不可呼叫外部 API，必須手動建立安裝型觸發條件：
1. 在 Apps Script 左側點選鬧鐘圖示 **「觸發條件（Triggers）」＞「＋新增觸發條件」**。
2. 選擇執行的函式：**`handleStatusEdit`**
3. 選取活動來源：**「試算表」** ／ 選取活動類型：**「編輯時（On edit）」**，儲存即完成！

---

## 第二部分：總幹事日常操作手冊（免碰程式碼）

### 1. 年度匯入會員名冊
打開試算表的 **`Members`** 分頁，貼上本屆會員的「姓名、手機號碼、身分證字號、出生年月日、緊急聯絡人、預設葷素」。會員第一次點開報名連結輸入手機驗證後，`line_sub` 欄位會自動填上，整年度免再重填。

### 2. 下個月開新團（只需 2 分鐘）
1. 打開 **`Activities`** 分頁，將上個月活動的 `status` 改為 `Closed`。
2. 在下一列新增本月活動（填入活動代碼、路線名稱、集合點 Google Maps 連結、正取上限如 `40`、會員價如 `500`、非會員價如 `1100`），將 `status` 設為 **`Open`**。
3. 前台網頁一打開就會自動換成新活動！

### 3. 日常對帳與自動發送收款通知
1. 打開電腦或手機版 Google 試算表 App，切換到 **`Registrations`** 分頁。
2. 對照網銀明細與團員回報的 `last5（末五碼）` 欄位。
3. 確認入帳後，點開該列的 **`pay_status` 下拉選單改為 `已繳`**：
   - 系統會自動發送一則 LINE 私訊給該名會員確認收款成功，並在 `notified_at` 欄位記錄發送時間（重複點選不會重複扣額度）。

### 4. 出發前一鍵匯出旅平險名冊
切換到 **`Insurance_Export`** 分頁，系統已自動排除「取消」與「候補」人員，排好姓名、身分證、生日、電話；點選上方 **「檔案 ＞ 下載 ＞ Microsoft Excel (.xlsx)」** 即可直接交給保險業務辦理投保。
