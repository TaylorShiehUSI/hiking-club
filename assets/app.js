/**
 * 登山社活動網頁與 LINE 報名對帳系統 — 靜態前端互動邏輯（FE-01 ～ FE-05）
 * 嚴格遵守已合併之 Gate 1–5 規格：
 *   1. FE-01: 首屏先發無憑證 public_query（免強制登入跳轉、不因過期 LIFF session 阻斷公開資訊）；
 *             有非空 id_token 時另呼 me_query；嚴禁讀取或傳送 liff.getProfile().userId。
 *   2. FE-02: 統一採 CORS Simple POST（Content-Type: text/plain;charset=utf-8, redirect: "follow"），
 *             零自訂 Header、零 URL Query 憑證，請求在途期間鎖定送出按鈕防連點重送。
 *   3. FE-03: 純 textContent 渲染活動 10 欄、4 項統計與固定 5 欄公開遮罩名冊（零 innerHTML 防 XSS）。
 *   4. FE-04: 未綁定者開放首次綁定表單（送出瞬間清空 bind_code）；本人摘要零投保個資。
 *   5. FE-05: 會員僅選餐飲、非會員必填 5 項投保欄位（成功後立即清空 DOM）；
 *             末五碼強制純文字 string（保留 "01234"、"00508" 前導零）；不提供自助取消按鈕（OUT-03）。
 */
(function (root) {
  "use strict";

  var REGEX_LAST5 = /^[0-9]{5}$/;
  var REGEX_PHONE = /^09[0-9]{8}$/;
  var REGEX_BIND_CODE = /^[A-Za-z0-9]{6,}$/;

  function normalizePhoneClient(raw) {
    return String(raw || "").replace(/[ -]/g, "");
  }

  function createFrontendController(deps) {
    var doc = deps.document;
    var config = deps.config;
    var fetchFn = deps.fetch;
    var liffObj = deps.liff || null;
    var locationHrefGetter = deps.getLocationHref || function () {
      return (doc && doc.location && doc.location.href) ? doc.location.href : undefined;
    };

    var state = {
      inFlightCount: 0,
      liffReady: false,
      inClient: false,
      idToken: null,
      authExpiredNotice: "",
      activity: null,
      stats: null,
      participants: [],
      me: null,
      noActiveActivity: false,
      backendVersion: ""
    };

    function byId(id) {
      return doc.getElementById(id);
    }

    function setText(id, val) {
      var el = byId(id);
      if (el) el.textContent = val === undefined || val === null ? "" : String(val);
    }

    function setHidden(id, hidden) {
      var el = byId(id);
      if (!el) return;
      if (hidden) el.classList.add("hidden");
      else el.classList.remove("hidden");
    }

    function showBanner(type, message) {
      var box = byId("global-feedback");
      if (!box) return;
      if (!message) {
        box.textContent = "";
        box.className = "alert hidden";
        return;
      }
      box.textContent = String(message);
      box.className = "alert " + (
        type === "success" ? "alert-success" :
        type === "warning" ? "alert-warning" : "alert-error"
      );
    }

    function updateButtonsDisabledState() {
      var busy = state.inFlightCount > 0;
      var btnIds = [
        "btn-login",
        "btn-refresh",
        "btn-submit-bind",
        "btn-submit-register",
        "btn-submit-last5"
      ];
      for (var i = 0; i < btnIds.length; i++) {
        var b = byId(btnIds[i]);
        if (b) b.disabled = busy;
      }
      // Also enforce business disablement on register & last5 buttons when not busy
      if (!busy) {
        var canReg = canUserSubmitRegistration();
        var regBtn = byId("btn-submit-register");
        if (regBtn) regBtn.disabled = !canReg;

        var canL5 = canUserSubmitLast5();
        var l5Btn = byId("btn-submit-last5");
        if (l5Btn) l5Btn.disabled = !canL5;
      }
    }

    // =======================================================================
    // FE-02: CORS Simple POST Proxy (text/plain;charset=utf-8, no query params)
    // =======================================================================
    async function postAction(payload) {
      if (!config || !config.GAS_EXEC_URL || config.GAS_EXEC_URL.indexOf("?") !== -1) {
        throw new Error("GAS_EXEC_URL 設定無效或不得包含查詢參數。");
      }
      state.inFlightCount++;
      updateButtonsDisabledState();
      try {
        var res = await fetchFn(config.GAS_EXEC_URL, {
          method: "POST",
          headers: {
            "Content-Type": "text/plain;charset=utf-8"
          },
          body: JSON.stringify(payload),
          redirect: "follow"
        });
        var text = await res.text();
        var data;
        try {
          data = JSON.parse(text);
        } catch (_e) {
          return {
            status: "error",
            backend_version: "unknown",
            error: {
              code: "INVALID_JSON_PAYLOAD",
              message: "伺服器回應非合法 JSON 格式，請稍後重試。",
              retryable: false
            }
          };
        }
        if (data && typeof data.backend_version === "string") {
          state.backendVersion = data.backend_version;
        }
        return data;
      } catch (_netErr) {
        return {
          status: "error",
          backend_version: state.backendVersion || "unknown",
          error: {
            code: "NETWORK_ERROR",
            message: "網路連線異常，請確認網路狀態後重試。",
            retryable: true
          }
        };
      } finally {
        state.inFlightCount = Math.max(0, state.inFlightCount - 1);
        updateButtonsDisabledState();
      }
    }

    function canUserSubmitRegistration() {
      if (!state.idToken || !state.me) return false;
      if (!state.activity || state.activity.status !== "Open") return false;
      var reg = state.me.registration;
      return !reg || reg.pay_status === "取消";
    }

    function canUserSubmitLast5() {
      if (!state.idToken || !state.me || !state.me.registration) return false;
      if (!state.activity || state.activity.status !== "Open") return false;
      var ps = state.me.registration.pay_status;
      return ps === "未繳" || ps === "對帳中";
    }

    // =======================================================================
    // FE-03, FE-04, FE-05: Pure textContent DOM Rendering
    // =======================================================================
    function renderAll() {
      setText("meta-frontend-sha", config.FRONTEND_BUILD_SHA || "unknown");
      setText("meta-backend-ver", state.backendVersion || "尚未連線");
      setText("meta-env-mode", state.inClient ? "LINE 內建瀏覽器" : "外部瀏覽器");

      // 1. Auth Card (FE-01 & FE-04)
      var isAuthed = Boolean(state.idToken);
      setHidden("auth-logged-out-box", isAuthed);
      setHidden("auth-logged-in-box", !isAuthed);
      if (!isAuthed) {
        setText(
          "auth-prompt-text",
          state.authExpiredNotice ||
            "您目前以訪客模式瀏覽公開活動與去識別化名冊；如需綁定社員、報名或回報匯款末五碼，請先使用 LINE 登入。"
        );
      } else if (state.me) {
        setText(
          "me-role-badge",
          state.me.is_member ? "已綁定社員（享會員價）" : "一般山友／非會員（未綁定社員名冊）"
        );
        setText("me-applicable-price", "NT$ " + String(state.me.applicable_price));
        setText("me-masked-name", state.me.masked_name || "（當期尚未報名）");
      } else {
        setText("me-role-badge", "已登入 LINE（可先辦理社員首次綁定）");
        setText("me-applicable-price", "—");
        setText("me-masked-name", "—");
      }

      // 2. Activity & Stats Card (FE-03)
      if (state.noActiveActivity || !state.activity) {
        setHidden("activity-empty-box", false);
        setHidden("activity-detail-box", true);
        setText("activity-status-pill", "尚無活動");
        var pillEmpty = byId("activity-status-pill");
        if (pillEmpty) pillEmpty.className = "status-pill status-neutral";
      } else {
        setHidden("activity-empty-box", true);
        setHidden("activity-detail-box", false);
        var act = state.activity;
        var isOpen = act.status === "Open";
        var pill = byId("activity-status-pill");
        if (pill) {
          pill.textContent = isOpen ? "開放報名中（Open）" : "已截止報名（Closed）";
          pill.className = "status-pill " + (isOpen ? "status-open" : "status-closed");
        }
        setHidden("activity-closed-banner", isOpen);

        // Render all 10 authoritative activity fields
        setText("act-title", act.title);
        setText("act-id", act.activity_id);
        setText("act-status", act.status);
        setText("act-datetime", act.datetime);
        setText("act-location", act.location);
        setText("act-max-people", String(act.effective_max_people) + " 人");
        setText("act-member-price", "NT$ " + String(act.member_price));
        setText("act-guest-price", "NT$ " + String(act.guest_price));
        setText("act-bank-info", act.bank_info);
        setText("act-description", act.description);

        // Render all 4 authoritative statistics
        var st = state.stats || {
          confirmed_count: 0,
          waitlist_count: 0,
          confirmed_meat_count: 0,
          confirmed_veg_count: 0
        };
        setText("stat-confirmed", String(st.confirmed_count) + " / " + String(act.effective_max_people));
        setText("stat-waitlist", String(st.waitlist_count));
        setText("stat-meat", String(st.confirmed_meat_count));
        setText("stat-veg", String(st.confirmed_veg_count));
      }

      // 3. First-Time Member Binding Card (FE-04: available when logged in and not yet bound, even if no active activity!)
      var showBindCard = isAuthed && (!state.me || state.me.is_member === false);
      setHidden("card-bind-member", !showBindCard);

      // 4. Personal Registration Summary & Last-5 Card (FE-04 & FE-05)
      var hasPersonalSummary = isAuthed && state.me && state.me.registration !== null;
      setHidden("card-my-registration", !hasPersonalSummary);
      if (hasPersonalSummary) {
        var myReg = state.me.registration;
        setText("my-reg-seq", "#" + String(myReg.seq_no));
        setText("my-reg-role", myReg.role);
        setText("my-reg-meal", myReg.meal);
        setText("my-reg-amount", "NT$ " + String(myReg.amount));
        setText("my-reg-status", myReg.pay_status);
        setText("my-reg-last5", myReg.last5 !== "" ? myReg.last5 : "尚未回報");

        var allowLast5 = canUserSubmitLast5();
        setHidden("form-last5", !allowLast5);
        setHidden("last5-locked-hint", allowLast5);
        if (!allowLast5) {
          var lockHint = state.activity && state.activity.status === "Closed"
            ? "本場活動已截止（Closed），停止線上回報或修改匯款末五碼。"
            : "目前報名狀態（" + myReg.pay_status + "）無須或不可回報匯款末五碼。";
          setText("last5-locked-hint", lockHint);
        }
      }

      // 5. Registration Form Card (FE-05)
      var showRegCard = Boolean(state.activity);
      setHidden("card-register", !showRegCard);
      if (showRegCard) {
        var regOpen = state.activity.status === "Open";
        var alreadyActive = isAuthed && state.me && state.me.registration && state.me.registration.pay_status !== "取消";
        setHidden("register-closed-hint", regOpen);
        setHidden("register-login-hint", !regOpen || isAuthed);
        setHidden("register-already-hint", !regOpen || !alreadyActive);
        setHidden("form-register", !canUserSubmitRegistration());

        var isBoundMember = Boolean(state.me && state.me.is_member);
        setHidden("guest-pii-fields", isBoundMember);
        setHidden("member-pii-notice", !isBoundMember);
      }

      // 6. Public Masked Roster Table (FE-03: strictly 5 columns)
      var tbody = byId("participants-tbody");
      if (tbody) {
        while (tbody.firstChild) {
          tbody.removeChild(tbody.firstChild);
        }
        if (!state.participants || state.participants.length === 0) {
          var emptyTr = doc.createElement("tr");
          var emptyTd = doc.createElement("td");
          emptyTd.colSpan = 5;
          emptyTd.textContent = "目前尚無公開報名紀錄。";
          emptyTr.appendChild(emptyTd);
          tbody.appendChild(emptyTr);
        } else {
          for (var i = 0; i < state.participants.length; i++) {
            var p = state.participants[i];
            var tr = doc.createElement("tr");
            var cols = [
              "#" + String(p.seq_no),
              String(p.masked_name),
              String(p.role),
              String(p.meal),
              String(p.pay_status)
            ];
            for (var c = 0; c < cols.length; c++) {
              var td = doc.createElement("td");
              td.textContent = cols[c];
              tr.appendChild(td);
            }
            tbody.appendChild(tr);
          }
        }
      }

      updateButtonsDisabledState();
    }

    // =======================================================================
    // Data Loading & Form Handlers
    // =======================================================================
    async function loadPublicData() {
      var res = await postAction({ action: "public_query" });
      if (res && res.status === "success") {
        state.noActiveActivity = false;
        state.activity = res.activity;
        state.stats = res.stats;
        state.participants = Array.isArray(res.participants) ? res.participants : [];
      } else if (res && res.error && res.error.code === "NO_ACTIVE_ACTIVITY") {
        state.noActiveActivity = true;
        state.activity = null;
        state.stats = null;
        state.participants = [];
      } else {
        showBanner("error", (res && res.error && res.error.message) || "讀取公開活動資料失敗。");
      }
      renderAll();
      return res;
    }

    async function loadPersonalData() {
      if (!state.idToken) return null;
      var res = await postAction({
        action: "me_query",
        id_token: state.idToken
      });
      if (res && res.status === "success") {
        state.authExpiredNotice = "";
        state.noActiveActivity = false;
        state.activity = res.activity;
        state.stats = res.stats;
        state.participants = Array.isArray(res.participants) ? res.participants : [];
        state.me = res.me;
      } else if (res && res.error && (res.error.code === "INVALID_ID_TOKEN" || res.error.code === "AUTH_REQUIRED")) {
        state.idToken = null;
        state.me = null;
        state.authExpiredNotice = "您的 LINE 登入憑證已過期或失效，請點擊「使用 LINE 登入／重新驗證」後再進行操作。";
        showBanner("warning", state.authExpiredNotice);
      } else if (res && res.error && res.error.code === "NO_ACTIVE_ACTIVITY") {
        state.noActiveActivity = true;
        state.activity = null;
        state.stats = null;
        state.participants = [];
      } else if (res && res.error) {
        showBanner("error", res.error.message);
      }
      renderAll();
      return res;
    }

    async function initLiffWithoutAutoRedirect() {
      if (!liffObj || !config.LIFF_ID || config.LIFF_ID === "PENDING_LIFF_ID_CONFIG") {
        state.liffReady = false;
        return;
      }
      try {
        await liffObj.init({ liffId: config.LIFF_ID });
        state.liffReady = true;
        state.inClient = Boolean(liffObj.isInClient && liffObj.isInClient());
        if (liffObj.isLoggedIn && liffObj.isLoggedIn()) {
          var tok = liffObj.getIDToken ? liffObj.getIDToken() : null;
          if (typeof tok === "string" && tok.length > 0) {
            state.idToken = tok;
          }
        }
      } catch (_liffErr) {
        state.liffReady = false;
      }
    }

    function triggerLogin() {
      if (!liffObj || !state.liffReady) {
        showBanner("warning", "LIFF SDK 尚未完成初始化或請於 LINE 應用程式內開啟活動連結。");
        return;
      }
      if (liffObj.isLoggedIn && liffObj.isLoggedIn() && liffObj.logout) {
        liffObj.logout();
      }
      var redirectUri = locationHrefGetter();
      if (redirectUri) {
        liffObj.login({ redirectUri: redirectUri });
      } else {
        liffObj.login();
      }
    }

    async function submitBindMember(ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      if (!state.idToken) {
        triggerLogin();
        return;
      }
      var nameEl = byId("bind-name");
      var phoneEl = byId("bind-phone");
      var codeEl = byId("bind-code");

      var rawName = nameEl ? nameEl.value.trim() : "";
      var rawPhone = phoneEl ? phoneEl.value.trim() : "";
      var rawCode = codeEl ? codeEl.value.trim() : "";

      // FE-04 Rule 2: Clear bind_code from DOM immediately upon submission!
      if (codeEl) codeEl.value = "";

      if (!rawName || !REGEX_PHONE.test(normalizePhoneClient(rawPhone)) || !REGEX_BIND_CODE.test(rawCode)) {
        showBanner("error", "請輸入真實姓名、台灣手機號碼（09xxxxxxxx）與至少 6 碼英數私密綁定碼。");
        return;
      }

      var res = await postAction({
        action: "bind_member",
        id_token: state.idToken,
        name: rawName,
        phone: rawPhone,
        bind_code: rawCode
      });

      if (res && res.status === "success") {
        if (nameEl) nameEl.value = "";
        if (phoneEl) phoneEl.value = "";
        showBanner("success", "社員資格綁定成功（" + res.binding.masked_name + "）！");
        await loadPersonalData();
      } else {
        var msg = (res && res.error && res.error.message) || "社員綁定失敗。";
        showBanner("error", msg);
      }
    }

    async function submitRegister(ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      if (!state.idToken) {
        triggerLogin();
        return;
      }
      var mealEl = byId("reg-meal");
      var meal = mealEl ? mealEl.value : "";
      if (meal !== "葷" && meal !== "素") {
        showBanner("error", "請選擇餐飲需求（葷或素）。");
        return;
      }

      var payload = {
        action: "register",
        id_token: state.idToken,
        meal: meal
      };

      var isMember = Boolean(state.me && state.me.is_member);
      var piiEls = {
        name: byId("reg-name"),
        phone: byId("reg-phone"),
        national_id: byId("reg-national-id"),
        birthday: byId("reg-birthday"),
        emergency_contact: byId("reg-emergency")
      };

      if (!isMember) {
        var gName = piiEls.name ? piiEls.name.value.trim() : "";
        var gPhone = piiEls.phone ? piiEls.phone.value.trim() : "";
        var gNat = piiEls.national_id ? piiEls.national_id.value.trim() : "";
        var gBday = piiEls.birthday ? piiEls.birthday.value.trim() : "";
        var gEmerg = piiEls.emergency_contact ? piiEls.emergency_contact.value.trim() : "";
        if (!gName || !REGEX_PHONE.test(normalizePhoneClient(gPhone)) || !gNat || !gBday || !gEmerg) {
          showBanner("error", "非會員報名請完整填寫姓名、手機（09xxxxxxxx）、身分證／證件字號、生日（YYYY-MM-DD）與緊急聯絡人。");
          return;
        }
        payload.name = gName;
        payload.phone = gPhone;
        payload.national_id = gNat;
        payload.birthday = gBday;
        payload.emergency_contact = gEmerg;
      }

      var res = await postAction(payload);
      if (res && res.status === "success") {
        // FE-05 Rule 2: Clear all PII inputs from DOM immediately upon successful registration
        var piiKeys = Object.keys(piiEls);
        for (var i = 0; i < piiKeys.length; i++) {
          if (piiEls[piiKeys[i]]) piiEls[piiKeys[i]].value = "";
        }
        var statusLabel = res.registration.pay_status === "候補"
          ? "名額已滿，已排入候補（序號 #" + res.registration.seq_no + "）"
          : "正取報名成功（序號 #" + res.registration.seq_no + "，請於匯款後回報末五碼）";
        showBanner("success", statusLabel);
        await loadPersonalData();
      } else {
        showBanner("error", (res && res.error && res.error.message) || "報名送出失敗。");
      }
    }

    async function submitReportLast5(ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      if (!state.idToken) {
        triggerLogin();
        return;
      }
      var l5El = byId("input-last5");
      // FE-05 Rule 3: Strictly keep raw string, NEVER convert to Number/parseInt (preserve "01234", "00508")
      var rawLast5 = l5El ? String(l5El.value).trim() : "";
      if (!REGEX_LAST5.test(rawLast5)) {
        showBanner("error", "匯款末五碼必須為 5 碼純數字字串（含前導零，例如 01234）。");
        return;
      }

      var res = await postAction({
        action: "report_last5",
        id_token: state.idToken,
        last5: rawLast5
      });

      if (res && res.status === "success") {
        if (l5El) l5El.value = "";
        showBanner("success", "已成功回報匯款末五碼（" + res.registration.last5 + "），狀態已更新為「對帳中」！");
        await loadPersonalData();
      } else {
        showBanner("error", (res && res.error && res.error.message) || "匯款末五碼回報失敗。");
      }
    }

    function bindEvents() {
      var loginBtn = byId("btn-login");
      if (loginBtn) loginBtn.addEventListener("click", triggerLogin);

      var refreshBtn = byId("btn-refresh");
      if (refreshBtn) {
        refreshBtn.addEventListener("click", async function () {
          showBanner("", "");
          if (state.idToken) await loadPersonalData();
          else await loadPublicData();
        });
      }

      var bindForm = byId("form-bind-member");
      if (bindForm) bindForm.addEventListener("submit", submitBindMember);

      var regForm = byId("form-register");
      if (regForm) regForm.addEventListener("submit", submitRegister);

      var last5Form = byId("form-last5");
      if (last5Form) last5Form.addEventListener("submit", submitReportLast5);
    }

    async function bootstrap() {
      bindEvents();
      renderAll();
      // Step 1: Always load unauthenticated public_query first (never blocked by stale LIFF token)
      await loadPublicData();
      // Step 2: Initialize LIFF without auto-login redirect; if valid token exists, call me_query
      await initLiffWithoutAutoRedirect();
      renderAll();
      if (state.idToken) {
        await loadPersonalData();
      }
    }

    return {
      state: state,
      bootstrap: bootstrap,
      loadPublicData: loadPublicData,
      loadPersonalData: loadPersonalData,
      submitBindMember: submitBindMember,
      submitRegister: submitRegister,
      submitReportLast5: submitReportLast5,
      triggerLogin: triggerLogin,
      _setIdTokenForTest: function (tok) {
        state.idToken = tok;
        renderAll();
      }
    };
  }

  root.HikingClubFrontend = {
    createFrontendController: createFrontendController,
    normalizePhoneClient: normalizePhoneClient
  };

  if (typeof window !== "undefined" && typeof document !== "undefined" && !root.__HIKING_CLUB_DISABLE_AUTO_BOOT__) {
    window.addEventListener("DOMContentLoaded", function () {
      var ctrl = createFrontendController({
        document: document,
        config: root.HIKING_CLUB_CONFIG || {},
        fetch: window.fetch.bind(window),
        liff: root.liff || null
      });
      root.__hikingClubController = ctrl;
      ctrl.bootstrap();
    });
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.HikingClubFrontend;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
