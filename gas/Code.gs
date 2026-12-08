/**
 * 登山社活動網頁與 LINE 報名對帳系統 — GAS 系統權威後端與雙安裝型觸發器
 * 嚴格依據已合併之 Gate 1–5 規格（docs/01-requirements.md ～ docs/05-interfaces.md）實作：
 *   - GAS-01: Web App HTTP 入口與決定性預檢路由（doGet / doPost）
 *   - GAS-02: 鎖外 LINE OIDC id_token 官方驗章器（POST /oauth2/v2.1/verify）
 *   - GAS-03: 全域排隊鎖（waitLock 30000ms）與 Google Sheets API v4 原子讀寫協調器
 *   - GAS-04: 單格權杖原子 CAS 指令消費（CMD-C1）、崩潰復原與雙安裝型觸發器引擎（CMD-H1）
 *   - GAS-05: 活動設定五條件全有全無核驗、單格 effective_snapshot_json 提交與 ACT-H1 鏡像自癒
 *   - GAS-06: 會員名冊核驗、STORE-01/STORE-02 雙層權威註冊表、CODE-CAS-CLEAR 與 MEM-H1 自癒
 *   - GAS-07: 報名交易、防插隊、FIFO 候補遞補與前導零純文字末五碼服務
 *   - GAS-08: 至多一次收款確認推播（先佔位 SENDING + X-Line-Retry-Key）與 TAB-04 防重稽核
 *   - GAS-09: Unicode 字元級姓名遮罩與純白名單輸出斷言閘門
 *   - GAS-10: 試算表四分頁初始化、無列數上限整欄硬保護與雙觸發器去重佈署器（嚴禁暴露於 HTTP）
 */

/* global PropertiesService, LockService, Sheets, SpreadsheetApp, DriveApp, UrlFetchApp, Utilities, ContentService, ScriptApp, Session */

"use strict";

// Placed first so Google Apps Script Editor pre-selects initializeSpreadsheetAndTriggers in the Run toolbar
function initializeSpreadsheetAndTriggers() {
  return createHikingClubApp().initializeSpreadsheetAndTriggers();
}

var HIKING_CLUB_CONSTANTS = {
  SERVICE_NAME: "hiking-club-gas",
  FALLBACK_BACKEND_VERSION: "unconfigured",
  LOCK_WAIT_MS: 30000,
  MAX_POST_BODY_BYTES: 32768,
  MAX_SYSTEM_CONFIG_BYTES: 4096,
  MAX_REGISTERED_MEMBERS: 300,
  MAX_CONSUMED_CODES_PER_MEMBER: 4096,
  MAX_HOT_CONSUMED_HASHES: 4,
  MAX_BIND_REG_VALUE_BYTES: 664,
  MAX_BIND_REG_TOTAL_BYTES: 705,
  MAX_INFLIGHT_CLAIMS: 50,
  MAX_CMD_CLAIM_VALUE_BYTES: 126,
  MAX_CMD_CLAIM_TOTAL_BYTES: 182,
  MAX_COLD_FILE_BYTES: 204800,
  INITIAL_BUFFER_ROWS: 500,
  MIN_BLANK_BUFFER_ROWS: 100,
  EXPAND_BUFFER_ROWS_CHUNK: 200,
  CLAIM_PREFIX: "⏳處理中#",
  CAS_LOCK_PREFIX: "CAS_LOCK:",
  PROT_PREFIX: "HIKING_CLUB_HARD_PROTECT:",
  LINE_VERIFY_URL: "https://api.line.me/oauth2/v2.1/verify",
  LINE_PUSH_URL: "https://api.line.me/v2/bot/message/push",
  ACTIONS: ["public_query", "me_query", "bind_member", "register", "report_last5"],
  STRIPPED_UNTRUSTED_KEYS: ["userId", "line_sub", "role", "price"],
  ADMIN_COMMANDS: ["標記取消", "遞補正取", "確認收款已繳", "重試收款通知"],
  MEMBER_COMMANDS: ["解除綁定"],
  ALL_VALID_COMMANDS: ["標記取消", "遞補正取", "確認收款已繳", "重試收款通知", "解除綁定"],
  SYSTEM_CONFIG_KEYS: [
    "SPREADSHEET_ID",
    "LINE_LOGIN_CHANNEL_ID",
    "LINE_MESSAGING_CHANNEL_ACCESS_TOKEN",
    "BIND_HMAC_SECRET",
    "APP_BUILD_VERSION"
  ],
  FORBIDDEN_RESPONSE_KEYS: [
    "name",
    "raw_name",
    "phone",
    "national_id",
    "birthday",
    "emergency_contact",
    "line_sub",
    "userId",
    "bind_code",
    "configured_bind_code",
    "effective_bind_code",
    "bind_sig",
    "spreadsheet_id",
    "SPREADSHEET_ID",
    "cold_file_id",
    "LINE_MESSAGING_CHANNEL_ACCESS_TOKEN",
    "BIND_HMAC_SECRET",
    "LINE_LOGIN_CHANNEL_ID"
  ],
  ERROR_CODES: [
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
  ],
  TABS: {
    ACTIVITIES: {
      title: "Activities",
      headers: [
        "configured_activity_id",
        "configured_title",
        "configured_datetime",
        "configured_location",
        "configured_description",
        "configured_max_people",
        "configured_member_price",
        "configured_guest_price",
        "configured_bank_info",
        "configured_status",
        "effective_snapshot_json",
        "effective_activity_id",
        "effective_title",
        "effective_datetime",
        "effective_location",
        "effective_description",
        "effective_max_people",
        "effective_member_price",
        "effective_guest_price",
        "effective_bank_info",
        "effective_status",
        "config_audit_result"
      ],
      intCols: [5, 6, 7, 16, 17, 18]
    },
    MEMBERS: {
      title: "Members",
      headers: [
        "configured_member_id",
        "configured_name",
        "configured_phone",
        "configured_national_id",
        "configured_birthday",
        "configured_emergency_contact",
        "configured_bind_code",
        "member_action",
        "effective_member_snapshot_json",
        "effective_member_id",
        "effective_name",
        "effective_phone",
        "effective_national_id",
        "effective_birthday",
        "effective_emergency_contact",
        "effective_bind_code",
        "line_sub",
        "bound_at",
        "bind_sig",
        "cmd_epoch",
        "member_audit_result"
      ],
      intCols: [19]
    },
    REGISTRATIONS: {
      title: "Registrations",
      headers: [
        "activity_id",
        "seq_no",
        "created_at",
        "line_sub",
        "role",
        "amount",
        "meal",
        "name",
        "phone",
        "national_id",
        "birthday",
        "emergency_contact",
        "last5",
        "last5_reported_at",
        "admin_action",
        "pay_status",
        "notify_state",
        "notify_retry_key",
        "notified_at",
        "cmd_epoch",
        "admin_action_result"
      ],
      intCols: [1, 5, 19]
    },
    NOTIFICATIONS: {
      title: "Notifications",
      headers: [
        "log_at",
        "activity_id",
        "seq_no",
        "cmd_epoch",
        "notify_retry_key",
        "result_type",
        "http_status",
        "detail_message"
      ],
      intCols: [2, 3]
    }
  }
};

function AppError(code, message) {
  if (!(this instanceof AppError)) {
    return new AppError(code, message);
  }
  this.name = "AppError";
  this.code = code;
  this.message = message;
  this.retryable = code === "LOCK_TIMEOUT_BUSY";
}
AppError.prototype = Object.create(Error.prototype);
AppError.prototype.constructor = AppError;

var REGEX = {
  ISO_UTC_24: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
  BASE64_SHA256: /^[A-Za-z0-9+/]{43}=$/,
  LINE_SUB: /^[A-Za-z0-9._-]{1,64}$/,
  COLD_FILE_ID: /^[A-Za-z0-9_-]{1,64}$/,
  UUID_LOWER: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  UUID_V4_LOWER: /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  SAFE_ID: /^[^:\u0000-\u001F]+$/,
  SAFE_NAME: /^[^\u0000-\u001F]{1,100}$/,
  NORMALIZED_PHONE: /^09[0-9]{8}$/,
  NATIONAL_ID: /^[A-Za-z0-9]{6,20}$/,
  BIRTHDAY_FMT: /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/,
  BIND_CODE: /^[A-Za-z0-9]{6,}$/,
  LAST5: /^[0-9]{5}$/,
  SPREADSHEET_ID: /^[A-Za-z0-9_-]{10,128}$/,
  CHANNEL_ID: /^[0-9]{5,32}$/,
  ACCESS_TOKEN: /^(?!\s)(?!.*\s$)[^\u0000-\u001F]{1,2048}$/,
  HMAC_SECRET: /^[^\u0000-\u001F]{32,512}$/,
  BACKEND_VERSION: /^(?!\s)(?!.*\s$)[^\u0000-\u001F]{1,128}$/,
  CMD_CLAIM_KEY: /^CMD_CLAIM:(REG:[^:\x00-\x1F]{1,32}:[1-9][0-9]{0,8}|MEM:[^:\x00-\x1F]{1,32}|ROW:(MEM|REG):([2-9]|[1-9][0-9]{1,8}))$/
};

function utf8ByteLength(str) {
  if (typeof str !== "string") {
    throw new AppError("STORAGE_OR_INTERNAL_ERROR", "內部字串型別錯誤。");
  }
  var bytes = 0;
  for (var i = 0; i < str.length; i++) {
    var code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        var low = str.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          bytes += 4;
          i++;
          continue;
        }
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isSafeIntInRange(v, min, max) {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

function normalizePhone(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/[ -]/g, "");
}

function normalizeBirthday(raw) {
  if (typeof raw !== "string") return "";
  var s = raw.trim().replace(/\//g, "-");
  var m = REGEX.BIRTHDAY_FMT.exec(s);
  if (!m) return "";
  var year = Number(m[1]);
  var month = Number(m[2]);
  var day = Number(m[3]);
  var dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return "";
  }
  return s;
}

function maskNameUnicode(rawName) {
  if (typeof rawName !== "string") {
    throw new AppError("STORAGE_OR_INTERNAL_ERROR", "姓名遮罩輸入異常。");
  }
  var trimmed = rawName.trim();
  if (!REGEX.SAFE_NAME.test(trimmed)) {
    throw new AppError("STORAGE_OR_INTERNAL_ERROR", "姓名格式不合規無法遮罩。");
  }
  var cps = Array.from(trimmed);
  if (cps.length === 1) return "Ｏ";
  if (cps.length === 2) return cps[0] + "Ｏ";
  return cps[0] + "Ｏ" + cps.slice(2).join("");
}

function createHikingClubApp(customEnv) {
  var env = customEnv || {};

  function getPropsService() {
    return env.PropertiesService || PropertiesService;
  }
  function getLockService() {
    return env.LockService || LockService;
  }
  function getSheetsService() {
    return env.Sheets || Sheets;
  }
  function getSpreadsheetApp() {
    return env.SpreadsheetApp || SpreadsheetApp;
  }
  function getDriveApp() {
    return env.DriveApp || DriveApp;
  }
  function getUrlFetchApp() {
    return env.UrlFetchApp || UrlFetchApp;
  }
  function getUtilities() {
    return env.Utilities || Utilities;
  }
  function getContentService() {
    return env.ContentService || ContentService;
  }
  function getScriptApp() {
    return env.ScriptApp || ScriptApp;
  }
  function getSession() {
    return env.Session || Session;
  }
  function nowDate() {
    if (typeof env.nowFn === "function") return env.nowFn();
    return new Date();
  }
  function nowIso() {
    var iso = nowDate().toISOString();
    if (!REGEX.ISO_UTC_24.test(iso)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統時間格式異常。");
    }
    return iso;
  }

  function sha256Base64(text) {
    var u = getUtilities();
    var digest = u.computeDigest(u.DigestAlgorithm.SHA_256, text, u.Charset.UTF_8);
    var b64 = u.base64Encode(digest);
    if (!REGEX.BASE64_SHA256.test(b64)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "SHA-256 編碼格式異常。");
    }
    return b64;
  }

  function hmacSha256Base64(secret, message) {
    var u = getUtilities();
    var sig = u.computeHmacSha256Signature(message, secret, u.Charset.UTF_8);
    var b64 = u.base64Encode(sig);
    if (!REGEX.BASE64_SHA256.test(b64)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "HMAC-SHA256 編碼格式異常。");
    }
    return b64;
  }

  function newUuidV4Lower() {
    var raw = String(getUtilities().getUuid()).toLowerCase();
    // Ensure RFC 4122 v4 variant nibble compliance if host generator differs
    var chars = raw.split("");
    if (chars.length === 36) {
      chars[14] = "4";
      var v = parseInt(chars[19], 16);
      if (isNaN(v)) v = 8;
      chars[19] = ((v & 0x3) | 0x8).toString(16);
      raw = chars.join("");
    }
    if (!REGEX.UUID_V4_LOWER.test(raw)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "UUID v4 產生異常。");
    }
    return raw;
  }

  // =========================================================================
  // STORE-01 System Config Validation & Safe Backend Version
  // =========================================================================

  function readAllScriptPropertiesSafe() {
    try {
      var sp = getPropsService().getScriptProperties();
      var all = sp.getProperties();
      return isPlainObject(all) ? all : null;
    } catch (_e) {
      return null;
    }
  }

  function resolveSafeBackendVersion(allProps) {
    if (
      allProps &&
      typeof allProps.APP_BUILD_VERSION === "string" &&
      REGEX.BACKEND_VERSION.test(allProps.APP_BUILD_VERSION)
    ) {
      return allProps.APP_BUILD_VERSION;
    }
    return HIKING_CLUB_CONSTANTS.FALLBACK_BACKEND_VERSION;
  }

  function validateSystemConfigOrThrow(allProps) {
    if (!isPlainObject(allProps)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統設定儲存讀取異常。");
    }
    var keys = HIKING_CLUB_CONSTANTS.SYSTEM_CONFIG_KEYS;
    var totalBytes = 0;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!Object.prototype.hasOwnProperty.call(allProps, k) || typeof allProps[k] !== "string") {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統必要設定缺漏。");
      }
      totalBytes += utf8ByteLength(k) + utf8ByteLength(allProps[k]);
    }
    if (totalBytes > HIKING_CLUB_CONSTANTS.MAX_SYSTEM_CONFIG_BYTES) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統設定容量超出上限。");
    }
    if (!REGEX.SPREADSHEET_ID.test(allProps.SPREADSHEET_ID)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統試算表設定格式異常。");
    }
    if (!REGEX.CHANNEL_ID.test(allProps.LINE_LOGIN_CHANNEL_ID)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統驗章頻道設定格式異常。");
    }
    if (!REGEX.ACCESS_TOKEN.test(allProps.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統推播憑證設定格式異常。");
    }
    if (!REGEX.HMAC_SECRET.test(allProps.BIND_HMAC_SECRET)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統簽章密鑰長度或格式不合規。");
    }
    if (!REGEX.BACKEND_VERSION.test(allProps.APP_BUILD_VERSION)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統版本設定格式不合規。");
    }
    return {
      SPREADSHEET_ID: allProps.SPREADSHEET_ID,
      LINE_LOGIN_CHANNEL_ID: allProps.LINE_LOGIN_CHANNEL_ID,
      LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: allProps.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN,
      BIND_HMAC_SECRET: allProps.BIND_HMAC_SECRET,
      APP_BUILD_VERSION: allProps.APP_BUILD_VERSION
    };
  }

  // =========================================================================
  // GAS-09: Whitelist Projection, NameMasker & Structural Output Assertion Gate
  // =========================================================================

  var FORBIDDEN_KEY_SET = Object.create(null);
  for (var fki = 0; fki < HIKING_CLUB_CONSTANTS.FORBIDDEN_RESPONSE_KEYS.length; fki++) {
    FORBIDDEN_KEY_SET[HIKING_CLUB_CONSTANTS.FORBIDDEN_RESPONSE_KEYS[fki]] = true;
  }

  function isValidNonEmptyMaskedName(s) {
    if (typeof s !== "string" || s.length < 1 || s.length > 100) return false;
    if (/[\u0000-\u001F]/.test(s)) return false;
    var cps = Array.from(s);
    if (cps.length === 1) return cps[0] === "Ｏ";
    return cps.length >= 2 && cps[1] === "Ｏ";
  }

  function assertSafeResponseTree(rootObj, contextMeta) {
    if (!isPlainObject(rootObj)) {
      throw new Error("Root response must be plain object");
    }
    if (!REGEX.BACKEND_VERSION.test(rootObj.backend_version)) {
      throw new Error("Invalid backend_version in response");
    }
    if (rootObj.status !== "success" && rootObj.status !== "error") {
      throw new Error("Invalid status in response");
    }
    if (rootObj.status === "error") {
      if (!isPlainObject(rootObj.error)) throw new Error("Missing error object");
      if (HIKING_CLUB_CONSTANTS.ERROR_CODES.indexOf(rootObj.error.code) === -1) {
        throw new Error("Disallowed error.code");
      }
      var expectedRetryable = rootObj.error.code === "LOCK_TIMEOUT_BUSY";
      if (rootObj.error.retryable !== expectedRetryable) {
        throw new Error("error.retryable invariant violated");
      }
      if (typeof rootObj.error.message !== "string" || rootObj.error.message.length < 1 || rootObj.error.message.length > 500) {
        throw new Error("Invalid error.message");
      }
    }

    function walk(node, pathArr) {
      if (Array.isArray(node)) {
        for (var idx = 0; idx < node.length; idx++) {
          walk(node[idx], pathArr.concat(["[" + idx + "]"]));
        }
        return;
      }
      if (!isPlainObject(node)) return;
      var keys = Object.keys(node);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (FORBIDDEN_KEY_SET[k]) {
          throw new Error("Forbidden key in response tree: " + k);
        }
        var v = node[k];
        var nextPath = pathArr.concat([k]);
        var pathStr = nextPath.join(".");
        if (k === "masked_name") {
          if (
            pathStr === "me.masked_name" &&
            isPlainObject(rootObj.me) &&
            rootObj.me.is_member === false &&
            rootObj.me.registration === null
          ) {
            if (v !== "") throw new Error("Unbound unregistered me.masked_name must be empty");
          } else if (!isValidNonEmptyMaskedName(v)) {
            throw new Error("Invalid masked_name at " + pathStr);
          }
        }
        if (k === "last5") {
          if (pathStr !== "me.registration.last5" && pathStr !== "registration.last5") {
            throw new Error("last5 forbidden at path: " + pathStr);
          }
          if (typeof v !== "string" || !/^([0-9]{5}|)$/.test(v)) {
            throw new Error("Invalid last5 format");
          }
          var allowedLast5 = contextMeta && typeof contextMeta.expectedCallerLast5 === "string"
            ? contextMeta.expectedCallerLast5
            : null;
          if (allowedLast5 === null || v !== allowedLast5) {
            throw new Error("last5 caller isolation assertion failed");
          }
        }
        walk(v, nextPath);
      }
    }

    walk(rootObj, []);
  }

  function renderJsonContentOutput(payloadObj, contextMeta, fallbackVersion) {
    var safeVer = REGEX.BACKEND_VERSION.test(fallbackVersion || "")
      ? fallbackVersion
      : HIKING_CLUB_CONSTANTS.FALLBACK_BACKEND_VERSION;
    var finalObj = payloadObj;
    try {
      assertSafeResponseTree(finalObj, contextMeta || {});
    } catch (_assertionErr) {
      finalObj = {
        status: "error",
        backend_version: safeVer,
        error: {
          code: "STORAGE_OR_INTERNAL_ERROR",
          message: "系統內部輸出安全檢查攔截，請稍後再試或聯繫社團幹部。",
          retryable: false
        }
      };
    }
    var jsonText = JSON.stringify(finalObj);
    var cs = getContentService();
    return cs.createTextOutput(jsonText).setMimeType(cs.MimeType.JSON);
  }

  function buildErrorHttpOutput(code, message, backendVersion) {
    var safeCode = HIKING_CLUB_CONSTANTS.ERROR_CODES.indexOf(code) !== -1
      ? code
      : "STORAGE_OR_INTERNAL_ERROR";
    var safeVer = REGEX.BACKEND_VERSION.test(backendVersion || "")
      ? backendVersion
      : HIKING_CLUB_CONSTANTS.FALLBACK_BACKEND_VERSION;
    var safeMsg = (typeof message === "string" && message.length >= 1 && message.length <= 500)
      ? message
      : "系統處理請求時發生異常，請稍後再試。";
    var errObj = {
      status: "error",
      backend_version: safeVer,
      error: {
        code: safeCode,
        message: safeMsg,
        retryable: safeCode === "LOCK_TIMEOUT_BUSY"
      }
    };
    return renderJsonContentOutput(errObj, {}, safeVer);
  }

  function projectActivityPublic(snap) {
    return {
      activity_id: String(snap.activity_id),
      title: String(snap.title),
      datetime: String(snap.datetime),
      location: String(snap.location),
      description: String(snap.description),
      effective_max_people: Number(snap.effective_max_people),
      member_price: Number(snap.member_price),
      guest_price: Number(snap.guest_price),
      bank_info: String(snap.bank_info),
      status: String(snap.status)
    };
  }

  function projectStats(stats) {
    return {
      confirmed_count: Number(stats.confirmed_count),
      waitlist_count: Number(stats.waitlist_count),
      confirmed_meat_count: Number(stats.confirmed_meat_count),
      confirmed_veg_count: Number(stats.confirmed_veg_count)
    };
  }

  function projectPublicParticipants(rawRows) {
    var out = [];
    for (var i = 0; i < rawRows.length; i++) {
      var r = rawRows[i];
      if (r.pay_status === "取消") continue;
      out.push({
        seq_no: Number(r.seq_no),
        masked_name: maskNameUnicode(r.name),
        role: String(r.role),
        meal: String(r.meal),
        pay_status: String(r.pay_status)
      });
    }
    return out;
  }

  function projectPersonalRegistration(r) {
    return {
      seq_no: Number(r.seq_no),
      role: String(r.role),
      meal: String(r.meal),
      amount: Number(r.amount),
      pay_status: String(r.pay_status),
      last5: String(r.last5)
    };
  }

  // =========================================================================
  // GAS-02: Outbound LINE id_token Verifier (Strictly Outside Global Lock)
  // =========================================================================

  function verifyLineIdTokenOutsideLock(idToken, expectedChannelId) {
    if (typeof idToken !== "string" || idToken.length === 0) {
      throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證無效或已過期，請重新開啟活動頁面。");
    }
    var payload =
      "id_token=" + encodeURIComponent(idToken) +
      "&client_id=" + encodeURIComponent(expectedChannelId);
    var res;
    try {
      res = getUrlFetchApp().fetch(HIKING_CLUB_CONSTANTS.LINE_VERIFY_URL, {
        method: "post",
        contentType: "application/x-www-form-urlencoded",
        payload: payload,
        muteHttpExceptions: true
      });
    } catch (_netErr) {
      throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證驗證失敗，請重新開啟活動頁面。");
    }
    if (!res || Number(res.getResponseCode()) !== 200) {
      throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證無效或已過期，請重新開啟活動頁面。");
    }
    var parsed;
    try {
      parsed = JSON.parse(String(res.getContentText("UTF-8")));
    } catch (_parseErr) {
      throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證回應格式無效。");
    }
    if (!isPlainObject(parsed)) {
      throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證回應結構無效。");
    }
    if (parsed.iss !== "https://access.line.me") {
      throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證簽發者不符。");
    }
    if (typeof parsed.aud !== "string" || !REGEX.CHANNEL_ID.test(parsed.aud) || parsed.aud !== expectedChannelId) {
      throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證目標頻道不符。");
    }
    if (typeof parsed.exp !== "number" || !Number.isInteger(parsed.exp) || parsed.exp < 1 || parsed.exp > 99999999999) {
      throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證效期欄位異常。");
    }
    if (Object.prototype.hasOwnProperty.call(parsed, "iat")) {
      if (typeof parsed.iat !== "number" || !Number.isInteger(parsed.iat) || parsed.iat < 0 || parsed.iat > 99999999999) {
        throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證簽發時間欄位異常。");
      }
    }
    if (parsed.exp * 1000 <= nowDate().getTime()) {
      throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證已過期，請重新整理頁面。");
    }
    if (typeof parsed.sub !== "string" || !REGEX.LINE_SUB.test(parsed.sub)) {
      throw new AppError("INVALID_ID_TOKEN", "LINE 帳號識別格式不合規。");
    }
    // Discard all extra OIDC claims (name, email, picture, etc.)
    return { caller_sub: parsed.sub };
  }

  // =========================================================================
  // GAS-03: Global Queue Lock & Sheets v4 Atomic Read/Write Coordinator
  // =========================================================================

  function textCell(val) {
    return {
      userEnteredValue: { stringValue: String(val === undefined || val === null ? "" : val) },
      userEnteredFormat: { numberFormat: { type: "TEXT", pattern: "@" } }
    };
  }

  function intCell(val) {
    if (val === "" || val === null || val === undefined) {
      return {
        userEnteredFormat: { numberFormat: { type: "NUMBER", pattern: "0" } }
      };
    }
    if (typeof val !== "number" || !Number.isInteger(val)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "整數儲存格寫入型別異常。");
    }
    return {
      userEnteredValue: { numberValue: val },
      userEnteredFormat: { numberFormat: { type: "NUMBER", pattern: "0" } }
    };
  }

  function buildRowCells(valuesArray, intColIndexList) {
    var intSet = Object.create(null);
    for (var i = 0; i < intColIndexList.length; i++) intSet[intColIndexList[i]] = true;
    var out = [];
    for (var c = 0; c < valuesArray.length; c++) {
      out.push(intSet[c] ? intCell(valuesArray[c]) : textCell(valuesArray[c]));
    }
    return out;
  }

  function getSpreadsheetMeta(spreadsheetId) {
    var ss = getSheetsService().Spreadsheets.get(spreadsheetId, { includeGridData: false });
    if (!ss || !Array.isArray(ss.sheets)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "無法讀取私密試算表結構。");
    }
    var byTitle = Object.create(null);
    for (var i = 0; i < ss.sheets.length; i++) {
      var sh = ss.sheets[i];
      if (sh && sh.properties && sh.properties.title) {
        byTitle[sh.properties.title] = {
          sheetId: sh.properties.sheetId,
          title: sh.properties.title,
          rowCount: (sh.properties.gridProperties && sh.properties.gridProperties.rowCount) || 0,
          columnCount: (sh.properties.gridProperties && sh.properties.gridProperties.columnCount) || 0,
          protectedRanges: Array.isArray(sh.protectedRanges) ? sh.protectedRanges : []
        };
      }
    }
    return byTitle;
  }

  function readSheetValuesFormatted(spreadsheetId, rangeA1) {
    var res = getSheetsService().Spreadsheets.Values.get(spreadsheetId, rangeA1, {
      valueRenderOption: "FORMATTED_VALUE"
    });
    return (res && Array.isArray(res.values)) ? res.values : [];
  }

  function readSheetValuesUnformatted(spreadsheetId, rangeA1) {
    var res = getSheetsService().Spreadsheets.Values.get(spreadsheetId, rangeA1, {
      valueRenderOption: "UNFORMATTED_VALUE"
    });
    return (res && Array.isArray(res.values)) ? res.values : [];
  }

  function batchUpdateSpreadsheet(spreadsheetId, requests) {
    if (!Array.isArray(requests) || requests.length === 0) {
      return { replies: [] };
    }
    return getSheetsService().Spreadsheets.batchUpdate({ requests: requests }, spreadsheetId);
  }

  function padRowStrings(rawRow, numCols) {
    var out = [];
    for (var i = 0; i < numCols; i++) {
      var v = rawRow && i < rawRow.length ? rawRow[i] : "";
      out.push(v === undefined || v === null ? "" : String(v));
    }
    return out;
  }

  function isEntireRowBlank(paddedRow) {
    for (var i = 0; i < paddedRow.length; i++) {
      if (paddedRow[i] !== "") return false;
    }
    return true;
  }

  function parseNonNegEpochCell(strVal) {
    if (strVal === "") return 0;
    if (!/^(0|[1-9][0-9]{0,8})$/.test(strVal)) return -1;
    var n = Number(strVal);
    return isSafeIntInRange(n, 0, 999999999) ? n : -1;
  }

  function getEffectiveOwnerEmailSafe() {
    try {
      var em = getSession().getEffectiveUser().getEmail();
      if (typeof em === "string" && em.indexOf("@") !== -1) return em;
    } catch (_e) {
      // fallback below
    }
    return "gas-owner@system.local";
  }

  // =========================================================================
  // Snapshot Canonicalization & Verification (Section 2.5)
  // =========================================================================

  function serializeActivitySnapshot(fieldsWithoutSha) {
    var payloadNoSha = {
      activity_id: String(fieldsWithoutSha.activity_id),
      title: String(fieldsWithoutSha.title),
      datetime: String(fieldsWithoutSha.datetime),
      location: String(fieldsWithoutSha.location),
      description: String(fieldsWithoutSha.description),
      effective_max_people: Number(fieldsWithoutSha.effective_max_people),
      member_price: Number(fieldsWithoutSha.member_price),
      guest_price: Number(fieldsWithoutSha.guest_price),
      bank_info: String(fieldsWithoutSha.bank_info),
      status: String(fieldsWithoutSha.status),
      snapshot_version: Number(fieldsWithoutSha.snapshot_version),
      updated_at: String(fieldsWithoutSha.updated_at)
    };
    var sha = sha256Base64(JSON.stringify(payloadNoSha));
    var full = {
      activity_id: payloadNoSha.activity_id,
      title: payloadNoSha.title,
      datetime: payloadNoSha.datetime,
      location: payloadNoSha.location,
      description: payloadNoSha.description,
      effective_max_people: payloadNoSha.effective_max_people,
      member_price: payloadNoSha.member_price,
      guest_price: payloadNoSha.guest_price,
      bank_info: payloadNoSha.bank_info,
      status: payloadNoSha.status,
      snapshot_version: payloadNoSha.snapshot_version,
      updated_at: payloadNoSha.updated_at,
      sha256: sha
    };
    return { snapshot: full, json: JSON.stringify(full) };
  }

  function parseAndVerifyActivitySnapshot(jsonStr) {
    if (typeof jsonStr !== "string" || jsonStr === "") return null;
    var obj;
    try {
      obj = JSON.parse(jsonStr);
    } catch (_e) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "活動權威快照 JSON 損毀。");
    }
    if (!isPlainObject(obj)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "活動權威快照結構損毀。");
    }
    var reqKeys = [
      "activity_id", "title", "datetime", "location", "description",
      "effective_max_people", "member_price", "guest_price", "bank_info",
      "status", "snapshot_version", "updated_at", "sha256"
    ];
    if (Object.keys(obj).length !== reqKeys.length) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "活動權威快照欄位數量異常。");
    }
    for (var i = 0; i < reqKeys.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(obj, reqKeys[i])) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "活動權威快照缺漏必要欄位。");
      }
    }
    if (
      typeof obj.activity_id !== "string" ||
      obj.activity_id.length < 1 ||
      obj.activity_id.length > 32 ||
      utf8ByteLength(obj.activity_id) > 32 ||
      !REGEX.SAFE_ID.test(obj.activity_id) ||
      typeof obj.title !== "string" || obj.title.length < 1 || obj.title.length > 200 ||
      typeof obj.datetime !== "string" || obj.datetime.length < 1 || obj.datetime.length > 100 ||
      typeof obj.location !== "string" || obj.location.length < 1 || obj.location.length > 300 ||
      typeof obj.description !== "string" || obj.description.length < 1 || obj.description.length > 4000 ||
      !isSafeIntInRange(obj.effective_max_people, 1, 999999) ||
      !isSafeIntInRange(obj.member_price, 0, 9999999) ||
      !isSafeIntInRange(obj.guest_price, 0, 9999999) ||
      typeof obj.bank_info !== "string" || obj.bank_info.length < 1 || obj.bank_info.length > 1000 ||
      (obj.status !== "Open" && obj.status !== "Closed") ||
      !isSafeIntInRange(obj.snapshot_version, 1, 999999999) ||
      typeof obj.updated_at !== "string" || !REGEX.ISO_UTC_24.test(obj.updated_at) ||
      typeof obj.sha256 !== "string" || !REGEX.BASE64_SHA256.test(obj.sha256)
    ) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "活動權威快照欄位驗證失敗。");
    }
    var expected = serializeActivitySnapshot(obj);
    if (expected.snapshot.sha256 !== obj.sha256) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "活動權威快照雜湊驗章不符。");
    }
    return obj;
  }

  function serializeMemberSnapshot(fieldsWithoutSha) {
    var payloadNoSha = {
      member_id: String(fieldsWithoutSha.member_id),
      name: String(fieldsWithoutSha.name),
      phone: String(fieldsWithoutSha.phone),
      national_id: String(fieldsWithoutSha.national_id),
      birthday: String(fieldsWithoutSha.birthday),
      emergency_contact: String(fieldsWithoutSha.emergency_contact),
      snapshot_version: Number(fieldsWithoutSha.snapshot_version),
      updated_at: String(fieldsWithoutSha.updated_at)
    };
    var sha = sha256Base64(JSON.stringify(payloadNoSha));
    var full = {
      member_id: payloadNoSha.member_id,
      name: payloadNoSha.name,
      phone: payloadNoSha.phone,
      national_id: payloadNoSha.national_id,
      birthday: payloadNoSha.birthday,
      emergency_contact: payloadNoSha.emergency_contact,
      snapshot_version: payloadNoSha.snapshot_version,
      updated_at: payloadNoSha.updated_at,
      sha256: sha
    };
    return { snapshot: full, json: JSON.stringify(full) };
  }

  function parseAndVerifyMemberSnapshot(jsonStr) {
    if (typeof jsonStr !== "string" || jsonStr === "") return null;
    var obj;
    try {
      obj = JSON.parse(jsonStr);
    } catch (_e) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "會員名冊個資快照 JSON 損毀。");
    }
    if (!isPlainObject(obj)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "會員名冊個資快照結構損毀。");
    }
    var reqKeys = [
      "member_id", "name", "phone", "national_id", "birthday",
      "emergency_contact", "snapshot_version", "updated_at", "sha256"
    ];
    if (Object.keys(obj).length !== reqKeys.length) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "會員名冊個資快照欄位數量異常。");
    }
    for (var i = 0; i < reqKeys.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(obj, reqKeys[i])) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "會員名冊個資快照缺漏欄位。");
      }
    }
    if (
      typeof obj.member_id !== "string" ||
      obj.member_id.length < 1 ||
      obj.member_id.length > 32 ||
      utf8ByteLength(obj.member_id) > 32 ||
      !REGEX.SAFE_ID.test(obj.member_id) ||
      typeof obj.name !== "string" || !REGEX.SAFE_NAME.test(obj.name) ||
      typeof obj.phone !== "string" || !REGEX.NORMALIZED_PHONE.test(obj.phone) ||
      typeof obj.national_id !== "string" || (obj.national_id !== "" && !REGEX.NATIONAL_ID.test(obj.national_id)) ||
      typeof obj.birthday !== "string" || (obj.birthday !== "" && normalizeBirthday(obj.birthday) !== obj.birthday) ||
      typeof obj.emergency_contact !== "string" || obj.emergency_contact.length > 200 ||
      !isSafeIntInRange(obj.snapshot_version, 1, 999999999) ||
      typeof obj.updated_at !== "string" || !REGEX.ISO_UTC_24.test(obj.updated_at) ||
      typeof obj.sha256 !== "string" || !REGEX.BASE64_SHA256.test(obj.sha256)
    ) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "會員名冊個資快照欄位驗證失敗。");
    }
    var expected = serializeMemberSnapshot(obj);
    if (expected.snapshot.sha256 !== obj.sha256) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "會員名冊個資快照雜湊驗章不符。");
    }
    return obj;
  }

  function extractInShaFromAuditText(auditText) {
    if (typeof auditText !== "string") return "";
    var m = /\[in_sha=([A-Za-z0-9+/]{43}=)\]/.exec(auditText);
    return m ? m[1] : "";
  }

  // =========================================================================
  // GAS-06: STORE-01 (BIND_REG) & STORE-02 (Private Drive Cold Archive)
  // =========================================================================

  function validateMemberIdKeyOrThrow(memberId) {
    if (
      typeof memberId !== "string" ||
      memberId.length < 1 ||
      memberId.length > 32 ||
      !REGEX.SAFE_ID.test(memberId)
    ) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "會員主鍵格式不合規。");
    }
    var b = utf8ByteLength(memberId);
    if (b < 1 || b > 32) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "會員主鍵 UTF-8 長度超限。");
    }
  }

  function validateBindRegistryRecordOrThrow(rec) {
    if (!isPlainObject(rec)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG 結構非物件。");
    }
    var reqKeys = [
      "status", "active_line_sub", "active_bound_at", "active_bound_ms",
      "bind_epoch", "epoch_code_hash", "hot_consumed_hashes",
      "cold_file_id", "cold_sha256", "cold_count", "cold_ver"
    ];
    if (Object.keys(rec).length !== reqKeys.length) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG 欄位集合不符。");
    }
    for (var i = 0; i < reqKeys.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(rec, reqKeys[i])) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG 缺漏必要欄位。");
      }
    }
    if (rec.status !== "ACTIVE" && rec.status !== "REVOKED") {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.status 非法。");
    }
    if (typeof rec.active_line_sub !== "string" || (rec.active_line_sub !== "" && !REGEX.LINE_SUB.test(rec.active_line_sub))) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.active_line_sub 非法。");
    }
    if (typeof rec.active_bound_at !== "string" || (rec.active_bound_at !== "" && !REGEX.ISO_UTC_24.test(rec.active_bound_at))) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.active_bound_at 非法。");
    }
    if (!isSafeIntInRange(rec.active_bound_ms, 0, 9999999999999)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.active_bound_ms 非法。");
    }
    if (!isSafeIntInRange(rec.bind_epoch, 0, 999999999)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.bind_epoch 非法。");
    }
    if (typeof rec.epoch_code_hash !== "string" || (rec.epoch_code_hash !== "" && !REGEX.BASE64_SHA256.test(rec.epoch_code_hash))) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.epoch_code_hash 非法。");
    }
    if (!Array.isArray(rec.hot_consumed_hashes) || rec.hot_consumed_hashes.length > HIKING_CLUB_CONSTANTS.MAX_HOT_CONSUMED_HASHES) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.hot_consumed_hashes 長度超限。");
    }
    for (var h = 0; h < rec.hot_consumed_hashes.length; h++) {
      if (typeof rec.hot_consumed_hashes[h] !== "string" || !REGEX.BASE64_SHA256.test(rec.hot_consumed_hashes[h])) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.hot_consumed_hashes 元素非法。");
      }
    }
    if (typeof rec.cold_file_id !== "string" || (rec.cold_file_id !== "" && !REGEX.COLD_FILE_ID.test(rec.cold_file_id))) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.cold_file_id 非法。");
    }
    if (typeof rec.cold_sha256 !== "string" || (rec.cold_sha256 !== "" && !REGEX.BASE64_SHA256.test(rec.cold_sha256))) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.cold_sha256 非法。");
    }
    if (!isSafeIntInRange(rec.cold_count, 0, HIKING_CLUB_CONSTANTS.MAX_CONSUMED_CODES_PER_MEMBER)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.cold_count 非法。");
    }
    if (!isSafeIntInRange(rec.cold_ver, 0, 999999999)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG.cold_ver 非法。");
    }
    // Cross-field invariants (Section 3.1)
    if (rec.status === "ACTIVE") {
      if (rec.active_line_sub === "" || rec.active_bound_at === "" || rec.active_bound_ms <= 0 || rec.bind_epoch < 1) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG ACTIVE 跨欄不變量失敗。");
      }
    } else {
      if (rec.active_line_sub !== "" || rec.active_bound_at !== "" || rec.active_bound_ms !== 0 || rec.epoch_code_hash !== "") {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG REVOKED 跨欄不變量失敗。");
      }
    }
    if (rec.cold_count === 0) {
      if (rec.cold_file_id !== "" || rec.cold_sha256 !== "" || rec.cold_ver !== 0) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG 空冷檔跨欄不變量失敗。");
      }
    } else {
      if (rec.cold_file_id === "" || rec.cold_sha256 === "" || rec.cold_ver < 1) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG 非空冷檔跨欄不變量失敗。");
      }
    }
  }

  function canonicalizeBindReg(rec) {
    return {
      status: rec.status,
      active_line_sub: rec.active_line_sub,
      active_bound_at: rec.active_bound_at,
      active_bound_ms: rec.active_bound_ms,
      bind_epoch: rec.bind_epoch,
      epoch_code_hash: rec.epoch_code_hash,
      hot_consumed_hashes: rec.hot_consumed_hashes.slice(),
      cold_file_id: rec.cold_file_id,
      cold_sha256: rec.cold_sha256,
      cold_count: rec.cold_count,
      cold_ver: rec.cold_ver
    };
  }

  function loadBindRegOrNull(allProps, memberId) {
    validateMemberIdKeyOrThrow(memberId);
    var key = "BIND_REG:" + memberId;
    if (!Object.prototype.hasOwnProperty.call(allProps, key)) return null;
    var raw = allProps[key];
    if (typeof raw !== "string") {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG 儲存型別異常。");
    }
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (_e) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG JSON 解析失敗。");
    }
    validateBindRegistryRecordOrThrow(parsed);
    return canonicalizeBindReg(parsed);
  }

  function countBindRegKeys(allProps) {
    var keys = Object.keys(allProps);
    var cnt = 0;
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf("BIND_REG:") === 0) cnt++;
    }
    return cnt;
  }

  function saveBindRegAtomic(allPropsCache, memberId, rec) {
    validateMemberIdKeyOrThrow(memberId);
    var ordered = canonicalizeBindReg(rec);
    validateBindRegistryRecordOrThrow(ordered);
    var key = "BIND_REG:" + memberId;
    var json = JSON.stringify(ordered);
    var valBytes = utf8ByteLength(json);
    var totalBytes = utf8ByteLength(key) + valBytes;
    if (
      valBytes > HIKING_CLUB_CONSTANTS.MAX_BIND_REG_VALUE_BYTES ||
      totalBytes > HIKING_CLUB_CONSTANTS.MAX_BIND_REG_TOTAL_BYTES
    ) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "BIND_REG 序列化位元組斷言超限。");
    }
    getPropsService().getScriptProperties().setProperty(key, json);
    allPropsCache[key] = json;
    return ordered;
  }

  function createInitialBindRegRecord() {
    return {
      status: "REVOKED",
      active_line_sub: "",
      active_bound_at: "",
      active_bound_ms: 0,
      bind_epoch: 0,
      epoch_code_hash: "",
      hot_consumed_hashes: [],
      cold_file_id: "",
      cold_sha256: "",
      cold_count: 0,
      cold_ver: 0
    };
  }

  function readAndVerifyColdArchive(rec) {
    if (rec.cold_count === 0) return [];
    var drive = getDriveApp();
    var file;
    try {
      file = drive.getFileById(rec.cold_file_id);
    } catch (_e) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔讀取失敗。");
    }
    if (!file) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔不存在。");
    }
    try {
      if (typeof file.getSharingAccess === "function" && drive.Access && drive.Permission) {
        if (file.getSharingAccess() !== drive.Access.PRIVATE || file.getSharingPermission() !== drive.Permission.NONE) {
          throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔權限不合規。");
        }
      }
    } catch (permErr) {
      if (permErr instanceof AppError) throw permErr;
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔權限查驗異常。");
    }
    var content;
    try {
      content = String(file.getBlob().getDataAsString("UTF-8"));
    } catch (_readErr) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔內容讀取失敗。");
    }
    if (utf8ByteLength(content) > HIKING_CLUB_CONSTANTS.MAX_COLD_FILE_BYTES) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔超過 200 KB 上限。");
    }
    var actualSha = sha256Base64(content);
    if (actualSha !== rec.cold_sha256) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔 SHA-256 校驗不符。");
    }
    var arr;
    try {
      arr = JSON.parse(content);
    } catch (_jsonErr) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔 JSON 損毀。");
    }
    if (
      !Array.isArray(arr) ||
      arr.length < 1 ||
      arr.length > HIKING_CLUB_CONSTANTS.MAX_CONSUMED_CODES_PER_MEMBER ||
      arr.length !== rec.cold_count
    ) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔陣列筆數校驗不符。");
    }
    var seen = Object.create(null);
    for (var i = 0; i < arr.length; i++) {
      var item = arr[i];
      if (typeof item !== "string" || !REGEX.BASE64_SHA256.test(item) || seen[item]) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔雜湊元素不合規或重複。");
      }
      seen[item] = true;
    }
    return arr;
  }

  function isHashInConsumedSet(rec, threeColsMatchActive, candidateHash) {
    if (!rec) return false;
    if (threeColsMatchActive && rec.epoch_code_hash !== "" && rec.epoch_code_hash === candidateHash) {
      return true;
    }
    if (rec.hot_consumed_hashes.indexOf(candidateHash) !== -1) {
      return true;
    }
    if (rec.cold_count > 0) {
      var coldArr = readAndVerifyColdArchive(rec);
      if (coldArr.indexOf(candidateHash) !== -1) return true;
    }
    return false;
  }

  function prepareBindRegWithMergedConsumedHash(memberId, baseRec, hashToConsume) {
    var rec = canonicalizeBindReg(baseRec);
    if (!REGEX.BASE64_SHA256.test(hashToConsume)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "待併入消費雜湊格式異常。");
    }
    if (rec.hot_consumed_hashes.indexOf(hashToConsume) !== -1) {
      rec.epoch_code_hash = "";
      return rec;
    }
    var existingCold = rec.cold_count > 0 ? readAndVerifyColdArchive(rec) : [];
    if (existingCold.indexOf(hashToConsume) !== -1) {
      rec.epoch_code_hash = "";
      return rec;
    }
    if (rec.hot_consumed_hashes.length < HIKING_CLUB_CONSTANTS.MAX_HOT_CONSUMED_HASHES) {
      rec.hot_consumed_hashes.push(hashToConsume);
      rec.epoch_code_hash = "";
      return rec;
    }
    // 5th hot hash triggers bounded per-member copy-on-write cold file creation
    var merged = existingCold.slice();
    for (var i = 0; i < rec.hot_consumed_hashes.length; i++) {
      if (merged.indexOf(rec.hot_consumed_hashes[i]) === -1) {
        merged.push(rec.hot_consumed_hashes[i]);
      }
    }
    if (merged.indexOf(hashToConsume) === -1) {
      merged.push(hashToConsume);
    }
    if (merged.length > HIKING_CLUB_CONSTANTS.MAX_CONSUMED_CODES_PER_MEMBER) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "單一會員歷史配碼消費總數超出 4096 上限。");
    }
    var coldJson = JSON.stringify(merged);
    if (utf8ByteLength(coldJson) > HIKING_CLUB_CONSTANTS.MAX_COLD_FILE_BYTES) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "新冷檔超過 200 KB 上限。");
    }
    var nextVer = rec.cold_ver + 1;
    var nextSha = sha256Base64(coldJson);
    var fileName = "member-consumed-" + memberId + "-v" + nextVer + ".json";
    var drive = getDriveApp();
    var newFile;
    try {
      newFile = drive.createFile(fileName, coldJson, "application/json");
      if (drive.Access && drive.Permission && typeof newFile.setSharing === "function") {
        newFile.setSharing(drive.Access.PRIVATE, drive.Permission.NONE);
      }
    } catch (_driveErr) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "建立私密 Drive 冷檔失敗。");
    }
    var newFileId = String(newFile.getId());
    if (!REGEX.COLD_FILE_ID.test(newFileId)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密 Drive 冷檔 ID 格式不符零跳脫約束。");
    }
    rec.hot_consumed_hashes = [];
    rec.cold_file_id = newFileId;
    rec.cold_sha256 = nextSha;
    rec.cold_count = merged.length;
    rec.cold_ver = nextVer;
    rec.epoch_code_hash = "";
    return rec;
  }

  function computeBindSig(secret, memberId, lineSub, boundAt, bindEpoch) {
    return hmacSha256Base64(
      secret,
      memberId + "|" + lineSub + "|" + boundAt + "|" + String(bindEpoch)
    );
  }

  function checkRowMatchesActiveRegistry(cfg, snap, rowArr, reg) {
    if (!snap || !reg || reg.status !== "ACTIVE" || reg.bind_epoch < 1) return false;
    var lineSub = rowArr[16];
    var boundAt = rowArr[17];
    var bindSig = rowArr[18];
    if (lineSub === "" || boundAt === "" || bindSig === "") return false;
    if (lineSub !== reg.active_line_sub || boundAt !== reg.active_bound_at) return false;
    var expectedSig = computeBindSig(cfg.BIND_HMAC_SECRET, snap.member_id, lineSub, boundAt, reg.bind_epoch);
    return bindSig === expectedSig;
  }

  // =========================================================================
  // STORE-01 Command Claim Journal (CMD_CLAIM:<table_row_key>)
  // =========================================================================

  function validateCmdClaimOrThrow(key, journal) {
    if (typeof key !== "string" || !REGEX.CMD_CLAIM_KEY.test(key) || utf8ByteLength(key) > 56) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM 鍵名格式或位元組不合規。");
    }
    if (!isPlainObject(journal)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM 值非物件。");
    }
    var reqKeys = ["claim_uuid", "cmd_value", "pre_epoch", "state"];
    if (Object.keys(journal).length !== 4) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM 欄位數不符。");
    }
    for (var i = 0; i < reqKeys.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(journal, reqKeys[i])) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM 缺漏欄位。");
      }
    }
    if (typeof journal.claim_uuid !== "string" || !REGEX.UUID_LOWER.test(journal.claim_uuid)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM.claim_uuid 非法。");
    }
    var validCmds = HIKING_CLUB_CONSTANTS.ALL_VALID_COMMANDS.concat(["__INVALID__"]);
    if (typeof journal.cmd_value !== "string" || validCmds.indexOf(journal.cmd_value) === -1) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM.cmd_value 非法。");
    }
    if (!isSafeIntInRange(journal.pre_epoch, 0, 999999999)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM.pre_epoch 非法。");
    }
    if (journal.state !== "PRE_CAS" && journal.state !== "CLAIMED") {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM.state 非法。");
    }
    var ordered = {
      claim_uuid: journal.claim_uuid,
      cmd_value: journal.cmd_value,
      pre_epoch: journal.pre_epoch,
      state: journal.state
    };
    var json = JSON.stringify(ordered);
    var vBytes = utf8ByteLength(json);
    var tBytes = utf8ByteLength(key) + vBytes;
    if (
      vBytes > HIKING_CLUB_CONSTANTS.MAX_CMD_CLAIM_VALUE_BYTES ||
      tBytes > HIKING_CLUB_CONSTANTS.MAX_CMD_CLAIM_TOTAL_BYTES
    ) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM 位元組斷言超限。");
    }
    return { ordered: ordered, json: json };
  }

  function saveCmdClaim(allPropsCache, key, journal) {
    var checked = validateCmdClaimOrThrow(key, journal);
    getPropsService().getScriptProperties().setProperty(key, checked.json);
    allPropsCache[key] = checked.json;
  }

  function deleteCmdClaim(allPropsCache, key) {
    getPropsService().getScriptProperties().deleteProperty(key);
    delete allPropsCache[key];
  }

  function listCmdClaims(allProps) {
    var keys = Object.keys(allProps).sort();
    var out = [];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k.indexOf("CMD_CLAIM:") !== 0) continue;
      var parsed;
      try {
        parsed = JSON.parse(allProps[k]);
      } catch (_e) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "CMD_CLAIM JSON 損毀。");
      }
      var checked = validateCmdClaimOrThrow(k, parsed);
      out.push({ key: k, rowKey: k.slice("CMD_CLAIM:".length), journal: checked.ordered });
    }
    return out;
  }

  // =========================================================================
  // Single-Cell Atomic CAS Helpers (CODE-CAS-CLEAR & CMD-C1)
  // =========================================================================

  function buildSingleCellRange(sheetId, rowIndex0Based, colIndex0Based) {
    return {
      sheetId: sheetId,
      startRowIndex: rowIndex0Based,
      endRowIndex: rowIndex0Based + 1,
      startColumnIndex: colIndex0Based,
      endColumnIndex: colIndex0Based + 1
    };
  }

  function extractFindReplaceChanged(reply) {
    if (!reply || !reply.findReplace) return 0;
    var n = Number(reply.findReplace.occurrencesChanged);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function executeCodeCasClear(spreadsheetId, sheetId, rowIndex0Based, rawValToClear) {
    if (typeof rawValToClear !== "string" || rawValToClear === "") return 0;
    var res = batchUpdateSpreadsheet(spreadsheetId, [
      {
        findReplace: {
          find: rawValToClear,
          replacement: "",
          matchCase: true,
          matchEntireCell: true,
          searchByRegex: false,
          includeFormulas: false,
          range: buildSingleCellRange(sheetId, rowIndex0Based, 6) // Members Col G (index 6)
        }
      }
    ]);
    var reply = res && Array.isArray(res.replies) ? res.replies[0] : null;
    return extractFindReplaceChanged(reply);
  }

  function executeCmdCasClear(spreadsheetId, sheetId, rowIndex0Based, colIndex0Based, claimUuid) {
    var token = HIKING_CLUB_CONSTANTS.CLAIM_PREFIX + claimUuid;
    var res = batchUpdateSpreadsheet(spreadsheetId, [
      {
        findReplace: {
          find: token,
          replacement: "",
          matchCase: true,
          matchEntireCell: true,
          searchByRegex: false,
          includeFormulas: false,
          range: buildSingleCellRange(sheetId, rowIndex0Based, colIndex0Based)
        }
      }
    ]);
    var reply = res && Array.isArray(res.replies) ? res.replies[0] : null;
    return extractFindReplaceChanged(reply);
  }

  function findCasLockProtectedRanges(tabsMeta) {
    var mapByUuid = Object.create(null);
    var allList = [];
    var tabNames = Object.keys(tabsMeta);
    for (var t = 0; t < tabNames.length; t++) {
      var prs = tabsMeta[tabNames[t]].protectedRanges || [];
      for (var i = 0; i < prs.length; i++) {
        var pr = prs[i];
        if (pr && typeof pr.description === "string" && pr.description.indexOf(HIKING_CLUB_CONSTANTS.CAS_LOCK_PREFIX) === 0) {
          var uuid = pr.description.slice(HIKING_CLUB_CONSTANTS.CAS_LOCK_PREFIX.length);
          mapByUuid[uuid] = pr.protectedRangeId;
          allList.push({ uuid: uuid, protectedRangeId: pr.protectedRangeId });
        }
      }
    }
    return { byUuid: mapByUuid, list: allList };
  }

  function deleteProtectedRangeByIdSafe(spreadsheetId, protectedRangeId) {
    if (protectedRangeId === undefined || protectedRangeId === null) return;
    batchUpdateSpreadsheet(spreadsheetId, [
      { deleteProtectedRange: { protectedRangeId: protectedRangeId } }
    ]);
  }

  // =========================================================================
  // Sheet Readers (Inside Global Lock via Sheets v4 Values.get)
  // =========================================================================

  function loadActivitiesTable(spreadsheetId, tabsMeta) {
    var meta = tabsMeta[HIKING_CLUB_CONSTANTS.TABS.ACTIVITIES.title];
    if (!meta) throw new AppError("STORAGE_OR_INTERNAL_ERROR", "缺少 Activities 分頁。");
    var fmtRows = readSheetValuesFormatted(spreadsheetId, "Activities!A2:V");
    var unfmtCols = readSheetValuesUnformatted(spreadsheetId, "Activities!F2:H");
    var maxLen = Math.max(fmtRows.length, unfmtCols.length);
    var rows = [];
    for (var i = 0; i < maxLen; i++) {
      var padded = padRowStrings(fmtRows[i], 22);
      var uf = unfmtCols[i] || [];
      var ufMax = uf.length > 0 ? uf[0] : "";
      var ufMem = uf.length > 1 ? uf[1] : "";
      var ufGst = uf.length > 2 ? uf[2] : "";
      if (isEntireRowBlank(padded) && (ufMax === "" || ufMax === undefined)) {
        continue;
      }
      var snap = parseAndVerifyActivitySnapshot(padded[10]);
      rows.push({
        rowIndex0Based: i + 1,
        rowNumber1Based: i + 2,
        cells: padded,
        unformattedInts: {
          max_people: ufMax,
          member_price: ufMem,
          guest_price: ufGst
        },
        snapshot: snap
      });
    }
    return { meta: meta, rows: rows, rawRowSpan: maxLen };
  }

  function loadMembersTable(spreadsheetId, tabsMeta) {
    var meta = tabsMeta[HIKING_CLUB_CONSTANTS.TABS.MEMBERS.title];
    if (!meta) throw new AppError("STORAGE_OR_INTERNAL_ERROR", "缺少 Members 分頁。");
    var fmtRows = readSheetValuesFormatted(spreadsheetId, "Members!A2:U");
    var rows = [];
    for (var i = 0; i < fmtRows.length; i++) {
      var padded = padRowStrings(fmtRows[i], 21);
      if (isEntireRowBlank(padded)) continue;
      var snap = parseAndVerifyMemberSnapshot(padded[8]);
      var epoch = parseNonNegEpochCell(padded[19]);
      if (epoch < 0) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "Members cmd_epoch 格式損毀。");
      }
      rows.push({
        rowIndex0Based: i + 1,
        rowNumber1Based: i + 2,
        cells: padded,
        snapshot: snap,
        cmd_epoch: epoch
      });
    }
    return { meta: meta, rows: rows, rawRowSpan: fmtRows.length };
  }

  var VALID_REG_ROLE_SET = Object.create(null);
  VALID_REG_ROLE_SET["會員"] = true;
  VALID_REG_ROLE_SET["非會員"] = true;
  var VALID_REG_MEAL_SET = Object.create(null);
  VALID_REG_MEAL_SET["葷"] = true;
  VALID_REG_MEAL_SET["素"] = true;
  var VALID_REG_PAY_STATUS_SET = Object.create(null);
  VALID_REG_PAY_STATUS_SET["未繳"] = true;
  VALID_REG_PAY_STATUS_SET["對帳中"] = true;
  VALID_REG_PAY_STATUS_SET["已繳"] = true;
  VALID_REG_PAY_STATUS_SET["候補"] = true;
  VALID_REG_PAY_STATUS_SET["取消"] = true;
  var VALID_REG_NOTIFY_STATE_SET = Object.create(null);
  VALID_REG_NOTIFY_STATE_SET["EMPTY"] = true;
  VALID_REG_NOTIFY_STATE_SET["SENDING"] = true;
  VALID_REG_NOTIFY_STATE_SET["SENT"] = true;
  VALID_REG_NOTIFY_STATE_SET["FAILED_RETRYABLE"] = true;
  VALID_REG_NOTIFY_STATE_SET["UNKNOWN_LOCKED"] = true;

  function loadRegistrationsTable(spreadsheetId, tabsMeta) {
    var meta = tabsMeta[HIKING_CLUB_CONSTANTS.TABS.REGISTRATIONS.title];
    if (!meta) throw new AppError("STORAGE_OR_INTERNAL_ERROR", "缺少 Registrations 分頁。");
    var fmtRows = readSheetValuesFormatted(spreadsheetId, "Registrations!A2:U");
    var rows = [];
    for (var i = 0; i < fmtRows.length; i++) {
      var padded = padRowStrings(fmtRows[i], 21);
      if (isEntireRowBlank(padded)) continue;
      var seqNo = Number(padded[1]);
      var amount = Number(padded[5]);
      var epoch = parseNonNegEpochCell(padded[19]);
      if (!isSafeIntInRange(seqNo, 1, 999999999) || !isSafeIntInRange(amount, 0, 9999999) || epoch < 0) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "Registrations 權威整數欄位損毀。");
      }
      if (
        !VALID_REG_ROLE_SET[padded[4]] ||
        !VALID_REG_MEAL_SET[padded[6]] ||
        !VALID_REG_PAY_STATUS_SET[padded[15]] ||
        !VALID_REG_NOTIFY_STATE_SET[padded[16]]
      ) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "Registrations 權威列舉狀態欄位損毀。");
      }
      rows.push({
        rowIndex0Based: i + 1,
        rowNumber1Based: i + 2,
        cells: padded,
        activity_id: padded[0],
        seq_no: seqNo,
        created_at: padded[2],
        line_sub: padded[3],
        role: padded[4],
        amount: amount,
        meal: padded[6],
        name: padded[7],
        phone: padded[8],
        national_id: padded[9],
        birthday: padded[10],
        emergency_contact: padded[11],
        last5: padded[12],
        last5_reported_at: padded[13],
        admin_action: padded[14],
        pay_status: padded[15],
        notify_state: padded[16],
        notify_retry_key: padded[17],
        notified_at: padded[18],
        cmd_epoch: epoch,
        admin_action_result: padded[20]
      });
    }
    return { meta: meta, rows: rows, nextAppendRowIndex0Based: fmtRows.length + 1 };
  }

  function loadNotificationsTable(spreadsheetId, tabsMeta) {
    var meta = tabsMeta[HIKING_CLUB_CONSTANTS.TABS.NOTIFICATIONS.title];
    if (!meta) throw new AppError("STORAGE_OR_INTERNAL_ERROR", "缺少 Notifications 分頁。");
    var fmtRows = readSheetValuesFormatted(spreadsheetId, "Notifications!A2:H");
    var rows = [];
    for (var i = 0; i < fmtRows.length; i++) {
      var padded = padRowStrings(fmtRows[i], 8);
      if (isEntireRowBlank(padded)) continue;
      rows.push({
        rowIndex0Based: i + 1,
        activity_id: padded[1],
        seq_no: Number(padded[2]),
        cmd_epoch: Number(padded[3]),
        notify_retry_key: padded[4]
      });
    }
    return { meta: meta, rows: rows, nextAppendRowIndex0Based: fmtRows.length + 1 };
  }

  function buildAppendRowUpdateRequests(sheetMeta, targetRowIndex0Based, cellDataArray) {
    var reqs = [];
    if (targetRowIndex0Based >= sheetMeta.rowCount) {
      var needed = targetRowIndex0Based - sheetMeta.rowCount + HIKING_CLUB_CONSTANTS.EXPAND_BUFFER_ROWS_CHUNK;
      reqs.push({
        appendDimension: {
          sheetId: sheetMeta.sheetId,
          dimension: "ROWS",
          length: needed
        }
      });
      sheetMeta.rowCount += needed;
    }
    reqs.push({
      updateCells: {
        range: {
          sheetId: sheetMeta.sheetId,
          startRowIndex: targetRowIndex0Based,
          endRowIndex: targetRowIndex0Based + 1,
          startColumnIndex: 0,
          endColumnIndex: cellDataArray.length
        },
        rows: [{ values: cellDataArray }],
        fields: "userEnteredValue,userEnteredFormat.numberFormat"
      }
    });
    return reqs;
  }

  // =========================================================================
  // GAS-05: Activity Self-Heal (ACT-H1), Validation & Current Activity Lookup
  // =========================================================================

  function buildActivityMirrorCellsFromSnapshot(snap) {
    return [
      textCell(snap.activity_id),
      textCell(snap.title),
      textCell(snap.datetime),
      textCell(snap.location),
      textCell(snap.description),
      intCell(snap.effective_max_people),
      intCell(snap.member_price),
      intCell(snap.guest_price),
      textCell(snap.bank_info),
      textCell(snap.status)
    ];
  }

  function healActivitiesMirrorColumns(cfg, tabsMeta) {
    var actTable = loadActivitiesTable(cfg.SPREADSHEET_ID, tabsMeta);
    var reqs = [];
    for (var i = 0; i < actTable.rows.length; i++) {
      var r = actTable.rows[i];
      if (!r.snapshot) continue;
      var s = r.snapshot;
      var c = r.cells;
      var mismatch =
        c[11] !== s.activity_id ||
        c[12] !== s.title ||
        c[13] !== s.datetime ||
        c[14] !== s.location ||
        c[15] !== s.description ||
        c[16] !== String(s.effective_max_people) ||
        c[17] !== String(s.member_price) ||
        c[18] !== String(s.guest_price) ||
        c[19] !== s.bank_info ||
        c[20] !== s.status;
      if (mismatch) {
        reqs.push({
          updateCells: {
            range: {
              sheetId: actTable.meta.sheetId,
              startRowIndex: r.rowIndex0Based,
              endRowIndex: r.rowIndex0Based + 1,
              startColumnIndex: 11,
              endColumnIndex: 21
            },
            rows: [{ values: buildActivityMirrorCellsFromSnapshot(s) }],
            fields: "userEnteredValue,userEnteredFormat.numberFormat"
          }
        });
      }
    }
    if (reqs.length > 0) {
      batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, reqs);
      return loadActivitiesTable(cfg.SPREADSHEET_ID, tabsMeta);
    }
    return actTable;
  }

  function countConfirmedForActivity(regRows, activityId) {
    var cnt = 0;
    for (var i = 0; i < regRows.length; i++) {
      var r = regRows[i];
      if (r.activity_id !== activityId) continue;
      if (r.pay_status === "未繳" || r.pay_status === "對帳中" || r.pay_status === "已繳") {
        cnt++;
      }
    }
    return cnt;
  }

  function computeActivityInputHash(r) {
    var rawPayload = JSON.stringify([
      r.cells[0], r.cells[1], r.cells[2], r.cells[3], r.cells[4],
      String(r.unformattedInts.max_people),
      String(r.unformattedInts.member_price),
      String(r.unformattedInts.guest_price),
      r.cells[8], r.cells[9]
    ]);
    return sha256Base64(rawPayload);
  }

  function auditActivityRowInsideLock(cfg, actTable, regRows, targetRow) {
    var inSha = computeActivityInputHash(targetRow);
    var c = targetRow.cells;
    var actId = c[0].trim();
    var title = c[1].trim();
    var dt = c[2].trim();
    var loc = c[3].trim();
    var desc = c[4].trim();
    var maxP = targetRow.unformattedInts.max_people;
    var memP = targetRow.unformattedInts.member_price;
    var gstP = targetRow.unformattedInts.guest_price;
    var bank = c[8].trim();
    var st = c[9].trim();

    var reason = "";
    if (!actId || !title || !dt || !loc || !desc || !bank) {
      reason = "必填文字設定欄不得為空白";
    } else if (actId.length > 32 || utf8ByteLength(actId) > 32 || !REGEX.SAFE_ID.test(actId)) {
      reason = "活動代碼長度超過 32 Bytes 或含禁用字元";
    } else if (title.length > 200 || dt.length > 100 || loc.length > 300 || desc.length > 4000 || bank.length > 1000) {
      reason = "活動文字欄位超過允許字元長度上限";
    } else if (targetRow.snapshot && actId !== targetRow.snapshot.activity_id) {
      reason = "已核准活動禁止修改 configured_activity_id";
    } else if (!isSafeIntInRange(maxP, 1, 999999)) {
      reason = "configured_max_people 必須為 1..999999 之正整數";
    } else if (!isSafeIntInRange(memP, 0, 9999999) || !isSafeIntInRange(gstP, 0, 9999999)) {
      reason = "活動費用必須為 0..9999999 之非負整數";
    } else if (st !== "Open" && st !== "Closed") {
      reason = "configured_status 僅允許 Open 或 Closed";
    }

    if (!reason) {
      // Uniqueness check across all rows (both configured_activity_id and approved snapshots)
      for (var i = 0; i < actTable.rows.length; i++) {
        var other = actTable.rows[i];
        if (other.rowIndex0Based === targetRow.rowIndex0Based) continue;
        var otherCfgId = other.cells[0].trim();
        var otherEffId = other.snapshot ? other.snapshot.activity_id : "";
        if (actId === otherCfgId || (otherEffId !== "" && actId === otherEffId)) {
          reason = "configured_activity_id 與其他活動列重複";
          break;
        }
        if (st === "Open" && other.snapshot && other.snapshot.status === "Open") {
          reason = "全表同一時間僅允許單一 Open 活動（INV-01）";
          break;
        }
      }
    }

    if (!reason) {
      var confirmedCnt = countConfirmedForActivity(regRows, actId);
      var minAllowed = Math.max(1, confirmedCnt);
      if (maxP < minAllowed) {
        reason = "configured_max_people 不得低於現有有效正取人數（INV-02）";
      }
    }

    var ts = nowIso();
    if (reason) {
      var rejMsg = "REJECTED @ " + ts + " [in_sha=" + inSha + "]: " + reason;
      batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
        {
          updateCells: {
            range: buildSingleCellRange(actTable.meta.sheetId, targetRow.rowIndex0Based, 21),
            rows: [{ values: [textCell(rejMsg)] }],
            fields: "userEnteredValue,userEnteredFormat.numberFormat"
          }
        }
      ]);
      targetRow.cells[21] = rejMsg;
      return false;
    }

    var nextVer = targetRow.snapshot ? targetRow.snapshot.snapshot_version + 1 : 1;
    var built = serializeActivitySnapshot({
      activity_id: actId,
      title: title,
      datetime: dt,
      location: loc,
      description: desc,
      effective_max_people: maxP,
      member_price: memP,
      guest_price: gstP,
      bank_info: bank,
      status: st,
      snapshot_version: nextVer,
      updated_at: ts
    });

    // Step 1: Single-cell atomic commit to Col K (index 10)
    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
      {
        updateCells: {
          range: buildSingleCellRange(actTable.meta.sheetId, targetRow.rowIndex0Based, 10),
          rows: [{ values: [textCell(built.json)] }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      }
    ]);
    targetRow.snapshot = built.snapshot;
    targetRow.cells[10] = built.json;

    // Step 2: Mirror projection to Cols L..V (indices 11..21)
    var okMsg = "APPROVED v" + nextVer + " @ " + ts + " [in_sha=" + inSha + "]";
    var mirrorAndAudit = buildActivityMirrorCellsFromSnapshot(built.snapshot).concat([textCell(okMsg)]);
    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
      {
        updateCells: {
          range: {
            sheetId: actTable.meta.sheetId,
            startRowIndex: targetRow.rowIndex0Based,
            endRowIndex: targetRow.rowIndex0Based + 1,
            startColumnIndex: 11,
            endColumnIndex: 22
          },
          rows: [{ values: mirrorAndAudit }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      }
    ]);
    targetRow.cells[21] = okMsg;
    return true;
  }

  function selectCurrentActivityOrThrow(actTable) {
    var openMatches = [];
    var lastClosed = null;
    for (var i = 0; i < actTable.rows.length; i++) {
      var snap = actTable.rows[i].snapshot;
      if (!snap) continue;
      if (snap.status === "Open") {
        openMatches.push(snap);
      } else if (snap.status === "Closed") {
        lastClosed = snap;
      }
    }
    if (openMatches.length > 1) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "系統偵測到多筆 Open 活動快照異常（違反 INV-01）。");
    }
    if (openMatches.length === 1) return openMatches[0];
    if (lastClosed) return lastClosed;
    throw new AppError("NO_ACTIVE_ACTIVITY", "目前尚無開放或可檢視之活動場次。");
  }

  // =========================================================================
  // GAS-06: Member Self-Heal (MEM-H1), Approval (MEM-T0/T3), Bind/Unbind
  // =========================================================================

  function buildMemberMirrorCellsFromSnapshot(snap) {
    return [
      textCell(snap.member_id),
      textCell(snap.name),
      textCell(snap.phone),
      textCell(snap.national_id),
      textCell(snap.birthday),
      textCell(snap.emergency_contact)
    ];
  }

  function validateMemberConfiguredProfileFields(cells) {
    var memberId = cells[0].trim();
    var name = cells[1].trim();
    var phone = normalizePhone(cells[2]);
    var natId = cells[3].trim();
    var rawBday = cells[4].trim();
    var bday = rawBday === "" ? "" : normalizeBirthday(rawBday);
    var emerg = cells[5].trim();

    if (!memberId || memberId.length > 32 || utf8ByteLength(memberId) > 32 || !REGEX.SAFE_ID.test(memberId)) {
      return { ok: false, reason: "configured_member_id 為空、超長或含禁用字元" };
    }
    if (!REGEX.SAFE_NAME.test(name)) {
      return { ok: false, reason: "configured_name 為空、超過 100 字元或含控制字元" };
    }
    if (!REGEX.NORMALIZED_PHONE.test(phone)) {
      return { ok: false, reason: "configured_phone 正規化後不符台灣行動電話 09xxxxxxxx" };
    }
    if (natId !== "" && !REGEX.NATIONAL_ID.test(natId)) {
      return { ok: false, reason: "configured_national_id 格式不符 6..20 碼英數" };
    }
    if (rawBday !== "" && bday === "") {
      return { ok: false, reason: "configured_birthday 非合法曆法日期 YYYY-MM-DD" };
    }
    if (emerg.length > 200 || /[\u0000-\u001F]/.test(emerg)) {
      return { ok: false, reason: "configured_emergency_contact 超過 200 字元或含控制字元" };
    }
    return {
      ok: true,
      profile: {
        member_id: memberId,
        name: name,
        phone: phone,
        national_id: natId,
        birthday: bday,
        emergency_contact: emerg
      }
    };
  }

  function computeMemberInputHash(cells) {
    return sha256Base64(JSON.stringify(cells.slice(0, 7)));
  }

  function checkMemberCodeCapacityOrThrow(rec) {
    var inUse = rec.cold_count + rec.hot_consumed_hashes.length + (rec.epoch_code_hash !== "" ? 1 : 0);
    if (inUse >= HIKING_CLUB_CONSTANTS.MAX_CONSUMED_CODES_PER_MEMBER) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "單一會員累計配碼次數已達 4096 上限。");
    }
  }

  function healMembersTableInsideLock(cfg, allPropsCache, tabsMeta) {
    var memTable = loadMembersTable(cfg.SPREADSHEET_ID, tabsMeta);
    var changedAny = false;

    for (var i = 0; i < memTable.rows.length; i++) {
      var r = memTable.rows[i];
      var snap = r.snapshot;
      if (!snap) continue;
      var c = r.cells;
      var reqs = [];

      // Rule 0: 6 mirror display columns J..O (indices 9..14)
      var mirrorMismatch =
        c[9] !== snap.member_id ||
        c[10] !== snap.name ||
        c[11] !== snap.phone ||
        c[12] !== snap.national_id ||
        c[13] !== snap.birthday ||
        c[14] !== snap.emergency_contact;
      if (mirrorMismatch) {
        reqs.push({
          updateCells: {
            range: {
              sheetId: memTable.meta.sheetId,
              startRowIndex: r.rowIndex0Based,
              endRowIndex: r.rowIndex0Based + 1,
              startColumnIndex: 9,
              endColumnIndex: 15
            },
            rows: [{ values: buildMemberMirrorCellsFromSnapshot(snap) }],
            fields: "userEnteredValue,userEnteredFormat.numberFormat"
          }
        });
      }

      var reg = loadBindRegOrNull(allPropsCache, snap.member_id);
      if (!reg) {
        if (countBindRegKeys(allPropsCache) >= HIKING_CLUB_CONSTANTS.MAX_REGISTERED_MEMBERS) {
          throw new AppError("STORAGE_OR_INTERNAL_ERROR", "會員註冊表鍵數已達 300 上限。");
        }
        reg = saveBindRegAtomic(allPropsCache, snap.member_id, createInitialBindRegRecord());
      }

      var matchesActive = checkRowMatchesActiveRegistry(cfg, snap, c, reg);

      if (reg.status === "ACTIVE" && !matchesActive) {
        // Rule 1: Partial MEM-T1 crash before all 3 sheet binding columns matched!
        // Roll forward to REVOKED (epoch + 1), do NOT consume epoch_code_hash, clear partial binding cols, keep effective_bind_code!
        var rolled = canonicalizeBindReg(reg);
        rolled.status = "REVOKED";
        rolled.active_line_sub = "";
        rolled.active_bound_at = "";
        rolled.active_bound_ms = 0;
        rolled.bind_epoch = reg.bind_epoch + 1;
        rolled.epoch_code_hash = "";
        reg = saveBindRegAtomic(allPropsCache, snap.member_id, rolled);

        if (c[16] !== "" || c[17] !== "" || c[18] !== "") {
          reqs.push({
            updateCells: {
              range: {
                sheetId: memTable.meta.sheetId,
                startRowIndex: r.rowIndex0Based,
                endRowIndex: r.rowIndex0Based + 1,
                startColumnIndex: 16,
                endColumnIndex: 19
              },
              rows: [{ values: [textCell(""), textCell(""), textCell("")] }],
              fields: "userEnteredValue,userEnteredFormat.numberFormat"
            }
          });
          c[16] = "";
          c[17] = "";
          c[18] = "";
        }
      } else if (reg.status === "ACTIVE" && matchesActive) {
        // Rule 2: Completed MEM-T1! Merge epoch_code_hash into consumed set, clear effective_bind_code, CODE-CAS-CLEAR consumed/invalid configured_bind_code
        if (reg.epoch_code_hash !== "") {
          var mergedRec = prepareBindRegWithMergedConsumedHash(snap.member_id, reg, reg.epoch_code_hash);
          reg = saveBindRegAtomic(allPropsCache, snap.member_id, mergedRec);
        }
        if (c[15] !== "") {
          reqs.push({
            updateCells: {
              range: buildSingleCellRange(memTable.meta.sheetId, r.rowIndex0Based, 15),
              rows: [{ values: [textCell("")] }],
              fields: "userEnteredValue,userEnteredFormat.numberFormat"
            }
          });
          c[15] = "";
        }
        var rawCfgCodeBound = c[6];
        if (rawCfgCodeBound !== "") {
          var trimmedBoundCode = rawCfgCodeBound.trim();
          var isFormatValid = REGEX.BIND_CODE.test(trimmedBoundCode);
          var isConsumed = isFormatValid
            ? isHashInConsumedSet(reg, true, sha256Base64(trimmedBoundCode))
            : false;
          if (!isFormatValid || isConsumed) {
            executeCodeCasClear(cfg.SPREADSHEET_ID, memTable.meta.sheetId, r.rowIndex0Based, rawCfgCodeBound);
            changedAny = true;
          }
        }
      } else {
        // Rule 3: reg.status === "REVOKED" (unbound)
        if (c[16] !== "" || c[17] !== "" || c[18] !== "") {
          reqs.push({
            updateCells: {
              range: {
                sheetId: memTable.meta.sheetId,
                startRowIndex: r.rowIndex0Based,
                endRowIndex: r.rowIndex0Based + 1,
                startColumnIndex: 16,
                endColumnIndex: 19
              },
              rows: [{ values: [textCell(""), textCell(""), textCell("")] }],
              fields: "userEnteredValue,userEnteredFormat.numberFormat"
            }
          });
          c[16] = "";
          c[17] = "";
          c[18] = "";
        }

        // Reconcile configured_bind_code <-> effective_bind_code when profile is valid
        var profCheck = validateMemberConfiguredProfileFields(c);
        var rawCfgUnbound = c[6];
        if (profCheck.ok && profCheck.profile.member_id === snap.member_id) {
          if (rawCfgUnbound === "") {
            if (c[15] !== "") {
              reqs.push({
                updateCells: {
                  range: buildSingleCellRange(memTable.meta.sheetId, r.rowIndex0Based, 15),
                  rows: [{ values: [textCell("")] }],
                  fields: "userEnteredValue,userEnteredFormat.numberFormat"
                }
              });
              c[15] = "";
            }
          } else {
            var trimmedUnbound = rawCfgUnbound.trim();
            var validCodeFmt = REGEX.BIND_CODE.test(trimmedUnbound);
            var alreadyUsed = validCodeFmt
              ? isHashInConsumedSet(reg, false, sha256Base64(trimmedUnbound))
              : false;
            if (validCodeFmt && !alreadyUsed) {
              if (c[15] !== trimmedUnbound) {
                checkMemberCodeCapacityOrThrow(reg);
                reqs.push({
                  updateCells: {
                    range: buildSingleCellRange(memTable.meta.sheetId, r.rowIndex0Based, 15),
                    rows: [{ values: [textCell(trimmedUnbound)] }],
                    fields: "userEnteredValue,userEnteredFormat.numberFormat"
                  }
                });
                c[15] = trimmedUnbound;
              }
            } else {
              if (c[15] !== "") {
                reqs.push({
                  updateCells: {
                    range: buildSingleCellRange(memTable.meta.sheetId, r.rowIndex0Based, 15),
                    rows: [{ values: [textCell("")] }],
                    fields: "userEnteredValue,userEnteredFormat.numberFormat"
                  }
                });
                c[15] = "";
              }
              executeCodeCasClear(cfg.SPREADSHEET_ID, memTable.meta.sheetId, r.rowIndex0Based, rawCfgUnbound);
              changedAny = true;
            }
          }
        }
      }

      if (reqs.length > 0) {
        batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, reqs);
        changedAny = true;
      }
    }

    if (changedAny) {
      return loadMembersTable(cfg.SPREADSHEET_ID, tabsMeta);
    }
    return memTable;
  }

  function auditMemberRowInsideLock(cfg, allPropsCache, memTable, targetRow) {
    // MEM-T0 / MEM-T3: Never touch or clear member_action (Col H, index 7)!
    for (var loop = 0; loop < 3; loop++) {
      var c = targetRow.cells;
      var inSha = computeMemberInputHash(c);
      var profCheck = validateMemberConfiguredProfileFields(c);
      var ts = nowIso();
      var rejectReason = "";

      if (!profCheck.ok) {
        rejectReason = profCheck.reason;
      } else if (targetRow.snapshot && profCheck.profile.member_id !== targetRow.snapshot.member_id) {
        rejectReason = "已核准會員列禁止修改 configured_member_id";
      } else {
        for (var i = 0; i < memTable.rows.length; i++) {
          var other = memTable.rows[i];
          if (other.rowIndex0Based === targetRow.rowIndex0Based) continue;
          var otherCfgId = other.cells[0].trim();
          var otherEffId = other.snapshot ? other.snapshot.member_id : "";
          if (
            profCheck.profile.member_id === otherCfgId ||
            (otherEffId !== "" && profCheck.profile.member_id === otherEffId)
          ) {
            rejectReason = "configured_member_id 與其他會員列重複";
            break;
          }
        }
      }

      var memberId = profCheck.ok ? profCheck.profile.member_id : "";
      var reg = (!rejectReason && memberId) ? loadBindRegOrNull(allPropsCache, memberId) : null;
      if (!rejectReason && !reg) {
        if (countBindRegKeys(allPropsCache) >= HIKING_CLUB_CONSTANTS.MAX_REGISTERED_MEMBERS) {
          rejectReason = "已建檔會員數已達 300 名容量上限";
        }
      }

      if (rejectReason) {
        var rejText = "REJECTED @ " + ts + " [in_sha=" + inSha + "]: " + rejectReason;
        batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
          {
            updateCells: {
              range: buildSingleCellRange(memTable.meta.sheetId, targetRow.rowIndex0Based, 20),
              rows: [{ values: [textCell(rejText)] }],
              fields: "userEnteredValue,userEnteredFormat.numberFormat"
            }
          }
        ]);
        targetRow.cells[20] = rejText;
        return false;
      }

      // Pre-allocate BIND_REG:<member_id> slot on first approval (MEM-T0)
      if (!reg) {
        reg = saveBindRegAtomic(allPropsCache, memberId, createInitialBindRegRecord());
      }

      var prevSnap = targetRow.snapshot;
      var profileChanged =
        !prevSnap ||
        prevSnap.name !== profCheck.profile.name ||
        prevSnap.phone !== profCheck.profile.phone ||
        prevSnap.national_id !== profCheck.profile.national_id ||
        prevSnap.birthday !== profCheck.profile.birthday ||
        prevSnap.emergency_contact !== profCheck.profile.emergency_contact;

      var nextVer = prevSnap ? (profileChanged ? prevSnap.snapshot_version + 1 : prevSnap.snapshot_version) : 1;
      var snapToUse = prevSnap;
      if (!prevSnap || profileChanged) {
        var built = serializeMemberSnapshot({
          member_id: profCheck.profile.member_id,
          name: profCheck.profile.name,
          phone: profCheck.profile.phone,
          national_id: profCheck.profile.national_id,
          birthday: profCheck.profile.birthday,
          emergency_contact: profCheck.profile.emergency_contact,
          snapshot_version: nextVer,
          updated_at: ts
        });
        // Step 1: Single-cell atomic commit to Col I (index 8)
        batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
          {
            updateCells: {
              range: buildSingleCellRange(memTable.meta.sheetId, targetRow.rowIndex0Based, 8),
              rows: [{ values: [textCell(built.json)] }],
              fields: "userEnteredValue,userEnteredFormat.numberFormat"
            }
          }
        ]);
        snapToUse = built.snapshot;
        targetRow.snapshot = snapToUse;
        targetRow.cells[8] = built.json;
      }

      var isBound = checkRowMatchesActiveRegistry(cfg, snapToUse, c, reg);
      var rawCode = c[6];
      var nextEffCode = "";
      var auditNote = "APPROVED v" + snapToUse.snapshot_version + " @ " + ts;

      if (rawCode !== "") {
        var trimmedCode = rawCode.trim();
        var fmtOk = REGEX.BIND_CODE.test(trimmedCode);
        var used = fmtOk ? isHashInConsumedSet(reg, isBound, sha256Base64(trimmedCode)) : false;
        if (!fmtOk || used) {
          var cleared = executeCodeCasClear(cfg.SPREADSHEET_ID, memTable.meta.sheetId, targetRow.rowIndex0Based, rawCode);
          if (cleared === 0) {
            // Concurrent new code written by officer in the microsecond before FindReplace; re-read row in same lock
            var refreshed = readSheetValuesFormatted(
              cfg.SPREADSHEET_ID,
              "Members!A" + targetRow.rowNumber1Based + ":U" + targetRow.rowNumber1Based
            );
            targetRow.cells = padRowStrings(refreshed[0], 21);
            continue;
          }
          targetRow.cells[6] = "";
          inSha = computeMemberInputHash(targetRow.cells);
          auditNote = "REJECTED_BIND_CODE @ " + ts + ": 配碼格式不符或屬已作廢舊碼，已條件式清除";
          nextEffCode = "";
        } else {
          checkMemberCodeCapacityOrThrow(reg);
          if (isBound) {
            // MEM-T3: Stage valid unconsumed code on BOUND row while keeping effective_bind_code == ""
            nextEffCode = "";
            auditNote = "APPROVED_STAGED_CODE v" + snapToUse.snapshot_version + " @ " + ts + ": 新碼已預置待解綁啟用";
          } else {
            nextEffCode = trimmedCode;
            auditNote = "APPROVED_ISSUED_CODE v" + snapToUse.snapshot_version + " @ " + ts;
          }
        }
      } else {
        nextEffCode = "";
      }

      var finalAudit = auditNote + " [in_sha=" + inSha + "]";
      var mirrorCells = buildMemberMirrorCellsFromSnapshot(snapToUse);
      batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
        {
          updateCells: {
            range: {
              sheetId: memTable.meta.sheetId,
              startRowIndex: targetRow.rowIndex0Based,
              endRowIndex: targetRow.rowIndex0Based + 1,
              startColumnIndex: 9,
              endColumnIndex: 16
            },
            rows: [{ values: mirrorCells.concat([textCell(nextEffCode)]) }],
            fields: "userEnteredValue,userEnteredFormat.numberFormat"
          }
        },
        {
          updateCells: {
            range: buildSingleCellRange(memTable.meta.sheetId, targetRow.rowIndex0Based, 20),
            rows: [{ values: [textCell(finalAudit)] }],
            fields: "userEnteredValue,userEnteredFormat.numberFormat"
          }
        }
      ]);
      targetRow.cells[15] = nextEffCode;
      targetRow.cells[20] = finalAudit;
      return true;
    }
    return false;
  }

  function evaluateCallerMembershipInsideLock(cfg, allPropsCache, memTable, callerSub) {
    var matchedRows = [];
    var allLineSubs = Object.create(null);
    var duplicateSubFound = false;

    for (var i = 0; i < memTable.rows.length; i++) {
      var r = memTable.rows[i];
      var sub = r.cells[16];
      if (sub !== "") {
        if (allLineSubs[sub]) duplicateSubFound = true;
        allLineSubs[sub] = (allLineSubs[sub] || 0) + 1;
      }
      if (sub === callerSub) {
        matchedRows.push(r);
      }
    }

    if (matchedRows.length === 0) {
      return { status: "GUEST", memberRow: null, snapshot: null };
    }
    if (matchedRows.length > 1 || duplicateSubFound) {
      return { status: "ANOMALY", memberRow: null, snapshot: null };
    }

    var row = matchedRows[0];
    var snap = row.snapshot;
    if (!snap) {
      return { status: "ANOMALY", memberRow: row, snapshot: null };
    }
    if (row.cells[15] !== "" || row.cells[17] === "" || row.cells[18] === "") {
      return { status: "ANOMALY", memberRow: row, snapshot: null };
    }
    var reg = loadBindRegOrNull(allPropsCache, snap.member_id);
    if (!checkRowMatchesActiveRegistry(cfg, snap, row.cells, reg)) {
      return { status: "ANOMALY", memberRow: row, snapshot: null };
    }
    return { status: "MEMBER", memberRow: row, snapshot: snap };
  }

  // =========================================================================
  // GAS-08: At-Most-Once Payment Receipt Push & TAB-04 Audit Service
  // =========================================================================

  function findDuplicateNotificationAudit(notifTable, notifyRetryKey, activityId, seqNo, targetEpoch) {
    for (var i = 0; i < notifTable.rows.length; i++) {
      var n = notifTable.rows[i];
      if (notifyRetryKey !== "" && n.notify_retry_key === notifyRetryKey) return true;
      if (n.activity_id === activityId && n.seq_no === seqNo && n.cmd_epoch === targetEpoch) return true;
    }
    return false;
  }

  function isValidLinePushAcceptedBody(rawText) {
    var obj;
    try {
      obj = JSON.parse(rawText);
    } catch (_e) {
      return false;
    }
    if (!isPlainObject(obj)) return false;
    if (Object.prototype.hasOwnProperty.call(obj, "sentMessages")) {
      if (!Array.isArray(obj.sentMessages)) return false;
      for (var i = 0; i < obj.sentMessages.length; i++) {
        var m = obj.sentMessages[i];
        if (!isPlainObject(m) || typeof m.id !== "string" || m.id.length < 1 || m.id.length > 128) {
          return false;
        }
        if (Object.prototype.hasOwnProperty.call(m, "quoteToken") && typeof m.quoteToken !== "string") {
          return false;
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(obj, "message") && typeof obj.message !== "string") {
      return false;
    }
    return true;
  }

  function isValidLinePushErrorBody(rawText) {
    var obj;
    try {
      obj = JSON.parse(rawText);
    } catch (_e) {
      return false;
    }
    if (!isPlainObject(obj)) return false;
    if (typeof obj.message !== "string" || obj.message.length < 1) return false;
    if (Object.prototype.hasOwnProperty.call(obj, "details") && !Array.isArray(obj.details)) return false;
    return true;
  }

  function executeTwoPhasePaymentPushInsideLock(cfg, tabsMeta, actTable, regTable, targetRegRow, preEpoch) {
    var retryKey = newUuidV4Lower();
    // Phase 1: Single atomic batchUpdate persisting (pay_status = 已繳, notify_state = SENDING, notify_retry_key)
    // Keeping cmd_epoch == preEpoch!
    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
      {
        updateCells: {
          range: {
            sheetId: regTable.meta.sheetId,
            startRowIndex: targetRegRow.rowIndex0Based,
            endRowIndex: targetRegRow.rowIndex0Based + 1,
            startColumnIndex: 15,
            endColumnIndex: 19
          },
          rows: [{
            values: [
              textCell("已繳"),
              textCell("SENDING"),
              textCell(retryKey),
              textCell("")
            ]
          }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      }
    ]);
    targetRegRow.pay_status = "已繳";
    targetRegRow.notify_state = "SENDING";
    targetRegRow.notify_retry_key = retryKey;
    targetRegRow.notified_at = "";

    // Lookup activity title from approved snapshot (fallback to activity_id)
    var actTitle = targetRegRow.activity_id;
    for (var a = 0; a < actTable.rows.length; a++) {
      var s = actTable.rows[a].snapshot;
      if (s && s.activity_id === targetRegRow.activity_id) {
        actTitle = s.title;
        break;
      }
    }
    var masked = maskNameUnicode(targetRegRow.name);
    var msgText =
      "【登山社收款確認】活動：" + actTitle +
      "\n報名序號：#" + String(targetRegRow.seq_no) + "（" + masked + "）" +
      "\n確認金額：NT$ " + String(targetRegRow.amount) +
      "\n對帳狀態：已繳費完成，感謝您的報名！";

    if (msgText.length > 2000 || !REGEX.LINE_SUB.test(targetRegRow.line_sub)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "收款推播訊息參數格式異常。");
    }

    var pushPayloadObj = {
      to: targetRegRow.line_sub,
      messages: [{ type: "text", text: msgText }]
    };

    // Phase 2: Outbound LINE Messaging API Push inside Global Lock
    var finalNotifyState = "UNKNOWN_LOCKED";
    var finalNotifiedAt = "";
    var resultType = "UNKNOWN_LOCKED";
    var httpStatusStr = "NETWORK_EXCEPTION";
    var detailMessage = "LINE push network/runtime exception; locked against retry";
    var adminResultMsg = "已確認收款已繳；推播結果未明已永久鎖定 UNKNOWN_LOCKED（禁重送）";

    try {
      var res = getUrlFetchApp().fetch(HIKING_CLUB_CONSTANTS.LINE_PUSH_URL, {
        method: "post",
        contentType: "application/json; charset=UTF-8",
        headers: {
          Authorization: "Bearer " + cfg.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN,
          "X-Line-Retry-Key": retryKey
        },
        payload: JSON.stringify(pushPayloadObj),
        muteHttpExceptions: true
      });
      var code = Number(res.getResponseCode());
      var rawBody = "";
      try {
        rawBody = String(res.getContentText("UTF-8"));
      } catch (_bErr) {
        rawBody = "";
      }
      httpStatusStr = String(code);

      if (code === 200 || code === 409) {
        finalNotifyState = "SENT";
        finalNotifiedAt = nowIso();
        resultType = "SUCCESS";
        detailMessage = isValidLinePushAcceptedBody(rawBody)
          ? "LINE push accepted (HTTP " + httpStatusStr + ", valid JSON ack)"
          : "LINE push accepted (HTTP " + httpStatusStr + ", non-JSON or empty ack)";
        adminResultMsg = "核准：已確認收款已繳並完成收款通知推播（HTTP " + httpStatusStr + "）";
      } else if (code === 400 || code === 401 || code === 403 || code === 404) {
        finalNotifyState = "FAILED_RETRYABLE";
        finalNotifiedAt = "";
        resultType = "FAILED";
        detailMessage = isValidLinePushErrorBody(rawBody)
          ? "LINE rejected pre-delivery (HTTP " + httpStatusStr + ", JSON error body discarded)"
          : "LINE rejected pre-delivery (HTTP " + httpStatusStr + ", non-JSON or empty body)";
        adminResultMsg = "已確認收款已繳；推播遭 LINE 明確拒絕未投遞（HTTP " + httpStatusStr + "，待加好友後可重試）";
      } else {
        finalNotifyState = "UNKNOWN_LOCKED";
        finalNotifiedAt = "";
        resultType = "UNKNOWN_LOCKED";
        detailMessage = "LINE uncertain outcome locked (HTTP " + httpStatusStr + ")";
        adminResultMsg = "已確認收款已繳；推播狀態未明（HTTP " + httpStatusStr + "）已永久鎖定禁重送";
      }
    } catch (_fetchErr) {
      finalNotifyState = "UNKNOWN_LOCKED";
      finalNotifiedAt = "";
      resultType = "UNKNOWN_LOCKED";
      httpStatusStr = "NETWORK_EXCEPTION";
      detailMessage = "LINE push network/runtime exception; locked against retry";
      adminResultMsg = "已確認收款已繳；推播網路異常已永久鎖定 UNKNOWN_LOCKED（禁重送）";
    }

    // Phase 3: Post-call re-read of pay_status (preserve terminal 取消 if extreme lock-loss interleaving occurred!)
    var reread = readSheetValuesFormatted(
      cfg.SPREADSHEET_ID,
      "Registrations!P" + targetRegRow.rowNumber1Based + ":P" + targetRegRow.rowNumber1Based
    );
    var currentPayStatus = (reread[0] && reread[0][0]) ? String(reread[0][0]) : "已繳";
    var writePayStatus = currentPayStatus === "取消" ? "取消" : "已繳";
    var nextEpoch = preEpoch + 1;
    var logTs = nowIso();

    var notifTable = loadNotificationsTable(cfg.SPREADSHEET_ID, tabsMeta);
    var phase3Reqs = [
      {
        updateCells: {
          range: {
            sheetId: regTable.meta.sheetId,
            startRowIndex: targetRegRow.rowIndex0Based,
            endRowIndex: targetRegRow.rowIndex0Based + 1,
            startColumnIndex: 15,
            endColumnIndex: 21
          },
          rows: [{
            values: [
              textCell(writePayStatus),
              textCell(finalNotifyState),
              textCell(retryKey),
              textCell(finalNotifiedAt),
              intCell(nextEpoch),
              textCell(adminResultMsg)
            ]
          }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      }
    ];

    if (!findDuplicateNotificationAudit(notifTable, retryKey, targetRegRow.activity_id, targetRegRow.seq_no, nextEpoch)) {
      var notifCells = buildRowCells(
        [
          logTs,
          targetRegRow.activity_id,
          targetRegRow.seq_no,
          nextEpoch,
          retryKey,
          resultType,
          httpStatusStr,
          detailMessage
        ],
        HIKING_CLUB_CONSTANTS.TABS.NOTIFICATIONS.intCols
      );
      phase3Reqs = phase3Reqs.concat(
        buildAppendRowUpdateRequests(notifTable.meta, notifTable.nextAppendRowIndex0Based, notifCells)
      );
    }

    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, phase3Reqs);
  }

  function recoverInterruptedSendingWithoutHttp(cfg, tabsMeta, regTable, targetRegRow, preEpoch) {
    var nextEpoch = preEpoch + 1;
    var writePayStatus = targetRegRow.pay_status === "取消" ? "取消" : "已繳";
    var retryKey = REGEX.UUID_V4_LOWER.test(targetRegRow.notify_retry_key)
      ? targetRegRow.notify_retry_key
      : newUuidV4Lower();
    var adminMsg = "告警：前次收款推播執行中斷，系統補償已永久鎖定 UNKNOWN_LOCKED（禁重送）";
    var notifTable = loadNotificationsTable(cfg.SPREADSHEET_ID, tabsMeta);
    var reqs = [
      {
        updateCells: {
          range: {
            sheetId: regTable.meta.sheetId,
            startRowIndex: targetRegRow.rowIndex0Based,
            endRowIndex: targetRegRow.rowIndex0Based + 1,
            startColumnIndex: 15,
            endColumnIndex: 21
          },
          rows: [{
            values: [
              textCell(writePayStatus),
              textCell("UNKNOWN_LOCKED"),
              textCell(retryKey),
              textCell(""),
              intCell(nextEpoch),
              textCell(adminMsg)
            ]
          }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      }
    ];

    if (!findDuplicateNotificationAudit(notifTable, retryKey, targetRegRow.activity_id, targetRegRow.seq_no, nextEpoch)) {
      var notifCells = buildRowCells(
        [
          nowIso(),
          targetRegRow.activity_id,
          targetRegRow.seq_no,
          nextEpoch,
          retryKey,
          "UNKNOWN_LOCKED",
          "EXEC_TERMINATED_RECOVERY",
          "Recovered interrupted SENDING claim; locked against retry"
        ],
        HIKING_CLUB_CONSTANTS.TABS.NOTIFICATIONS.intCols
      );
      reqs = reqs.concat(
        buildAppendRowUpdateRequests(notifTable.meta, notifTable.nextAppendRowIndex0Based, notifCells)
      );
    }

    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, reqs);
  }

  // =========================================================================
  // GAS-04: Command Execution (CMD-C1b) for Members (MEM-T2) & Registrations
  // =========================================================================

  function executeClaimedMemberCommand(cfg, allPropsCache, memTable, targetRow, journal) {
    var nextEpoch = journal.pre_epoch + 1;
    var ts = nowIso();

    if (journal.cmd_value !== "解除綁定" || !targetRow.snapshot) {
      var invalidMsg = !targetRow.snapshot
        ? "拒絕：未核准會員列無法執行指令 @ " + ts
        : "拒絕：不支援之 member_action 指令 @ " + ts;
      batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
        {
          updateCells: {
            range: {
              sheetId: memTable.meta.sheetId,
              startRowIndex: targetRow.rowIndex0Based,
              endRowIndex: targetRow.rowIndex0Based + 1,
              startColumnIndex: 19,
              endColumnIndex: 21
            },
            rows: [{ values: [intCell(nextEpoch), textCell(invalidMsg)] }],
            fields: "userEnteredValue,userEnteredFormat.numberFormat"
          }
        }
      ]);
      return;
    }

    var memberId = targetRow.snapshot.member_id;
    var reg = loadBindRegOrNull(allPropsCache, memberId);
    if (!reg) {
      reg = saveBindRegAtomic(allPropsCache, memberId, createInitialBindRegRecord());
    }

    // If binding 3 cols matched ACTIVE before unbind, ensure epoch_code_hash is merged first
    var wasMatchingActive = checkRowMatchesActiveRegistry(cfg, targetRow.snapshot, targetRow.cells, reg);
    if (wasMatchingActive && reg.epoch_code_hash !== "") {
      reg = saveBindRegAtomic(
        allPropsCache,
        memberId,
        prepareBindRegWithMergedConsumedHash(memberId, reg, reg.epoch_code_hash)
      );
    }

    // Step 1 of MEM-T2: Atomically set BIND_REG to REVOKED (bind_epoch += 1 if currently ACTIVE)
    if (reg.status === "ACTIVE") {
      var rev = canonicalizeBindReg(reg);
      rev.status = "REVOKED";
      rev.active_line_sub = "";
      rev.active_bound_at = "";
      rev.active_bound_ms = 0;
      rev.bind_epoch = reg.bind_epoch + 1;
      rev.epoch_code_hash = "";
      reg = saveBindRegAtomic(allPropsCache, memberId, rev);
    }

    // Step 2 of MEM-T2: Evaluate configured_bind_code (with CODE-CAS-CLEAR loop if invalid/consumed)
    var nextEffectiveCode = "";
    for (var attempt = 0; attempt < 3; attempt++) {
      var refreshed = readSheetValuesFormatted(
        cfg.SPREADSHEET_ID,
        "Members!A" + targetRow.rowNumber1Based + ":U" + targetRow.rowNumber1Based
      );
      targetRow.cells = padRowStrings(refreshed[0], 21);
      var rawCode = targetRow.cells[6];
      if (rawCode === "") {
        nextEffectiveCode = "";
        break;
      }
      var trimmed = rawCode.trim();
      var validFmt = REGEX.BIND_CODE.test(trimmed);
      var consumed = validFmt ? isHashInConsumedSet(reg, false, sha256Base64(trimmed)) : false;
      if (!validFmt || consumed) {
        var cleared = executeCodeCasClear(cfg.SPREADSHEET_ID, memTable.meta.sheetId, targetRow.rowIndex0Based, rawCode);
        if (cleared === 0) continue;
        targetRow.cells[6] = "";
        nextEffectiveCode = "";
        break;
      }
      checkMemberCodeCapacityOrThrow(reg);
      nextEffectiveCode = trimmed;
      break;
    }

    var inSha = computeMemberInputHash(targetRow.cells);
    var auditMsg = nextEffectiveCode !== ""
      ? "UNBOUND_REISSUED @ " + ts + " [in_sha=" + inSha + "]: 已解除綁定並啟用新綁定碼"
      : "UNBOUND_LOCKED @ " + ts + " [in_sha=" + inSha + "]: 已解除綁定（待配發新碼）";

    // Step 3 of MEM-T2: Single atomic Spreadsheets.batchUpdate setting (effective_bind_code, line_sub="", bound_at="", bind_sig="", cmd_epoch=pre_epoch+1, member_audit_result)
    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
      {
        updateCells: {
          range: {
            sheetId: memTable.meta.sheetId,
            startRowIndex: targetRow.rowIndex0Based,
            endRowIndex: targetRow.rowIndex0Based + 1,
            startColumnIndex: 15,
            endColumnIndex: 21
          },
          rows: [{
            values: [
              textCell(nextEffectiveCode),
              textCell(""),
              textCell(""),
              textCell(""),
              intCell(nextEpoch),
              textCell(auditMsg)
            ]
          }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      }
    ]);
  }

  function findActivitySnapshotById(actTable, activityId) {
    for (var i = 0; i < actTable.rows.length; i++) {
      var s = actTable.rows[i].snapshot;
      if (s && s.activity_id === activityId) return s;
    }
    return null;
  }

  function checkWaitlistPromotionEligibility(actTable, regTable, targetRow) {
    var snap = findActivitySnapshotById(actTable, targetRow.activity_id);
    if (!snap) {
      return { ok: false, reason: "拒絕：找不到該報名列所屬之已核准活動快照" };
    }
    var confirmed = countConfirmedForActivity(regTable.rows, targetRow.activity_id);
    if (confirmed + 1 > snap.effective_max_people) {
      return { ok: false, reason: "拒絕：正取名額已滿" };
    }
    for (var i = 0; i < regTable.rows.length; i++) {
      var r = regTable.rows[i];
      if (r.activity_id !== targetRow.activity_id) continue;
      if (r.pay_status === "候補" && r.seq_no < targetRow.seq_no) {
        return {
          ok: false,
          reason: "拒絕：須依候補序號依序遞補，前序候補放棄請先標記取消"
        };
      }
    }
    return { ok: true, reason: "" };
  }

  function writeSimpleRegCommandOutcome(cfg, regTable, targetRow, newPayStatus, nextEpoch, resultText) {
    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
      {
        updateCells: {
          range: buildSingleCellRange(regTable.meta.sheetId, targetRow.rowIndex0Based, 15),
          rows: [{ values: [textCell(newPayStatus)] }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      },
      {
        updateCells: {
          range: {
            sheetId: regTable.meta.sheetId,
            startRowIndex: targetRow.rowIndex0Based,
            endRowIndex: targetRow.rowIndex0Based + 1,
            startColumnIndex: 19,
            endColumnIndex: 21
          },
          rows: [{ values: [intCell(nextEpoch), textCell(resultText)] }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      }
    ]);
  }

  function executeClaimedRegistrationCommand(cfg, tabsMeta, actTable, regTable, targetRow, journal) {
    var cmd = journal.cmd_value;
    var preEpoch = journal.pre_epoch;
    var nextEpoch = preEpoch + 1;
    var curPay = targetRow.pay_status;
    var curNotify = targetRow.notify_state;

    if (HIKING_CLUB_CONSTANTS.ADMIN_COMMANDS.indexOf(cmd) === -1) {
      writeSimpleRegCommandOutcome(
        cfg, regTable, targetRow, curPay, nextEpoch,
        "拒絕：不支援之 admin_action 指令"
      );
      return;
    }

    // Terminal state 取消 rejects ALL restoration/payment/retry commands (REG-X7 / NTF-X2)
    if (curPay === "取消") {
      var cancelMsg = cmd === "標記取消"
        ? "略過：此紀錄已處於取消終態"
        : "拒絕：已取消紀錄為終態不得原列恢復或發送通知，請重新報名";
      writeSimpleRegCommandOutcome(cfg, regTable, targetRow, "取消", nextEpoch, cancelMsg);
      return;
    }

    if (cmd === "標記取消") {
      // REG-T8: Unidirectional terminal 取消 (if residual SENDING, converge to UNKNOWN_LOCKED in same batchUpdate)
      if (curNotify === "SENDING") {
        var retryKey = REGEX.UUID_V4_LOWER.test(targetRow.notify_retry_key)
          ? targetRow.notify_retry_key
          : newUuidV4Lower();
        var notifTable = loadNotificationsTable(cfg.SPREADSHEET_ID, tabsMeta);
        var cancelReqs = [
          {
            updateCells: {
              range: {
                sheetId: regTable.meta.sheetId,
                startRowIndex: targetRow.rowIndex0Based,
                endRowIndex: targetRow.rowIndex0Based + 1,
                startColumnIndex: 15,
                endColumnIndex: 21
              },
              rows: [{
                values: [
                  textCell("取消"),
                  textCell("UNKNOWN_LOCKED"),
                  textCell(retryKey),
                  textCell(targetRow.notified_at),
                  intCell(nextEpoch),
                  textCell("核准：已標記取消並收斂未明推播狀態為 UNKNOWN_LOCKED")
                ]
              }],
              fields: "userEnteredValue,userEnteredFormat.numberFormat"
            }
          }
        ];
        if (!findDuplicateNotificationAudit(notifTable, retryKey, targetRow.activity_id, targetRow.seq_no, nextEpoch)) {
          var notifCells = buildRowCells(
            [
              nowIso(),
              targetRow.activity_id,
              targetRow.seq_no,
              nextEpoch,
              retryKey,
              "UNKNOWN_LOCKED",
              "EXEC_TERMINATED_RECOVERY",
              "Recovered interrupted SENDING claim; locked against retry"
            ],
            HIKING_CLUB_CONSTANTS.TABS.NOTIFICATIONS.intCols
          );
          cancelReqs = cancelReqs.concat(
            buildAppendRowUpdateRequests(notifTable.meta, notifTable.nextAppendRowIndex0Based, notifCells)
          );
        }
        batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, cancelReqs);
      } else {
        writeSimpleRegCommandOutcome(
          cfg, regTable, targetRow, "取消", nextEpoch,
          "核准：已標記為取消終態（釋出名額／順位）"
        );
      }
      return;
    }

    if (cmd === "遞補正取") {
      if (curPay !== "候補") {
        writeSimpleRegCommandOutcome(
          cfg, regTable, targetRow, curPay, nextEpoch,
          "略過：僅候補狀態紀錄可執行遞補正取（REG-X8）"
        );
        return;
      }
      var elig = checkWaitlistPromotionEligibility(actTable, regTable, targetRow);
      if (!elig.ok) {
        writeSimpleRegCommandOutcome(cfg, regTable, targetRow, "候補", nextEpoch, elig.reason);
        return;
      }
      writeSimpleRegCommandOutcome(
        cfg, regTable, targetRow, "未繳", nextEpoch,
        "核准：已依候補第 1 順位遞補為正取（未繳）"
      );
      return;
    }

    if (cmd === "確認收款已繳") {
      if (curPay === "候補") {
        // REG-T7: Promote 1st waitlist directly to 已繳 + two-phase push
        var elig7 = checkWaitlistPromotionEligibility(actTable, regTable, targetRow);
        if (!elig7.ok) {
          writeSimpleRegCommandOutcome(cfg, regTable, targetRow, "候補", nextEpoch, elig7.reason);
          return;
        }
        if (curNotify !== "EMPTY" && curNotify !== "FAILED_RETRYABLE") {
          writeSimpleRegCommandOutcome(
            cfg, regTable, targetRow, "已繳", nextEpoch,
            "已確認收款已繳；通知狀態為 " + curNotify + " 禁止重送（NTF-X1）"
          );
          return;
        }
        executeTwoPhasePaymentPushInsideLock(cfg, tabsMeta, actTable, regTable, targetRow, preEpoch);
        return;
      }

      if (curPay === "未繳" || curPay === "對帳中") {
        // REG-T6 + NTF-T1
        if (curNotify !== "EMPTY" && curNotify !== "FAILED_RETRYABLE") {
          writeSimpleRegCommandOutcome(
            cfg, regTable, targetRow, "已繳", nextEpoch,
            "核准：已確認收款已繳；通知狀態為 " + curNotify + " 不重發推播"
          );
          return;
        }
        executeTwoPhasePaymentPushInsideLock(cfg, tabsMeta, actTable, regTable, targetRow, preEpoch);
        return;
      }

      if (curPay === "已繳") {
        if (curNotify === "FAILED_RETRYABLE") {
          // NTF-T5 via 確認收款已繳
          executeTwoPhasePaymentPushInsideLock(cfg, tabsMeta, actTable, regTable, targetRow, preEpoch);
          return;
        }
        writeSimpleRegCommandOutcome(
          cfg, regTable, targetRow, "已繳", nextEpoch,
          "略過：此紀錄已為已繳且通知狀態為 " + curNotify + "（禁止重複推播，INV-07）"
        );
        return;
      }
    }

    if (cmd === "重試收款通知") {
      if (curPay !== "已繳") {
        writeSimpleRegCommandOutcome(
          cfg, regTable, targetRow, curPay, nextEpoch,
          "拒絕：尚未確認收款已繳，不得發送或重試收款通知"
        );
        return;
      }
      if (curNotify !== "FAILED_RETRYABLE") {
        writeSimpleRegCommandOutcome(
          cfg, regTable, targetRow, "已繳", nextEpoch,
          "拒絕：通知狀態為 " + curNotify + "，僅明確 4xx 未投遞（FAILED_RETRYABLE）允許重試（NTF-X1）"
        );
        return;
      }
      // NTF-T5
      executeTwoPhasePaymentPushInsideLock(cfg, tabsMeta, actTable, regTable, targetRow, preEpoch);
    }
  }

  // =========================================================================
  // GAS-04: CMD-C1 Single-Cell CAS Loop & Step 0 Recovery / CMD-H1 Patrol
  // =========================================================================

  function buildMemberClaimKey(memRow) {
    if (memRow.snapshot && memRow.snapshot.member_id) {
      return "CMD_CLAIM:MEM:" + memRow.snapshot.member_id;
    }
    return "CMD_CLAIM:ROW:MEM:" + String(memRow.rowNumber1Based);
  }

  function buildRegClaimKey(regRow) {
    if (
      regRow.activity_id &&
      utf8ByteLength(regRow.activity_id) <= 32 &&
      REGEX.SAFE_ID.test(regRow.activity_id) &&
      isSafeIntInRange(regRow.seq_no, 1, 999999999)
    ) {
      return "CMD_CLAIM:REG:" + regRow.activity_id + ":" + String(regRow.seq_no);
    }
    return "CMD_CLAIM:ROW:REG:" + String(regRow.rowNumber1Based);
  }

  function locateClaimTarget(rowKey, memTable, regTable) {
    if (rowKey.indexOf("MEM:") === 0) {
      var memberId = rowKey.slice(4);
      for (var i = 0; i < memTable.rows.length; i++) {
        if (memTable.rows[i].snapshot && memTable.rows[i].snapshot.member_id === memberId) {
          return { tableType: "MEM", row: memTable.rows[i], colIdx: 7, sheetMeta: memTable.meta };
        }
      }
      return null;
    }
    if (rowKey.indexOf("REG:") === 0) {
      var rest = rowKey.slice(4);
      var colonIdx = rest.lastIndexOf(":");
      var actId = rest.slice(0, colonIdx);
      var seq = Number(rest.slice(colonIdx + 1));
      for (var j = 0; j < regTable.rows.length; j++) {
        if (regTable.rows[j].activity_id === actId && regTable.rows[j].seq_no === seq) {
          return { tableType: "REG", row: regTable.rows[j], colIdx: 14, sheetMeta: regTable.meta };
        }
      }
      return null;
    }
    if (rowKey.indexOf("ROW:MEM:") === 0) {
      var rNumM = Number(rowKey.slice(8));
      for (var m = 0; m < memTable.rows.length; m++) {
        if (memTable.rows[m].rowNumber1Based === rNumM) {
          return { tableType: "MEM", row: memTable.rows[m], colIdx: 7, sheetMeta: memTable.meta };
        }
      }
      return null;
    }
    if (rowKey.indexOf("ROW:REG:") === 0) {
      var rNumR = Number(rowKey.slice(8));
      for (var r = 0; r < regTable.rows.length; r++) {
        if (regTable.rows[r].rowNumber1Based === rNumR) {
          return { tableType: "REG", row: regTable.rows[r], colIdx: 14, sheetMeta: regTable.meta };
        }
      }
      return null;
    }
    return null;
  }

  function runStepZeroRecoveryAndSelfHeal(cfg, allPropsCache, runColdFileGc) {
    var tabsMeta = getSpreadsheetMeta(cfg.SPREADSHEET_ID);
    var casLocks = findCasLockProtectedRanges(tabsMeta);
    var claims = listCmdClaims(allPropsCache);
    var activeClaimUuids = Object.create(null);

    if (claims.length > 0) {
      var actTable0 = loadActivitiesTable(cfg.SPREADSHEET_ID, tabsMeta);
      var memTable0 = loadMembersTable(cfg.SPREADSHEET_ID, tabsMeta);
      var regTable0 = loadRegistrationsTable(cfg.SPREADSHEET_ID, tabsMeta);

      for (var i = 0; i < claims.length; i++) {
        var entry = claims[i];
        var j = entry.journal;
        var lockPrId = casLocks.byUuid[j.claim_uuid];
        var target = locateClaimTarget(entry.rowKey, memTable0, regTable0);

        if (!target) {
          deleteCmdClaim(allPropsCache, entry.key);
          if (lockPrId !== undefined) deleteProtectedRangeByIdSafe(cfg.SPREADSHEET_ID, lockPrId);
          continue;
        }

        var cellVal = target.row.cells[target.colIdx];
        var expectedToken = HIKING_CLUB_CONSTANTS.CLAIM_PREFIX + j.claim_uuid;

        if (j.state === "PRE_CAS") {
          if (lockPrId === undefined) {
            // Subcase (i): Atomic [FindReplace, AddProtectedRange] never landed
            deleteCmdClaim(allPropsCache, entry.key);
            continue;
          }
          // Subcase (ii): Has CAS_LOCK freezing the exact CAS outcome
          if (cellVal === expectedToken) {
            j.state = "CLAIMED";
            saveCmdClaim(allPropsCache, entry.key, j);
            deleteProtectedRangeByIdSafe(cfg.SPREADSHEET_ID, lockPrId);
            delete casLocks.byUuid[j.claim_uuid];
            lockPrId = undefined;
            // Fall through to CLAIMED recovery below
          } else {
            deleteCmdClaim(allPropsCache, entry.key);
            deleteProtectedRangeByIdSafe(cfg.SPREADSHEET_ID, lockPrId);
            delete casLocks.byUuid[j.claim_uuid];
            continue;
          }
        }

        if (j.state === "CLAIMED") {
          if (lockPrId !== undefined) {
            deleteProtectedRangeByIdSafe(cfg.SPREADSHEET_ID, lockPrId);
            delete casLocks.byUuid[j.claim_uuid];
          }
          if (target.row.cmd_epoch > j.pre_epoch) {
            executeCmdCasClear(cfg.SPREADSHEET_ID, target.sheetMeta.sheetId, target.row.rowIndex0Based, target.colIdx, j.claim_uuid);
            deleteCmdClaim(allPropsCache, entry.key);
          } else {
            if (target.tableType === "REG" && target.row.notify_state === "SENDING") {
              recoverInterruptedSendingWithoutHttp(cfg, tabsMeta, regTable0, target.row, j.pre_epoch);
            } else if (target.tableType === "MEM") {
              executeClaimedMemberCommand(cfg, allPropsCache, memTable0, target.row, j);
            } else {
              executeClaimedRegistrationCommand(cfg, tabsMeta, actTable0, regTable0, target.row, j);
            }
            executeCmdCasClear(cfg.SPREADSHEET_ID, target.sheetMeta.sheetId, target.row.rowIndex0Based, target.colIdx, j.claim_uuid);
            deleteCmdClaim(allPropsCache, entry.key);
            // Reload tables after recovery mutation
            memTable0 = loadMembersTable(cfg.SPREADSHEET_ID, tabsMeta);
            regTable0 = loadRegistrationsTable(cfg.SPREADSHEET_ID, tabsMeta);
          }
        }
      }
    }

    // Subcase (iv): Clean up any orphan CAS_LOCK:* protected ranges
    var remainingClaims = listCmdClaims(allPropsCache);
    for (var rc = 0; rc < remainingClaims.length; rc++) {
      activeClaimUuids[remainingClaims[rc].journal.claim_uuid] = true;
    }
    for (var cl = 0; cl < casLocks.list.length; cl++) {
      var lockItem = casLocks.list[cl];
      if (!activeClaimUuids[lockItem.uuid] && casLocks.byUuid[lockItem.uuid] !== undefined) {
        deleteProtectedRangeByIdSafe(cfg.SPREADSHEET_ID, lockItem.protectedRangeId);
      }
    }

    // Optional orphan cold-file GC inside Global Lock (CMD-H1)
    if (runColdFileGc) {
      cleanupOrphanColdFilesInsideLock(allPropsCache);
    }

    // Refresh metadata & run ACT-H1 and MEM-H1 self-healing
    tabsMeta = getSpreadsheetMeta(cfg.SPREADSHEET_ID);
    var actTable = healActivitiesMirrorColumns(cfg, tabsMeta);
    var memTable = healMembersTableInsideLock(cfg, allPropsCache, tabsMeta);
    var regTable = loadRegistrationsTable(cfg.SPREADSHEET_ID, tabsMeta);

    return {
      tabsMeta: tabsMeta,
      actTable: actTable,
      memTable: memTable,
      regTable: regTable
    };
  }

  function cleanupOrphanColdFilesInsideLock(allProps) {
    var drive = getDriveApp();
    if (!drive) return;
    var activeColdFileIdsByMember = Object.create(null);
    var memberCount = 0;
    var propKeys = Object.keys(allProps);
    for (var i = 0; i < propKeys.length; i++) {
      if (propKeys[i].indexOf("BIND_REG:") !== 0) continue;
      var memberId = propKeys[i].slice("BIND_REG:".length);
      var rec = loadBindRegOrNull(allProps, memberId);
      if (rec) {
        activeColdFileIdsByMember[memberId] = rec.cold_file_id || "";
        memberCount++;
      }
    }
    if (memberCount === 0) return;

    // Indexed server-side Drive query: NEVER call drive.getFiles() across owner's entire Google Drive!
    var iter = null;
    try {
      if (typeof drive.searchFiles === "function") {
        iter = drive.searchFiles("title contains 'member-consumed-' and trashed = false");
      } else if (typeof drive.getFiles === "function") {
        iter = drive.getFiles();
      }
    } catch (_e) {
      return;
    }
    var scanned = 0;
    while (iter && typeof iter.hasNext === "function" && iter.hasNext() && scanned < 200) {
      scanned++;
      var f = iter.next();
      var name = String(f.getName());
      var m = /^member-consumed-(.+)-v([1-9][0-9]*)\.json$/.exec(name);
      if (!m) continue;
      var mId = m[1];
      var fid = String(f.getId());
      if (
        Object.prototype.hasOwnProperty.call(activeColdFileIdsByMember, mId) &&
        activeColdFileIdsByMember[mId] !== fid
      ) {
        try {
          f.setTrashed(true);
        } catch (_trashErr) {
          // non-fatal GC skip
        }
      }
    }
  }

  function consumeSingleCellCommandLoop(cfg, allPropsCache, tabsMeta, tableType, rowIndex0Based) {
    var ownerEmail = getEffectiveOwnerEmailSafe();
    var colIdx = tableType === "MEM" ? 7 : 14;
    var tabTitle = tableType === "MEM" ? "Members" : "Registrations";

    for (var iter = 0; iter < 10; iter++) {
      // Pre-admission guard: MAX_INFLIGHT_CLAIMS < 50
      if (listCmdClaims(allPropsCache).length >= HIKING_CLUB_CONSTANTS.MAX_INFLIGHT_CLAIMS) {
        return;
      }

      var memTable = tableType === "MEM" ? loadMembersTable(cfg.SPREADSHEET_ID, tabsMeta) : null;
      var regTable = loadRegistrationsTable(cfg.SPREADSHEET_ID, tabsMeta);
      var actTable = tableType === "REG" ? loadActivitiesTable(cfg.SPREADSHEET_ID, tabsMeta) : null;

      var targetRow = null;
      var rowsToSearch = tableType === "MEM" ? memTable.rows : regTable.rows;
      for (var i = 0; i < rowsToSearch.length; i++) {
        if (rowsToSearch[i].rowIndex0Based === rowIndex0Based) {
          targetRow = rowsToSearch[i];
          break;
        }
      }
      if (!targetRow) return;

      var rawCellCmd = targetRow.cells[colIdx];
      if (rawCellCmd === "" || rawCellCmd.indexOf(HIKING_CLUB_CONSTANTS.CLAIM_PREFIX) === 0) {
        return;
      }

      var allowedList = tableType === "MEM"
        ? HIKING_CLUB_CONSTANTS.MEMBER_COMMANDS
        : HIKING_CLUB_CONSTANTS.ADMIN_COMMANDS;
      var normalizedCmd = allowedList.indexOf(rawCellCmd) !== -1 ? rawCellCmd : "__INVALID__";
      var claimKey = tableType === "MEM" ? buildMemberClaimKey(targetRow) : buildRegClaimKey(targetRow);
      var claimUuid = newUuidV4Lower();
      var claimToken = HIKING_CLUB_CONSTANTS.CLAIM_PREFIX + claimUuid;
      var lockDesc = HIKING_CLUB_CONSTANTS.CAS_LOCK_PREFIX + claimUuid;
      var sheetMeta = tabsMeta[tabTitle];

      var journal = {
        claim_uuid: claimUuid,
        cmd_value: normalizedCmd,
        pre_epoch: targetRow.cmd_epoch,
        state: "PRE_CAS"
      };

      // CMD-C1a Step 1: Persist PRE_CAS journal in ScriptProperties
      saveCmdClaim(allPropsCache, claimKey, journal);

      // CMD-C1a Step 2: Single atomic Spreadsheets.batchUpdate [FindReplaceRequest, AddProtectedRangeRequest("CAS_LOCK")]
      var casRange = buildSingleCellRange(sheetMeta.sheetId, rowIndex0Based, colIdx);
      var casRes = batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
        {
          findReplace: {
            find: rawCellCmd,
            replacement: claimToken,
            matchCase: true,
            matchEntireCell: true,
            searchByRegex: false,
            includeFormulas: false,
            range: casRange
          }
        },
        {
          addProtectedRange: {
            protectedRange: {
              range: casRange,
              description: lockDesc,
              warningOnly: false,
              editors: { domainUsersCanEdit: false, users: [ownerEmail] }
            }
          }
        }
      ]);

      var replies = (casRes && Array.isArray(casRes.replies)) ? casRes.replies : [];
      var changed = extractFindReplaceChanged(replies[0]);
      var addedPrId =
        replies[1] &&
        replies[1].addProtectedRange &&
        replies[1].addProtectedRange.protectedRange
          ? replies[1].addProtectedRange.protectedRange.protectedRangeId
          : undefined;

      if (changed === 0) {
        // Strictly delete PRE_CAS FIRST, then release CAS_LOCK, and loop to claim the new value
        deleteCmdClaim(allPropsCache, claimKey);
        deleteProtectedRangeByIdSafe(cfg.SPREADSHEET_ID, addedPrId);
        continue;
      }

      // Strictly persist CLAIMED FIRST, then release CAS_LOCK
      journal.state = "CLAIMED";
      saveCmdClaim(allPropsCache, claimKey, journal);
      deleteProtectedRangeByIdSafe(cfg.SPREADSHEET_ID, addedPrId);

      // CMD-C1b: Execute business transition with atomic cmd_epoch = pre_epoch + 1
      if (tableType === "MEM") {
        executeClaimedMemberCommand(cfg, allPropsCache, memTable, targetRow, journal);
      } else {
        executeClaimedRegistrationCommand(cfg, tabsMeta, actTable, regTable, targetRow, journal);
      }

      // CMD-C1c: Unique-token CAS-CLEAR & delete CMD_CLAIM
      var clearChanged = executeCmdCasClear(cfg.SPREADSHEET_ID, sheetMeta.sheetId, rowIndex0Based, colIdx, claimUuid);
      deleteCmdClaim(allPropsCache, claimKey);

      if (clearChanged === 1) {
        return;
      }
      // If clearChanged === 0, officer edited a new command while in-flight; loop in same lock to claim it!
    }
  }

  function ensureBlankBufferRowsInsideLock(cfg, tabsMeta) {
    var actTable = loadActivitiesTable(cfg.SPREADSHEET_ID, tabsMeta);
    var memTable = loadMembersTable(cfg.SPREADSHEET_ID, tabsMeta);
    var reqs = [];
    var actBlank = actTable.meta.rowCount - 1 - actTable.rawRowSpan;
    if (actBlank < HIKING_CLUB_CONSTANTS.MIN_BLANK_BUFFER_ROWS) {
      reqs.push({
        appendDimension: {
          sheetId: actTable.meta.sheetId,
          dimension: "ROWS",
          length: HIKING_CLUB_CONSTANTS.EXPAND_BUFFER_ROWS_CHUNK
        }
      });
    }
    var memBlank = memTable.meta.rowCount - 1 - memTable.rawRowSpan;
    if (memBlank < HIKING_CLUB_CONSTANTS.MIN_BLANK_BUFFER_ROWS) {
      reqs.push({
        appendDimension: {
          sheetId: memTable.meta.sheetId,
          dimension: "ROWS",
          length: HIKING_CLUB_CONSTANTS.EXPAND_BUFFER_ROWS_CHUNK
        }
      });
    }
    if (reqs.length > 0) {
      batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, reqs);
    }
  }

  function getCanonicalHardProtectionSpecs() {
    var P = HIKING_CLUB_CONSTANTS.PROT_PREFIX;
    return [
      {
        description: P + "Activities_Header",
        tabTitle: "Activities",
        isWholeSheet: false,
        startRow0: 0,
        endRow0: 1,
        startCol0: 0,
        endCol0: 22
      },
      {
        description: P + "Activities_Authority_K_V",
        tabTitle: "Activities",
        isWholeSheet: false,
        startRow0: 1,
        endRow0: null,
        startCol0: 10,
        endCol0: 22
      },
      {
        description: P + "Members_Header",
        tabTitle: "Members",
        isWholeSheet: false,
        startRow0: 0,
        endRow0: 1,
        startCol0: 0,
        endCol0: 21
      },
      {
        description: P + "Members_Authority_I_U",
        tabTitle: "Members",
        isWholeSheet: false,
        startRow0: 1,
        endRow0: null,
        startCol0: 8,
        endCol0: 21
      },
      {
        description: P + "Registrations_Header",
        tabTitle: "Registrations",
        isWholeSheet: false,
        startRow0: 0,
        endRow0: 1,
        startCol0: 0,
        endCol0: 21
      },
      {
        description: P + "Registrations_Authority_A_N",
        tabTitle: "Registrations",
        isWholeSheet: false,
        startRow0: 1,
        endRow0: null,
        startCol0: 0,
        endCol0: 14
      },
      {
        description: P + "Registrations_Authority_P_U",
        tabTitle: "Registrations",
        isWholeSheet: false,
        startRow0: 1,
        endRow0: null,
        startCol0: 15,
        endCol0: 21
      },
      {
        description: P + "Notifications_WholeSheet",
        tabTitle: "Notifications",
        isWholeSheet: true,
        startRow0: null,
        endRow0: null,
        startCol0: null,
        endCol0: null
      }
    ];
  }

  function matchesSheetsApiRangeCoordinate(pr, meta, spec) {
    if (!pr || !pr.range || !meta) return false;
    var rng = pr.range;
    if (rng.sheetId !== undefined && rng.sheetId !== meta.sheetId) return false;
    if (Array.isArray(pr.unprotectedRanges) && pr.unprotectedRanges.length > 0) return false;
    if (spec.isWholeSheet) {
      var srOk = rng.startRowIndex === undefined || rng.startRowIndex === 0;
      var erOk = rng.endRowIndex === undefined || rng.endRowIndex >= meta.rowCount;
      var scOk = rng.startColumnIndex === undefined || rng.startColumnIndex === 0;
      var ecOk = rng.endColumnIndex === undefined || rng.endColumnIndex >= meta.columnCount;
      return srOk && erOk && scOk && ecOk;
    }
    var actualSr = rng.startRowIndex === undefined ? 0 : rng.startRowIndex;
    var actualSc = rng.startColumnIndex === undefined ? 0 : rng.startColumnIndex;
    if (actualSr !== spec.startRow0 || actualSc !== spec.startCol0) return false;
    if (rng.endColumnIndex !== spec.endCol0) return false;
    if (spec.endRow0 !== null) {
      if (rng.endRowIndex !== spec.endRow0) return false;
    } else {
      if (rng.endRowIndex !== undefined && rng.endRowIndex < meta.rowCount) return false;
    }
    return true;
  }

  function needsHardProtectionHeal(tabsMeta, ownerEmail) {
    var lowerOwner = String(ownerEmail || "").toLowerCase();
    if (lowerOwner.indexOf("@") === -1) return true;
    var specs = getCanonicalHardProtectionSpecs();
    var specByDesc = Object.create(null);
    var matchedCounts = Object.create(null);
    for (var s = 0; s < specs.length; s++) {
      Object.defineProperty(specByDesc, specs[s].description, {
        value: specs[s],
        enumerable: true,
        configurable: true,
        writable: true
      });
      Object.defineProperty(matchedCounts, specs[s].description, {
        value: 0,
        enumerable: true,
        configurable: true,
        writable: true
      });
    }
    var tabNames = [
      HIKING_CLUB_CONSTANTS.TABS.ACTIVITIES.title,
      HIKING_CLUB_CONSTANTS.TABS.MEMBERS.title,
      HIKING_CLUB_CONSTANTS.TABS.REGISTRATIONS.title,
      HIKING_CLUB_CONSTANTS.TABS.NOTIFICATIONS.title
    ];
    var totalPrefixed = 0;
    for (var t = 0; t < tabNames.length; t++) {
      var tTitle = tabNames[t];
      var meta = tabsMeta[tTitle];
      if (!meta || !Array.isArray(meta.protectedRanges)) return true;
      for (var i = 0; i < meta.protectedRanges.length; i++) {
        var pr = meta.protectedRanges[i];
        if (!pr || typeof pr.description !== "string" || pr.description.indexOf(HIKING_CLUB_CONSTANTS.PROT_PREFIX) !== 0) {
          continue;
        }
        totalPrefixed++;
        var spec = specByDesc[pr.description];
        if (!spec || spec.tabTitle !== tTitle) return true;
        if (!matchesSheetsApiRangeCoordinate(pr, meta, spec)) return true;
        if (pr.warningOnly === true) return true;
        if (pr.editors && pr.editors.domainUsersCanEdit === true) return true;
        var users = (pr.editors && Array.isArray(pr.editors.users)) ? pr.editors.users : [];
        for (var u = 0; u < users.length; u++) {
          if (String(users[u] || "").toLowerCase() !== lowerOwner) {
            return true;
          }
        }
        matchedCounts[spec.description] = matchedCounts[spec.description] + 1;
      }
    }
    if (totalPrefixed !== specs.length) return true;
    for (var k = 0; k < specs.length; k++) {
      if (matchedCounts[specs[k].description] !== 1) return true;
    }
    return false;
  }

  function matchesNativeProtectionCoordinate(p, isSheetType, sheetName, sheetMaxRows, sheetMaxCols, spec) {
    if (spec.tabTitle !== sheetName) return false;
    if (spec.isWholeSheet) {
      if (!isSheetType) return false;
      if (typeof p.getUnprotectedRanges !== "function") return false;
      var unprot = p.getUnprotectedRanges();
      if (!Array.isArray(unprot) || unprot.length !== 0) return false;
      return true;
    }
    if (isSheetType) return false;
    if (typeof p.getRange !== "function") return false;
    var rng = p.getRange();
    if (
      !rng ||
      typeof rng.getRow !== "function" ||
      typeof rng.getLastRow !== "function" ||
      typeof rng.getColumn !== "function" ||
      typeof rng.getLastColumn !== "function" ||
      typeof rng.getSheet !== "function"
    ) {
      return false;
    }
    var rngSheet = rng.getSheet();
    if (!rngSheet || typeof rngSheet.getName !== "function" || rngSheet.getName() !== spec.tabTitle) {
      return false;
    }
    if (rng.getRow() !== spec.startRow0 + 1) return false;
    if (rng.getColumn() !== spec.startCol0 + 1) return false;
    if (rng.getLastColumn() !== spec.endCol0) return false;
    if (spec.endRow0 !== null) {
      if (rng.getLastRow() !== spec.endRow0) return false;
    } else {
      if (rng.getLastRow() < sheetMaxRows) return false;
    }
    return true;
  }

  function maskEmailForDiagnosticTrace(rawEmail) {
    var s = String(rawEmail || "").trim();
    var atIdx = s.indexOf("@");
    if (atIdx <= 0) return "<invalid_email>";
    var local = s.slice(0, atIdx);
    var dom = s.slice(atIdx);
    if (local.length <= 3) return local.charAt(0) + "***" + dom;
    return local.charAt(0) + "***" + local.slice(local.length - 2) + dom;
  }

  function snapshotNativeHardProtections(ssObj, sa, tabTitles, lowerOwner) {
    var snap = [];
    for (var ti = 0; ti < tabTitles.length; ti++) {
      var tTitle = tabTitles[ti];
      var shObj = ssObj.getSheetByName(tTitle);
      if (!shObj || typeof shObj.getProtections !== "function") continue;
      var maxRows = typeof shObj.getMaxRows === "function" ? shObj.getMaxRows() : 0;
      var maxCols = typeof shObj.getMaxColumns === "function" ? shObj.getMaxColumns() : 0;
      var pTypes = [
        { typeVal: sa.ProtectionType.RANGE, label: "RANGE", isSheet: false },
        { typeVal: sa.ProtectionType.SHEET, label: "SHEET", isSheet: true }
      ];
      for (var pt = 0; pt < pTypes.length; pt++) {
        var prots = shObj.getProtections(pTypes[pt].typeVal) || [];
        for (var pi = 0; pi < prots.length; pi++) {
          var p = prots[pi];
          var desc = (p && typeof p.getDescription === "function") ? p.getDescription() : "";
          if (typeof desc !== "string" || desc.indexOf(HIKING_CLUB_CONSTANTS.PROT_PREFIX) !== 0) continue;
          var unprotCount = 0;
          if (pTypes[pt].isSheet && typeof p.getUnprotectedRanges === "function") {
            var uArr = p.getUnprotectedRanges();
            unprotCount = Array.isArray(uArr) ? uArr.length : -1;
          }
          var rangeInfo = null;
          if (!pTypes[pt].isSheet && typeof p.getRange === "function") {
            var rng = p.getRange();
            if (rng && typeof rng.getRow === "function") {
              rangeInfo = {
                rowStart1Based: rng.getRow(),
                rowEnd1Based: rng.getLastRow(),
                colStart1Based: rng.getColumn(),
                colEnd1Based: rng.getLastColumn(),
                sheetMaxRows: maxRows,
                sheetMaxCols: maxCols
              };
            }
          } else {
            rangeInfo = { wholeSheet: true, sheetMaxRows: maxRows, sheetMaxCols: maxCols };
          }
          var eds = (typeof p.getEditors === "function" && Array.isArray(p.getEditors())) ? p.getEditors() : [];
          var maskedEds = [];
          var nonOwnerCount = 0;
          for (var ei = 0; ei < eds.length; ei++) {
            var em = typeof eds[ei].getEmail === "function" ? eds[ei].getEmail() : String(eds[ei] || "");
            if (em) {
              maskedEds.push(maskEmailForDiagnosticTrace(em));
              if (em.toLowerCase() !== lowerOwner) nonOwnerCount++;
            }
          }
          snap.push({
            description: desc,
            tabTitle: tTitle,
            protectionType: pTypes[pt].label,
            range: rangeInfo,
            unprotectedRangesCount: unprotCount,
            warningOnly: typeof p.isWarningOnly === "function" ? Boolean(p.isWarningOnly()) : null,
            canDomainEdit: typeof p.canDomainEdit === "function" ? Boolean(p.canDomainEdit()) : null,
            editorsMasked: maskedEds,
            nonOwnerEditorCount: nonOwnerCount
          });
        }
      }
    }
    return snap;
  }

  function snapshotSheetsApiHardProtections(metaObj, tabTitles, lowerOwner) {
    var snap = [];
    for (var ti = 0; ti < tabTitles.length; ti++) {
      var tTitle = tabTitles[ti];
      var tMeta = metaObj[tTitle];
      if (!tMeta) continue;
      var prs = tMeta.protectedRanges || [];
      for (var ri = 0; ri < prs.length; ri++) {
        var pr = prs[ri];
        if (!pr || typeof pr.description !== "string" || pr.description.indexOf(HIKING_CLUB_CONSTANTS.PROT_PREFIX) !== 0) continue;
        var uList = (pr.editors && Array.isArray(pr.editors.users)) ? pr.editors.users : [];
        var maskedEds = [];
        var nonOwnerCount = 0;
        for (var ui = 0; ui < uList.length; ui++) {
          var em = String(uList[ui] || "");
          if (em) {
            maskedEds.push(maskEmailForDiagnosticTrace(em));
            if (em.toLowerCase() !== lowerOwner) nonOwnerCount++;
          }
        }
        var unprot = Array.isArray(pr.unprotectedRanges) ? pr.unprotectedRanges.length : 0;
        snap.push({
          protectedRangeId: pr.protectedRangeId !== undefined ? pr.protectedRangeId : null,
          description: pr.description,
          tabTitle: tTitle,
          sheetId: tMeta.sheetId,
          range0Based: pr.range || null,
          unprotectedRangesCount: unprot,
          warningOnly: Boolean(pr.warningOnly),
          domainUsersCanEdit: Boolean(pr.editors && pr.editors.domainUsersCanEdit),
          editorsMasked: maskedEds,
          nonOwnerEditorCount: nonOwnerCount
        });
      }
    }
    return snap;
  }

  function writeOptionalPrivatePatrolTraceBestEffort(spreadsheetId, traceObj) {
    try {
      var drive = getDriveApp();
      if (!drive || typeof drive.getFilesByName !== "function") return;
      var traceName = "hiking-club-patrol-trace-" + spreadsheetId + ".json";
      var iter = drive.getFilesByName(traceName);
      if (!iter || typeof iter.hasNext !== "function" || !iter.hasNext()) return;
      var traceFile = iter.next();
      if (!traceFile || typeof traceFile.setContent !== "function") return;
      if (drive.Access && drive.Permission && typeof traceFile.setSharing === "function") {
        traceFile.setSharing(drive.Access.PRIVATE, drive.Permission.NONE);
      }
      traceFile.setContent(JSON.stringify(traceObj, null, 2));
    } catch (_traceErr) {
      // Optional owner-private diagnostic sink: never disrupt business patrol if absent or unavailable
    }
  }

  function enforceOwnerOnlyHardProtectionsOrThrow(spreadsheetId, ownerEmail) {
    var lowerOwner = String(ownerEmail || "").toLowerCase();
    if (lowerOwner.indexOf("@") === -1) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "無法識別有效擁有者信箱以鎖定硬保護範圍。");
    }
    var sa = getSpreadsheetApp();
    if (
      !sa ||
      typeof sa.openById !== "function" ||
      !sa.ProtectionType ||
      !sa.ProtectionType.RANGE ||
      !sa.ProtectionType.SHEET
    ) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "SpreadsheetApp 原生 Protection 服務不可用，中止硬保護鎖定。");
    }
    var ssObj = sa.openById(spreadsheetId);
    if (!ssObj || typeof ssObj.getSheetByName !== "function") {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "SpreadsheetApp.openById 未提供 getSheetByName，中止硬保護鎖定。");
    }

    var specs = getCanonicalHardProtectionSpecs();
    var specByDesc = Object.create(null);
    var nativeMatched = Object.create(null);
    for (var si = 0; si < specs.length; si++) {
      Object.defineProperty(specByDesc, specs[si].description, {
        value: specs[si],
        enumerable: true,
        configurable: true,
        writable: true
      });
      Object.defineProperty(nativeMatched, specs[si].description, {
        value: 0,
        enumerable: true,
        configurable: true,
        writable: true
      });
    }

    var preMeta = getSpreadsheetMeta(spreadsheetId);
    var tabTitles = [
      HIKING_CLUB_CONSTANTS.TABS.ACTIVITIES.title,
      HIKING_CLUB_CONSTANTS.TABS.MEMBERS.title,
      HIKING_CLUB_CONSTANTS.TABS.REGISTRATIONS.title,
      HIKING_CLUB_CONSTANTS.TABS.NOTIFICATIONS.title
    ];
    var beforeNativeSnap = snapshotNativeHardProtections(ssObj, sa, tabTitles, lowerOwner);
    var beforeSheetsSnap = snapshotSheetsApiHardProtections(preMeta, tabTitles, lowerOwner);
    var totalNativePrefixed = 0;

    for (var ti = 0; ti < tabTitles.length; ti++) {
      var tTitle = tabTitles[ti];
      var tMeta = preMeta[tTitle];
      if (!tMeta) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "缺少必要分頁以驗證硬保護範圍：" + tTitle);
      }
      var shObj = ssObj.getSheetByName(tTitle);
      if (
        !shObj ||
        typeof shObj.getProtections !== "function" ||
        typeof shObj.getMaxRows !== "function" ||
        typeof shObj.getMaxColumns !== "function"
      ) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "分頁物件缺少原生 getProtections 或維度方法：" + tTitle);
      }
      var maxRows = shObj.getMaxRows();
      var maxCols = shObj.getMaxColumns();
      var pTypes = [
        { typeVal: sa.ProtectionType.RANGE, isSheet: false },
        { typeVal: sa.ProtectionType.SHEET, isSheet: true }
      ];

      for (var pt = 0; pt < pTypes.length; pt++) {
        var prots = shObj.getProtections(pTypes[pt].typeVal);
        if (!Array.isArray(prots)) {
          throw new AppError("STORAGE_OR_INTERNAL_ERROR", "getProtections 回傳格式異常，中止硬保護鎖定。");
        }
        for (var pi = 0; pi < prots.length; pi++) {
          var p = prots[pi];
          var desc = (p && typeof p.getDescription === "function") ? p.getDescription() : null;
          if (typeof desc !== "string" || desc.indexOf(HIKING_CLUB_CONSTANTS.PROT_PREFIX) !== 0) {
            continue;
          }
          totalNativePrefixed++;
          var spec = specByDesc[desc];
          if (!spec) {
            throw new AppError("STORAGE_OR_INTERNAL_ERROR", "偵測到未知之硬保護規則名稱：" + desc);
          }
          if (
            typeof p.setWarningOnly !== "function" ||
            typeof p.isWarningOnly !== "function" ||
            typeof p.addEditor !== "function" ||
            typeof p.getEditors !== "function" ||
            typeof p.removeEditors !== "function" ||
            typeof p.canDomainEdit !== "function" ||
            typeof p.setDomainEdit !== "function"
          ) {
            throw new AppError("STORAGE_OR_INTERNAL_ERROR", "原生 Protection 物件缺少必要權限鎖定方法，中止作業。");
          }
          if (!matchesNativeProtectionCoordinate(p, pTypes[pt].isSheet, tTitle, maxRows, maxCols, spec)) {
            throw new AppError("STORAGE_OR_INTERNAL_ERROR", "硬保護規則分頁或座標與 Gate 5 規格不符：" + desc);
          }
          p.setWarningOnly(false);
          if (p.isWarningOnly()) {
            throw new AppError("STORAGE_OR_INTERNAL_ERROR", "硬保護規則仍處於 warningOnly 模式：" + desc);
          }
          p.addEditor(ownerEmail);
          var curEds = p.getEditors();
          if (!Array.isArray(curEds)) {
            throw new AppError("STORAGE_OR_INTERNAL_ERROR", "Protection.getEditors 回傳格式異常，中止作業。");
          }
          p.removeEditors(curEds);
          if (p.canDomainEdit()) {
            p.setDomainEdit(false);
          }
          if (p.canDomainEdit()) {
            throw new AppError("STORAGE_OR_INTERNAL_ERROR", "無法關閉網域層級編輯權限（canDomainEdit），中止作業。");
          }
          var afterEds = p.getEditors();
          if (!Array.isArray(afterEds)) {
            throw new AppError("STORAGE_OR_INTERNAL_ERROR", "後置 Protection.getEditors 回傳異常，中止作業。");
          }
          for (var ae = 0; ae < afterEds.length; ae++) {
            var aEm = typeof afterEds[ae].getEmail === "function" ? afterEds[ae].getEmail() : String(afterEds[ae] || "");
            if (!aEm || aEm.toLowerCase() !== lowerOwner) {
              throw new AppError("STORAGE_OR_INTERNAL_ERROR", "硬保護範圍仍殘留非擁有者編輯權限，中止作業。");
            }
          }
          nativeMatched[desc] = nativeMatched[desc] + 1;
        }
      }
    }

    if (totalNativePrefixed !== specs.length) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "原生硬保護規則總數不符（預期唯一 8 組，實得 " + totalNativePrefixed + " 組）。");
    }
    for (var vi = 0; vi < specs.length; vi++) {
      if (nativeMatched[specs[vi].description] !== 1) {
        throw new AppError("STORAGE_OR_INTERNAL_ERROR", "缺少或重複必要之硬保護範圍：" + specs[vi].description);
      }
    }

    var metaCheck = getSpreadsheetMeta(spreadsheetId);
    var fixReqs = [];
    var tNames = Object.keys(metaCheck);
    for (var ti = 0; ti < tNames.length; ti++) {
      var prs = metaCheck[tNames[ti]].protectedRanges || [];
      for (var ri = 0; ri < prs.length; ri++) {
        var pr = prs[ri];
        if (!pr || typeof pr.description !== "string" || pr.description.indexOf(HIKING_CLUB_CONSTANTS.PROT_PREFIX) !== 0) {
          continue;
        }
        var uList = (pr.editors && Array.isArray(pr.editors.users)) ? pr.editors.users : [];
        var hasForeign = false;
        for (var ui = 0; ui < uList.length; ui++) {
          if (String(uList[ui] || "").toLowerCase() !== lowerOwner) {
            hasForeign = true;
            break;
          }
        }
        if (pr.warningOnly === true || (pr.editors && pr.editors.domainUsersCanEdit === true) || hasForeign) {
          fixReqs.push({
            updateProtectedRange: {
              protectedRange: {
                protectedRangeId: pr.protectedRangeId,
                warningOnly: false,
                editors: { domainUsersCanEdit: false, users: [ownerEmail] }
              },
              fields: "warningOnly,editors"
            }
          });
        }
      }
    }
    if (fixReqs.length > 0) {
      batchUpdateSpreadsheet(spreadsheetId, fixReqs);
    }

    var postMeta = getSpreadsheetMeta(spreadsheetId);
    if (needsHardProtectionHeal(postMeta, ownerEmail)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "硬保護範圍後置權限查驗未通過（非僅擁有者可寫），中止作業。");
    }
    var afterNativeSnap = snapshotNativeHardProtections(ssObj, sa, tabTitles, lowerOwner);
    var afterSheetsSnap = snapshotSheetsApiHardProtections(postMeta, tabTitles, lowerOwner);
    return {
      ownerEmailMasked: maskEmailForDiagnosticTrace(ownerEmail),
      uniqueRulesVerified: specs.length,
      sheetsApiFixRequestsCount: fixReqs.length,
      postCheckNeedsHeal: false,
      beforeNativeProtections: beforeNativeSnap,
      beforeSheetsApiProtectedRanges: beforeSheetsSnap,
      afterNativeProtections: afterNativeSnap,
      afterSheetsApiProtectedRanges: afterSheetsSnap
    };
  }

  function runFullPatrolInsideLock(cfg, allPropsCache, isCompensationTick) {
    var patrolStartedAt = nowIso();
    var state = runStepZeroRecoveryAndSelfHeal(cfg, allPropsCache, Boolean(isCompensationTick));
    var tabsMeta = state.tabsMeta;
    var ownerEmail = getEffectiveOwnerEmailSafe();
    var needsHealBefore = needsHardProtectionHeal(tabsMeta, ownerEmail);
    var hardProtectionAudit = null;
    if (isCompensationTick || needsHealBefore) {
      hardProtectionAudit = enforceOwnerOnlyHardProtectionsOrThrow(cfg.SPREADSHEET_ID, ownerEmail);
    }

    // 1. Audit any un-audited configured_* rows on TAB-01 Activities
    var actTable = state.actTable;
    var regTable = state.regTable;
    for (var a = 0; a < actTable.rows.length; a++) {
      var ar = actTable.rows[a];
      var actInSha = computeActivityInputHash(ar);
      if (extractInShaFromAuditText(ar.cells[21]) !== actInSha) {
        auditActivityRowInsideLock(cfg, actTable, regTable.rows, ar);
        actTable = loadActivitiesTable(cfg.SPREADSHEET_ID, tabsMeta);
      }
    }

    // 2. Audit any un-audited configured_* rows on TAB-02 Members, then consume any pending member_action
    var memTable = loadMembersTable(cfg.SPREADSHEET_ID, tabsMeta);
    for (var m = 0; m < memTable.rows.length; m++) {
      var mr = memTable.rows[m];
      var memInSha = computeMemberInputHash(mr.cells);
      if (extractInShaFromAuditText(mr.cells[20]) !== memInSha) {
        auditMemberRowInsideLock(cfg, allPropsCache, memTable, mr);
        memTable = loadMembersTable(cfg.SPREADSHEET_ID, tabsMeta);
      }
    }
    memTable = loadMembersTable(cfg.SPREADSHEET_ID, tabsMeta);
    for (var mc = 0; mc < memTable.rows.length; mc++) {
      var mRow = memTable.rows[mc];
      if (mRow.cells[7] !== "" && mRow.cells[7].indexOf(HIKING_CLUB_CONSTANTS.CLAIM_PREFIX) !== 0) {
        consumeSingleCellCommandLoop(cfg, allPropsCache, tabsMeta, "MEM", mRow.rowIndex0Based);
      }
    }

    // 3. Consume any pending admin_action on TAB-03 Registrations
    regTable = loadRegistrationsTable(cfg.SPREADSHEET_ID, tabsMeta);
    for (var rc = 0; rc < regTable.rows.length; rc++) {
      var rRow = regTable.rows[rc];
      if (rRow.cells[14] !== "" && rRow.cells[14].indexOf(HIKING_CLUB_CONSTANTS.CLAIM_PREFIX) !== 0) {
        consumeSingleCellCommandLoop(cfg, allPropsCache, tabsMeta, "REG", rRow.rowIndex0Based);
      }
    }

    // 4. Maintain >= 100 blank buffer rows on Activities & Members
    if (isCompensationTick) {
      ensureBlankBufferRowsInsideLock(cfg, tabsMeta);
    }

    if (hardProtectionAudit !== null) {
      writeOptionalPrivatePatrolTraceBestEffort(cfg.SPREADSHEET_ID, {
        patrolStartedAtUtc: patrolStartedAt,
        patrolCompletedAtUtc: nowIso(),
        acquiredGlobalLock: true,
        scriptPropertiesLoaded: true,
        appBuildVersion: cfg.APP_BUILD_VERSION,
        spreadsheetId: cfg.SPREADSHEET_ID,
        triggerEntrypoint: isCompensationTick ? "onCompensationTick" : "onSpreadsheetEditInstalled",
        isCompensationTick: Boolean(isCompensationTick),
        needsHardProtectionHealBefore: Boolean(needsHealBefore),
        enteredHardProtectionPatrol: true,
        patrolStepsCompleted: [
          "step0_recovery_and_self_heal",
          "enforce_8_canonical_hard_protections",
          "audit_activities_table",
          "audit_members_table_and_commands",
          "consume_registrations_commands",
          isCompensationTick ? "ensure_blank_buffer_rows" : "skip_buffer_rows_on_edit"
        ],
        hardProtectionAudit: hardProtectionAudit
      });
    }
  }

  function withGlobalScriptLock(onTimeoutThrow, fn) {
    var lock = getLockService().getScriptLock();
    var acquired = false;
    try {
      // GAS Lock.waitLock(ms) returns void (undefined) on success and throws on timeout
      var waitRes = lock.waitLock(HIKING_CLUB_CONSTANTS.LOCK_WAIT_MS);
      acquired = waitRes !== false;
    } catch (_lockErr) {
      acquired = false;
    }
    if (!acquired) {
      if (onTimeoutThrow) {
        throw new AppError("LOCK_TIMEOUT_BUSY", "系統目前忙線處理中，請稍候數秒再重試。");
      }
      return null;
    }
    try {
      return fn();
    } finally {
      try {
        lock.releaseLock();
      } catch (_relErr) {
        // ignore release error
      }
    }
  }

  // =========================================================================
  // GAS-07 & GAS-05/06: Five Core API Business Actions (Inside Global Lock)
  // =========================================================================

  function computeActivityParticipantsAndStats(regRows, activityId) {
    var actRegs = [];
    var confirmedCount = 0;
    var waitlistCount = 0;
    var meatCount = 0;
    var vegCount = 0;

    for (var i = 0; i < regRows.length; i++) {
      var r = regRows[i];
      if (r.activity_id !== activityId) continue;
      actRegs.push(r);
      if (r.pay_status === "未繳" || r.pay_status === "對帳中" || r.pay_status === "已繳") {
        confirmedCount++;
        if (r.meal === "葷") meatCount++;
        else if (r.meal === "素") vegCount++;
      } else if (r.pay_status === "候補") {
        waitlistCount++;
      }
    }

    actRegs.sort(function (a, b) {
      return a.seq_no - b.seq_no;
    });

    return {
      sortedRows: actRegs,
      stats: {
        confirmed_count: confirmedCount,
        waitlist_count: waitlistCount,
        confirmed_meat_count: meatCount,
        confirmed_veg_count: vegCount
      }
    };
  }

  function handlePublicQueryInsideLock(cfg, allPropsCache) {
    var state = runStepZeroRecoveryAndSelfHeal(cfg, allPropsCache, false);
    var currentAct = selectCurrentActivityOrThrow(state.actTable);
    var agg = computeActivityParticipantsAndStats(state.regTable.rows, currentAct.activity_id);
    return {
      payload: {
        status: "success",
        backend_version: cfg.APP_BUILD_VERSION,
        activity: projectActivityPublic(currentAct),
        stats: projectStats(agg.stats),
        participants: projectPublicParticipants(agg.sortedRows)
      },
      meta: {}
    };
  }

  function handleMeQueryInsideLock(cfg, allPropsCache, callerSub) {
    var state = runStepZeroRecoveryAndSelfHeal(cfg, allPropsCache, false);
    var currentAct = selectCurrentActivityOrThrow(state.actTable);
    var agg = computeActivityParticipantsAndStats(state.regTable.rows, currentAct.activity_id);
    var memEval = evaluateCallerMembershipInsideLock(cfg, allPropsCache, state.memTable, callerSub);
    var isMember = memEval.status === "MEMBER";
    var applicablePrice = isMember ? currentAct.member_price : currentAct.guest_price;

    var activeReg = null;
    var latestCancelled = null;
    for (var i = 0; i < agg.sortedRows.length; i++) {
      var r = agg.sortedRows[i];
      if (r.line_sub !== callerSub) continue;
      if (r.pay_status !== "取消") {
        activeReg = r;
      } else {
        if (!latestCancelled || r.seq_no > latestCancelled.seq_no) {
          latestCancelled = r;
        }
      }
    }
    var targetReg = activeReg || latestCancelled || null;

    // G05-008 Complete 2x2 truth table for me.masked_name
    var meMaskedName = "";
    if (isMember) {
      meMaskedName = maskNameUnicode(memEval.snapshot.name);
    } else if (targetReg !== null) {
      meMaskedName = maskNameUnicode(targetReg.name);
    } else {
      meMaskedName = "";
    }

    var regSummary = targetReg ? projectPersonalRegistration(targetReg) : null;
    var expectedLast5 = regSummary ? regSummary.last5 : null;

    return {
      payload: {
        status: "success",
        backend_version: cfg.APP_BUILD_VERSION,
        activity: projectActivityPublic(currentAct),
        stats: projectStats(agg.stats),
        participants: projectPublicParticipants(agg.sortedRows),
        me: {
          is_member: isMember,
          masked_name: meMaskedName,
          applicable_price: Number(applicablePrice),
          registration: regSummary
        }
      },
      meta: { expectedCallerLast5: expectedLast5 }
    };
  }

  function handleBindMemberInsideLock(cfg, allPropsCache, callerSub, cleanInput) {
    var state = runStepZeroRecoveryAndSelfHeal(cfg, allPropsCache, false);
    var memTable = state.memTable;

    // Drain any unclaimed member_action cells before evaluating binding state
    var drainedAny = false;
    for (var d = 0; d < memTable.rows.length; d++) {
      var dr = memTable.rows[d];
      if (dr.cells[7] !== "" && dr.cells[7].indexOf(HIKING_CLUB_CONSTANTS.CLAIM_PREFIX) !== 0) {
        consumeSingleCellCommandLoop(cfg, allPropsCache, state.tabsMeta, "MEM", dr.rowIndex0Based);
        drainedAny = true;
      }
    }
    if (drainedAny) {
      memTable = healMembersTableInsideLock(cfg, allPropsCache, state.tabsMeta);
    }

    // Step 4: Reject if caller_sub already appears on ANY row in TAB-02
    for (var i = 0; i < memTable.rows.length; i++) {
      if (memTable.rows[i].cells[16] === callerSub) {
        throw new AppError("ALREADY_BOUND_MEMBER", "此 LINE 帳號已完成社員綁定，無須重複綁定。");
      }
    }

    // Step 5: Match 3-factor UNBOUND_ISSUED row
    var matchedRow = null;
    var matchedReg = null;
    var codeHash = sha256Base64(cleanInput.bind_code);

    for (var j = 0; j < memTable.rows.length; j++) {
      var r = memTable.rows[j];
      var snap = r.snapshot;
      if (!snap) continue;
      if (r.cells[16] !== "" || r.cells[7] !== "") continue;
      if (r.cells[15] === "" || !REGEX.BIND_CODE.test(r.cells[15])) continue;
      if (
        snap.name === cleanInput.name &&
        snap.phone === cleanInput.phone &&
        r.cells[15] === cleanInput.bind_code
      ) {
        var reg = loadBindRegOrNull(allPropsCache, snap.member_id);
        if (!reg) {
          reg = saveBindRegAtomic(allPropsCache, snap.member_id, createInitialBindRegRecord());
        }
        if (reg.status !== "REVOKED") continue;
        if (isHashInConsumedSet(reg, false, codeHash)) continue;
        matchedRow = r;
        matchedReg = reg;
        break;
      }
    }

    if (!matchedRow || !matchedReg) {
      throw new AppError(
        "BIND_VERIFICATION_FAILED",
        "社員身分或私密綁定碼核對不符（或綁定碼已失效），請向社團幹部確認。"
      );
    }

    var memberId = matchedRow.snapshot.member_id;
    var boundNowDate = nowDate();
    var boundAtIso = boundNowDate.toISOString();
    var boundMs = boundNowDate.getTime();
    var nextBindEpoch = matchedReg.bind_epoch + 1;

    // MEM-T1 Step 1: Write BIND_REG ACTIVE (epoch + 1, epoch_code_hash)
    var activeRec = canonicalizeBindReg(matchedReg);
    activeRec.status = "ACTIVE";
    activeRec.active_line_sub = callerSub;
    activeRec.active_bound_at = boundAtIso;
    activeRec.active_bound_ms = boundMs;
    activeRec.bind_epoch = nextBindEpoch;
    activeRec.epoch_code_hash = codeHash;
    activeRec = saveBindRegAtomic(allPropsCache, memberId, activeRec);

    // MEM-T1 Step 2: Atomically write hard-protected sheet cols (effective_bind_code="", line_sub, bound_at, bind_sig)
    var bindSig = computeBindSig(cfg.BIND_HMAC_SECRET, memberId, callerSub, boundAtIso, nextBindEpoch);
    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
      {
        updateCells: {
          range: {
            sheetId: memTable.meta.sheetId,
            startRowIndex: matchedRow.rowIndex0Based,
            endRowIndex: matchedRow.rowIndex0Based + 1,
            startColumnIndex: 15,
            endColumnIndex: 19
          },
          rows: [{
            values: [
              textCell(""),
              textCell(callerSub),
              textCell(boundAtIso),
              textCell(bindSig)
            ]
          }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      }
    ]);

    // Merge epoch_code_hash permanently into consumed_code_hashes now that 3 binding cols landed
    var finalizedRec = prepareBindRegWithMergedConsumedHash(memberId, activeRec, codeHash);
    saveBindRegAtomic(allPropsCache, memberId, finalizedRec);

    // MEM-T1 Step 3: CODE-CAS-CLEAR on configured_bind_code (never blind setValue(""))
    var rawConfiguredCode = matchedRow.cells[6];
    if (rawConfiguredCode !== "") {
      var trimmedCfg = rawConfiguredCode.trim();
      var fmtValid = REGEX.BIND_CODE.test(trimmedCfg);
      var isNowConsumed = fmtValid
        ? isHashInConsumedSet(finalizedRec, true, sha256Base64(trimmedCfg))
        : false;
      if (!fmtValid || isNowConsumed) {
        executeCodeCasClear(cfg.SPREADSHEET_ID, memTable.meta.sheetId, matchedRow.rowIndex0Based, rawConfiguredCode);
      }
    }

    return {
      payload: {
        status: "success",
        backend_version: cfg.APP_BUILD_VERSION,
        binding: {
          is_member: true,
          masked_name: maskNameUnicode(matchedRow.snapshot.name),
          bound_at: boundAtIso
        }
      },
      meta: {}
    };
  }

  function handleRegisterInsideLock(cfg, allPropsCache, callerSub, req) {
    var state = runStepZeroRecoveryAndSelfHeal(cfg, allPropsCache, false);
    var currentAct = selectCurrentActivityOrThrow(state.actTable);
    if (currentAct.status !== "Open") {
      throw new AppError("ACTIVITY_CLOSED", "本場活動目前已截止報名。");
    }

    var memEval = evaluateCallerMembershipInsideLock(cfg, allPropsCache, state.memTable, callerSub);
    if (memEval.status === "ANOMALY") {
      throw new AppError("MEMBER_AUTHORITY_ANOMALY", "社員名冊綁定權威狀態異常，請聯繫社團幹部確認。");
    }

    // Duplicate registration check (INV-05)
    var maxSeqNo = 0;
    var confirmedCount = 0;
    var waitlistCount = 0;
    for (var i = 0; i < state.regTable.rows.length; i++) {
      var r = state.regTable.rows[i];
      if (r.activity_id !== currentAct.activity_id) continue;
      if (r.seq_no > maxSeqNo) maxSeqNo = r.seq_no;
      if (r.line_sub === callerSub && r.pay_status !== "取消") {
        throw new AppError("DUPLICATE_REGISTRATION", "您已報名本場活動，請勿重複送出報名。");
      }
      if (r.pay_status === "未繳" || r.pay_status === "對帳中" || r.pay_status === "已繳") {
        confirmedCount++;
      } else if (r.pay_status === "候補") {
        waitlistCount++;
      }
    }

    var role;
    var amount;
    var pii;

    if (memEval.status === "MEMBER") {
      // Bound member: strictly ignore client-supplied PII and read exclusively from effective_member_snapshot_json
      var ms = memEval.snapshot;
      var mName = ms.name.trim();
      var mPhone = ms.phone;
      var mNat = ms.national_id.trim();
      var mBday = ms.birthday === "" ? "" : normalizeBirthday(ms.birthday);
      var mEmerg = ms.emergency_contact.trim();
      if (
        !REGEX.SAFE_NAME.test(mName) ||
        !REGEX.NORMALIZED_PHONE.test(mPhone) ||
        !REGEX.NATIONAL_ID.test(mNat) ||
        mBday === "" ||
        mEmerg.length < 1 ||
        mEmerg.length > 200 ||
        /[\u0000-\u001F]/.test(mEmerg)
      ) {
        throw new AppError(
          "INCOMPLETE_MEMBER_PROFILE",
          "社員名冊內之投保必要資料（身分證、生日或緊急聯絡人）尚未齊備，請聯繫幹部補齊後再報名。"
        );
      }
      role = "會員";
      amount = currentAct.member_price;
      pii = {
        name: mName,
        phone: mPhone,
        national_id: mNat,
        birthday: mBday,
        emergency_contact: mEmerg
      };
    } else {
      // Guest: all 5 PII fields mandatory and strictly validated
      var gName = typeof req.name === "string" ? req.name.trim() : "";
      var gPhone = typeof req.phone === "string" ? normalizePhone(req.phone) : "";
      var gNat = typeof req.national_id === "string" ? req.national_id.trim() : "";
      var gBday = typeof req.birthday === "string" ? normalizeBirthday(req.birthday) : "";
      var gEmerg = typeof req.emergency_contact === "string" ? req.emergency_contact.trim() : "";
      if (
        !REGEX.SAFE_NAME.test(gName) ||
        !REGEX.NORMALIZED_PHONE.test(gPhone) ||
        !REGEX.NATIONAL_ID.test(gNat) ||
        gBday === "" ||
        gEmerg.length < 1 ||
        gEmerg.length > 200 ||
        /[\u0000-\u001F]/.test(gEmerg)
      ) {
        throw new AppError("INVALID_INPUT", "非會員報名請完整填寫正確之姓名、手機與全部投保必要資料。");
      }
      role = "非會員";
      amount = currentAct.guest_price;
      pii = {
        name: gName,
        phone: gPhone,
        national_id: gNat,
        birthday: gBday,
        emergency_contact: gEmerg
      };
    }

    var nextSeqNo = maxSeqNo + 1;
    if (!isSafeIntInRange(nextSeqNo, 1, 999999999)) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "報名序號超出系統上限。");
    }

    // INV-02 & INV-03: Confirmed iff confirmedCount < effective_max_people && waitlistCount === 0
    var initialPayStatus =
      confirmedCount < currentAct.effective_max_people && waitlistCount === 0
        ? "未繳"
        : "候補";
    var createdAt = nowIso();

    var rowValues = [
      currentAct.activity_id,
      nextSeqNo,
      createdAt,
      callerSub,
      role,
      amount,
      req.meal,
      pii.name,
      pii.phone,
      pii.national_id,
      pii.birthday,
      pii.emergency_contact,
      "",
      "",
      "",
      initialPayStatus,
      "EMPTY",
      "",
      "",
      0,
      ""
    ];
    var rowCells = buildRowCells(rowValues, HIKING_CLUB_CONSTANTS.TABS.REGISTRATIONS.intCols);
    var appendReqs = buildAppendRowUpdateRequests(
      state.regTable.meta,
      state.regTable.nextAppendRowIndex0Based,
      rowCells
    );
    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, appendReqs);

    return {
      payload: {
        status: "success",
        backend_version: cfg.APP_BUILD_VERSION,
        registration: {
          seq_no: nextSeqNo,
          role: role,
          meal: req.meal,
          amount: Number(amount),
          pay_status: initialPayStatus,
          last5: ""
        }
      },
      meta: { expectedCallerLast5: "" }
    };
  }

  function handleReportLast5InsideLock(cfg, allPropsCache, callerSub, req) {
    var state = runStepZeroRecoveryAndSelfHeal(cfg, allPropsCache, false);
    var currentAct = selectCurrentActivityOrThrow(state.actTable);
    if (currentAct.status !== "Open") {
      throw new AppError("ACTIVITY_CLOSED", "本場活動已截止，停止受理匯款末五碼回報或修改。");
    }

    var callerAllRows = [];
    var callerActiveRow = null;
    for (var i = 0; i < state.regTable.rows.length; i++) {
      var r = state.regTable.rows[i];
      if (r.activity_id !== currentAct.activity_id) continue;
      if (r.line_sub === callerSub) {
        callerAllRows.push(r);
        if (r.pay_status !== "取消") {
          callerActiveRow = r;
        }
      }
    }

    if (req.seq_no !== undefined) {
      if (!callerActiveRow || callerActiveRow.seq_no !== req.seq_no) {
        throw new AppError("FORBIDDEN_TARGET_OVERRIDE", "禁止指定或修改非本人當期有效報名紀錄。");
      }
    }
    if (callerAllRows.length === 0) {
      throw new AppError("REGISTRATION_NOT_FOUND", "查無您於本場活動之報名紀錄。");
    }
    if (
      !callerActiveRow ||
      callerActiveRow.pay_status === "候補" ||
      callerActiveRow.pay_status === "已繳"
    ) {
      throw new AppError(
        "INVALID_PAY_STATUS_FOR_LAST5",
        "目前報名狀態（候補、已繳或已取消）不允許回報或變更匯款末五碼。"
      );
    }

    var reportedAt = nowIso();
    // Plain-text "@" + stringValue write preserving leading zeros (e.g. "01234", "00508")
    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, [
      {
        updateCells: {
          range: {
            sheetId: state.regTable.meta.sheetId,
            startRowIndex: callerActiveRow.rowIndex0Based,
            endRowIndex: callerActiveRow.rowIndex0Based + 1,
            startColumnIndex: 12,
            endColumnIndex: 14
          },
          rows: [{ values: [textCell(req.last5), textCell(reportedAt)] }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      },
      {
        updateCells: {
          range: buildSingleCellRange(state.regTable.meta.sheetId, callerActiveRow.rowIndex0Based, 15),
          rows: [{ values: [textCell("對帳中")] }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      }
    ]);

    return {
      payload: {
        status: "success",
        backend_version: cfg.APP_BUILD_VERSION,
        registration: {
          seq_no: callerActiveRow.seq_no,
          role: callerActiveRow.role,
          meal: callerActiveRow.meal,
          amount: callerActiveRow.amount,
          pay_status: "對帳中",
          last5: req.last5
        }
      },
      meta: { expectedCallerLast5: req.last5 }
    };
  }

  // =========================================================================
  // GAS-01: HTTP Entrypoints & Deterministic Pre-Validation Pipeline
  // =========================================================================

  function validateAllowedKeysOnly(obj, allowedKeys) {
    var allowSet = Object.create(null);
    for (var i = 0; i < allowedKeys.length; i++) allowSet[allowedKeys[i]] = true;
    var keys = Object.keys(obj);
    for (var j = 0; j < keys.length; j++) {
      if (!allowSet[keys[j]]) return false;
    }
    return true;
  }

  function handleDoGet(e) {
    var allProps = readAllScriptPropertiesSafe();
    var safeVer = resolveSafeBackendVersion(allProps);
    try {
      var params = (e && isPlainObject(e.parameters)) ? e.parameters : {};
      var keys = Object.keys(params);

      var isPublicQuery =
        keys.length === 0 ||
        (keys.length === 1 &&
          keys[0] === "action" &&
          Array.isArray(params.action) &&
          params.action.length === 1 &&
          params.action[0] === "public_query");

      var isHealth =
        keys.length === 1 &&
        keys[0] === "mode" &&
        Array.isArray(params.mode) &&
        params.mode.length === 1 &&
        params.mode[0] === "health";

      if (!isPublicQuery && !isHealth) {
        return buildErrorHttpOutput(
          "CREDENTIAL_IN_URL_FORBIDDEN",
          "禁止透過網址查詢參數傳遞憑證或未授權參數，請改用 HTTPS POST。",
          safeVer
        );
      }

      if (isHealth) {
        var cfgHealth = validateSystemConfigOrThrow(allProps);
        return renderJsonContentOutput(
          {
            status: "success",
            backend_version: cfgHealth.APP_BUILD_VERSION,
            service: HIKING_CLUB_CONSTANTS.SERVICE_NAME,
            checked_at: nowIso()
          },
          {},
          cfgHealth.APP_BUILD_VERSION
        );
      }

      var cfg = validateSystemConfigOrThrow(allProps);
      var res = withGlobalScriptLock(true, function () {
        var freshProps = readAllScriptPropertiesSafe();
        var freshCfg = validateSystemConfigOrThrow(freshProps);
        return handlePublicQueryInsideLock(freshCfg, freshProps);
      });
      return renderJsonContentOutput(res.payload, res.meta, cfg.APP_BUILD_VERSION);
    } catch (err) {
      if (err instanceof AppError) {
        return buildErrorHttpOutput(err.code, err.message, safeVer);
      }
      return buildErrorHttpOutput(
        "STORAGE_OR_INTERNAL_ERROR",
        "系統內部處理異常，請稍後再試。",
        safeVer
      );
    }
  }

  function handleDoPost(e) {
    var allProps = readAllScriptPropertiesSafe();
    var safeVer = resolveSafeBackendVersion(allProps);
    try {
      // Step P1: Raw body & action enum validation
      if (
        !e ||
        !e.postData ||
        typeof e.postData.contents !== "string" ||
        e.postData.contents.length === 0 ||
        utf8ByteLength(e.postData.contents) > HIKING_CLUB_CONSTANTS.MAX_POST_BODY_BYTES
      ) {
        throw new AppError("INVALID_JSON_PAYLOAD", "請求內容為空或超過允許大小上限。");
      }
      var raw;
      try {
        raw = JSON.parse(e.postData.contents);
      } catch (_jsonErr) {
        throw new AppError("INVALID_JSON_PAYLOAD", "請求內容非合法 JSON 格式。");
      }
      if (!isPlainObject(raw) || typeof raw.action !== "string" || HIKING_CLUB_CONSTANTS.ACTIONS.indexOf(raw.action) === -1) {
        throw new AppError("INVALID_JSON_PAYLOAD", "請求格式不合法或不支援指定之 action。");
      }

      // Step P2: Record forbidden target override flag, then strip 4 untrusted keys
      var rawKeys = Object.keys(raw);
      var hasForbiddenTargetKey = false;
      for (var rk = 0; rk < rawKeys.length; rk++) {
        var kName = rawKeys[rk];
        if (
          kName === "userId" ||
          kName === "line_sub" ||
          kName === "target_line_sub" ||
          kName === "target_user_id" ||
          kName === "target_seq_no" ||
          kName.indexOf("target_") === 0
        ) {
          hasForbiddenTargetKey = true;
          break;
        }
      }

      var stripSet = Object.create(null);
      for (var sk = 0; sk < HIKING_CLUB_CONSTANTS.STRIPPED_UNTRUSTED_KEYS.length; sk++) {
        stripSet[HIKING_CLUB_CONSTANTS.STRIPPED_UNTRUSTED_KEYS[sk]] = true;
      }
      var req = Object.create(null);
      for (var pk = 0; pk < rawKeys.length; pk++) {
        var prop = rawKeys[pk];
        if (!stripSet[prop]) {
          Object.defineProperty(req, prop, {
            value: raw[prop],
            enumerable: true,
            configurable: true,
            writable: true
          });
        }
      }

      // Step P3: Credential gate FIRST (0 ms lock wait)
      if (req.action === "public_query") {
        if (Object.prototype.hasOwnProperty.call(req, "id_token") && req.id_token !== null) {
          throw new AppError("INVALID_ID_TOKEN", "公開查詢不得夾帶憑證，已登入請改呼叫 me_query。");
        }
        if (!validateAllowedKeysOnly(req, ["action", "id_token"])) {
          throw new AppError("INVALID_INPUT", "public_query 包含未定義之額外欄位。");
        }
        var cfgPub = validateSystemConfigOrThrow(allProps);
        var resPub = withGlobalScriptLock(true, function () {
          var freshProps = readAllScriptPropertiesSafe();
          var freshCfg = validateSystemConfigOrThrow(freshProps);
          return handlePublicQueryInsideLock(freshCfg, freshProps);
        });
        return renderJsonContentOutput(resPub.payload, resPub.meta, cfgPub.APP_BUILD_VERSION);
      }

      // Authenticated 4 actions: me_query, bind_member, register, report_last5
      if (!Object.prototype.hasOwnProperty.call(req, "id_token") || req.id_token === null || req.id_token === "") {
        throw new AppError("AUTH_REQUIRED", "此操作需要 LINE 登入憑證，請於 LINE 內開啟活動頁面。");
      }
      if (typeof req.id_token !== "string") {
        throw new AppError("INVALID_ID_TOKEN", "LINE 登入憑證格式無效。");
      }

      var cfg = validateSystemConfigOrThrow(allProps);
      var verified = verifyLineIdTokenOutsideLock(req.id_token, cfg.LINE_LOGIN_CHANNEL_ID);
      var callerSub = verified.caller_sub;

      // Step P4: Per-action Request JSON Schema & deterministic pre-lock checks
      if (req.action === "me_query") {
        if (!validateAllowedKeysOnly(req, ["action", "id_token"])) {
          throw new AppError("INVALID_INPUT", "me_query 包含未定義之額外欄位。");
        }
        var resMe = withGlobalScriptLock(true, function () {
          var freshProps = readAllScriptPropertiesSafe();
          var freshCfg = validateSystemConfigOrThrow(freshProps);
          return handleMeQueryInsideLock(freshCfg, freshProps, callerSub);
        });
        return renderJsonContentOutput(resMe.payload, resMe.meta, cfg.APP_BUILD_VERSION);
      }

      if (req.action === "bind_member") {
        if (!validateAllowedKeysOnly(req, ["action", "id_token", "name", "phone", "bind_code"])) {
          throw new AppError("INVALID_INPUT", "bind_member 包含未定義之額外欄位。");
        }
        if (
          typeof req.name !== "string" ||
          req.name.length < 1 ||
          req.name.length > 120 ||
          typeof req.phone !== "string" ||
          req.phone.length < 10 ||
          req.phone.length > 32 ||
          typeof req.bind_code !== "string" ||
          req.bind_code.length < 6
        ) {
          throw new AppError("INVALID_INPUT", "請完整輸入正確格式之姓名、手機與至少 6 碼私密綁定碼。");
        }
        var cleanBind = {
          name: req.name.trim(),
          phone: normalizePhone(req.phone),
          bind_code: req.bind_code.trim()
        };
        if (
          !REGEX.SAFE_NAME.test(cleanBind.name) ||
          !REGEX.NORMALIZED_PHONE.test(cleanBind.phone) ||
          !REGEX.BIND_CODE.test(cleanBind.bind_code)
        ) {
          throw new AppError("INVALID_INPUT", "姓名、手機號碼或私密綁定碼格式不符規範。");
        }
        var resBind = withGlobalScriptLock(true, function () {
          var freshProps = readAllScriptPropertiesSafe();
          var freshCfg = validateSystemConfigOrThrow(freshProps);
          return handleBindMemberInsideLock(freshCfg, freshProps, callerSub, cleanBind);
        });
        return renderJsonContentOutput(resBind.payload, resBind.meta, cfg.APP_BUILD_VERSION);
      }

      if (req.action === "register") {
        if (
          !validateAllowedKeysOnly(req, [
            "action", "id_token", "meal",
            "name", "phone", "national_id", "birthday", "emergency_contact"
          ])
        ) {
          throw new AppError("INVALID_INPUT", "register 包含未定義之額外屬性欄位。");
        }
        if (req.meal !== "葷" && req.meal !== "素") {
          throw new AppError("INVALID_INPUT", "餐飲選項僅允許「葷」或「素」。");
        }
        var optPiiSpecs = [
          ["name", 120],
          ["phone", 32],
          ["national_id", 32],
          ["birthday", 32],
          ["emergency_contact", 220]
        ];
        for (var oi = 0; oi < optPiiSpecs.length; oi++) {
          var fName = optPiiSpecs[oi][0];
          var fMax = optPiiSpecs[oi][1];
          if (Object.prototype.hasOwnProperty.call(req, fName)) {
            if (typeof req[fName] !== "string" || req[fName].length > fMax) {
              throw new AppError("INVALID_INPUT", "報名欄位 " + fName + " 型別或長度不合規。");
            }
          }
        }
        var resReg = withGlobalScriptLock(true, function () {
          var freshProps = readAllScriptPropertiesSafe();
          var freshCfg = validateSystemConfigOrThrow(freshProps);
          return handleRegisterInsideLock(freshCfg, freshProps, callerSub, req);
        });
        return renderJsonContentOutput(resReg.payload, resReg.meta, cfg.APP_BUILD_VERSION);
      }

      if (req.action === "report_last5") {
        // Step P4a: Forbidden target override key check
        if (hasForbiddenTargetKey) {
          throw new AppError("FORBIDDEN_TARGET_OVERRIDE", "禁止夾帶目標覆寫參數修改他人報名紀錄。");
        }
        // Step P4b: Additional properties & optional seq_no integer check
        if (!validateAllowedKeysOnly(req, ["action", "id_token", "last5", "seq_no"])) {
          throw new AppError("INVALID_INPUT", "report_last5 包含未定義之額外欄位。");
        }
        if (Object.prototype.hasOwnProperty.call(req, "seq_no")) {
          if (!isSafeIntInRange(req.seq_no, 1, 999999999)) {
            throw new AppError("INVALID_INPUT", "選填 seq_no 必須為正整數。");
          }
        }
        // Step P4c: last5 5-digit string format check
        if (
          !Object.prototype.hasOwnProperty.call(req, "last5") ||
          typeof req.last5 !== "string" ||
          !REGEX.LAST5.test(req.last5)
        ) {
          throw new AppError("INVALID_LAST5_FORMAT", "匯款末五碼必須為 5 碼純數字字串（保留前導零，如 01234）。");
        }
        var resLast5 = withGlobalScriptLock(true, function () {
          var freshProps = readAllScriptPropertiesSafe();
          var freshCfg = validateSystemConfigOrThrow(freshProps);
          return handleReportLast5InsideLock(freshCfg, freshProps, callerSub, req);
        });
        return renderJsonContentOutput(resLast5.payload, resLast5.meta, cfg.APP_BUILD_VERSION);
      }

      throw new AppError("INVALID_JSON_PAYLOAD", "不支援之 action。");
    } catch (err) {
      if (err instanceof AppError) {
        return buildErrorHttpOutput(err.code, err.message, safeVer);
      }
      return buildErrorHttpOutput(
        "STORAGE_OR_INTERNAL_ERROR",
        "系統內部處理異常，請稍後再試。",
        safeVer
      );
    }
  }

  // =========================================================================
  // GAS-04: Dual Installable Trigger Entrypoints
  // =========================================================================

  function handleSpreadsheetEditInstalled(_e) {
    withGlobalScriptLock(false, function () {
      var allProps = readAllScriptPropertiesSafe();
      if (!allProps) return;
      var cfg = validateSystemConfigOrThrow(allProps);
      runFullPatrolInsideLock(cfg, allProps, false);
    });
  }

  function handleCompensationTick() {
    withGlobalScriptLock(false, function () {
      var allProps = readAllScriptPropertiesSafe();
      if (!allProps) return;
      var cfg = validateSystemConfigOrThrow(allProps);
      runFullPatrolInsideLock(cfg, allProps, true);
    });
  }

  // =========================================================================
  // GAS-10: Deploy/Maintenance Initializer (NEVER registered in GAS-01 HTTP!)
  // =========================================================================

  function configureScriptProperties(configObj) {
    if (!isPlainObject(configObj)) {
      throw new AppError("INVALID_INPUT", "系統設定物件不合法。");
    }
    var validated = validateSystemConfigOrThrow(configObj);
    var sp = getPropsService().getScriptProperties();
    for (var i = 0; i < HIKING_CLUB_CONSTANTS.SYSTEM_CONFIG_KEYS.length; i++) {
      var k = HIKING_CLUB_CONSTANTS.SYSTEM_CONFIG_KEYS[i];
      sp.setProperty(k, validated[k]);
    }
    return { configured: true, backend_version: validated.APP_BUILD_VERSION };
  }

  function initializeSpreadsheetAndTriggers() {
    var sp = getPropsService().getScriptProperties();
    var allProps = readAllScriptPropertiesSafe() || {};
    var autoUpdated = false;

    if (!allProps.SPREADSHEET_ID) {
      try {
        var activeSs = getSpreadsheetApp().getActiveSpreadsheet();
        if (activeSs && typeof activeSs.getId === "function") {
          var activeId = String(activeSs.getId());
          if (REGEX.SPREADSHEET_ID.test(activeId)) {
            sp.setProperty("SPREADSHEET_ID", activeId);
            autoUpdated = true;
          }
        }
      } catch (_activeErr) {
        // Explicit SPREADSHEET_ID required if standalone
      }
    }
    if (!allProps.BIND_HMAC_SECRET) {
      var generatedSecret =
        newUuidV4Lower().replace(/-/g, "") + newUuidV4Lower().replace(/-/g, "");
      sp.setProperty("BIND_HMAC_SECRET", generatedSecret);
      autoUpdated = true;
    }
    if (!allProps.APP_BUILD_VERSION) {
      sp.setProperty("APP_BUILD_VERSION", "git-gate06-v1");
      autoUpdated = true;
    }
    if (!allProps.LINE_LOGIN_CHANNEL_ID) {
      sp.setProperty("LINE_LOGIN_CHANNEL_ID", "2013051274");
      autoUpdated = true;
    }
    if (autoUpdated) {
      allProps = readAllScriptPropertiesSafe();
    }

    var cfg = validateSystemConfigOrThrow(allProps);
    var ownerEmail = getEffectiveOwnerEmailSafe();
    var tabDefs = [
      HIKING_CLUB_CONSTANTS.TABS.ACTIVITIES,
      HIKING_CLUB_CONSTANTS.TABS.MEMBERS,
      HIKING_CLUB_CONSTANTS.TABS.REGISTRATIONS,
      HIKING_CLUB_CONSTANTS.TABS.NOTIFICATIONS
    ];

    // Enforce and verify Restricted (PRIVATE / NONE) file-level sharing — Fail-Closed on any failure (G06-002)
    var drive = getDriveApp();
    if (!drive || typeof drive.getFileById !== "function" || !drive.Access || !drive.Permission) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "DriveApp 服務不可用，無法設定與驗證試算表私密存取權限。");
    }
    var ssFile;
    try {
      ssFile = drive.getFileById(cfg.SPREADSHEET_ID);
      if (!ssFile || typeof ssFile.setSharing !== "function") {
        throw new Error("Missing Drive file handle or setSharing");
      }
      ssFile.setSharing(drive.Access.PRIVATE, drive.Permission.NONE);
    } catch (_shareErr) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "設定私密試算表受限權限（PRIVATE / NONE）失敗，中止建表初始化。");
    }
    if (
      typeof ssFile.getSharingAccess !== "function" ||
      typeof ssFile.getSharingPermission !== "function" ||
      ssFile.getSharingAccess() !== drive.Access.PRIVATE ||
      ssFile.getSharingPermission() !== drive.Permission.NONE
    ) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "私密試算表分享狀態查驗未達 PRIVATE / NONE，中止建表初始化。");
    }

    var tabsMeta = getSpreadsheetMeta(cfg.SPREADSHEET_ID);
    var createTabReqs = [];
    for (var t = 0; t < tabDefs.length; t++) {
      var def = tabDefs[t];
      if (!tabsMeta[def.title]) {
        createTabReqs.push({
          addSheet: {
            properties: {
              title: def.title,
              gridProperties: {
                rowCount: HIKING_CLUB_CONSTANTS.INITIAL_BUFFER_ROWS + 1,
                columnCount: def.headers.length,
                frozenRowCount: 1
              }
            }
          }
        });
      }
    }
    if (createTabReqs.length > 0) {
      batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, createTabReqs);
      tabsMeta = getSpreadsheetMeta(cfg.SPREADSHEET_ID);
    }

    var setupReqs = [];
    // Remove default unused "Sheet1" / "工作表1" if all 4 standard tabs exist
    var existingTitles = Object.keys(tabsMeta);
    for (var et = 0; et < existingTitles.length; et++) {
      var titleName = existingTitles[et];
      if (titleName === "Sheet1" || titleName === "工作表1") {
        setupReqs.push({ deleteSheet: { sheetId: tabsMeta[titleName].sheetId } });
      }
    }

    // Ensure row/column counts, write Row 1 headers, format columns, clear old HIKING_CLUB_HARD_PROTECT ranges, and add fresh hard protections
    for (var i = 0; i < tabDefs.length; i++) {
      var td = tabDefs[i];
      var meta = tabsMeta[td.title];
      var targetRowCount = Math.max(meta.rowCount, HIKING_CLUB_CONSTANTS.INITIAL_BUFFER_ROWS + 1);
      if (meta.rowCount < targetRowCount) {
        setupReqs.push({
          appendDimension: {
            sheetId: meta.sheetId,
            dimension: "ROWS",
            length: targetRowCount - meta.rowCount
          }
        });
      }
      if (meta.columnCount < td.headers.length) {
        setupReqs.push({
          appendDimension: {
            sheetId: meta.sheetId,
            dimension: "COLUMNS",
            length: td.headers.length - meta.columnCount
          }
        });
      }

      // Header row (Row 1) strictly plain-text "@"
      var headerCells = [];
      for (var hc = 0; hc < td.headers.length; hc++) {
        headerCells.push(textCell(td.headers[hc]));
      }
      setupReqs.push({
        updateCells: {
          range: {
            sheetId: meta.sheetId,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: td.headers.length
          },
          rows: [{ values: headerCells }],
          fields: "userEnteredValue,userEnteredFormat.numberFormat"
        }
      });

      // Column-wide numberFormat ("@" for text columns, "0" for integer columns) across all data rows
      var intColSet = Object.create(null);
      for (var ic = 0; ic < td.intCols.length; ic++) intColSet[td.intCols[ic]] = true;
      for (var col = 0; col < td.headers.length; col++) {
        var fmt = intColSet[col]
          ? { type: "NUMBER", pattern: "0" }
          : { type: "TEXT", pattern: "@" };
        setupReqs.push({
          repeatCell: {
            range: {
              sheetId: meta.sheetId,
              startRowIndex: 1,
              startColumnIndex: col,
              endColumnIndex: col + 1
            },
            cell: { userEnteredFormat: { numberFormat: fmt } },
            fields: "userEnteredFormat.numberFormat"
          }
        });
      }

      // Delete existing HIKING_CLUB_HARD_PROTECT ranges before re-adding idempotently
      for (var p = 0; p < meta.protectedRanges.length; p++) {
        var pr = meta.protectedRanges[p];
        if (pr && typeof pr.description === "string" && pr.description.indexOf(HIKING_CLUB_CONSTANTS.PROT_PREFIX) === 0) {
          setupReqs.push({ deleteProtectedRange: { protectedRangeId: pr.protectedRangeId } });
        }
      }
    }

    function addHardProtectReq(descSuffix, gridRange) {
      setupReqs.push({
        addProtectedRange: {
          protectedRange: {
            range: gridRange,
            description: HIKING_CLUB_CONSTANTS.PROT_PREFIX + descSuffix,
            warningOnly: false,
            editors: { domainUsersCanEdit: false, users: [ownerEmail] }
          }
        }
      });
    }

    var actId = tabsMeta.Activities.sheetId;
    var memId = tabsMeta.Members.sheetId;
    var regId = tabsMeta.Registrations.sheetId;
    var ntfId = tabsMeta.Notifications.sheetId;

    // Activities: Header A1:V1 + Unbounded K:V (cols 10..22, endRowIndex omitted!)
    addHardProtectReq("Activities_Header", { sheetId: actId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 22 });
    addHardProtectReq("Activities_Authority_K_V", { sheetId: actId, startRowIndex: 1, startColumnIndex: 10, endColumnIndex: 22 });

    // Members: Header A1:U1 + Unbounded I:U (cols 8..21, endRowIndex omitted!)
    addHardProtectReq("Members_Header", { sheetId: memId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 21 });
    addHardProtectReq("Members_Authority_I_U", { sheetId: memId, startRowIndex: 1, startColumnIndex: 8, endColumnIndex: 21 });

    // Registrations: Header A1:U1 + Unbounded A:N (cols 0..14) + Unbounded P:U (cols 15..21), leaving ONLY Col O (14) editable!
    addHardProtectReq("Registrations_Header", { sheetId: regId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 21 });
    addHardProtectReq("Registrations_Authority_A_N", { sheetId: regId, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: 14 });
    addHardProtectReq("Registrations_Authority_P_U", { sheetId: regId, startRowIndex: 1, startColumnIndex: 15, endColumnIndex: 21 });

    // Notifications: Whole-Sheet Protection (0 editable columns for officers)
    addHardProtectReq("Notifications_WholeSheet", { sheetId: ntfId });

    // Dropdown data validations (strict: false on command columns to allow CAS token "⏳處理中#<uuid>")
    function buildDropdownReq(sheetId, colIndex, values, strictFlag) {
      var condVals = [];
      for (var v = 0; v < values.length; v++) {
        condVals.push({ userEnteredValue: values[v] });
      }
      return {
        setDataValidation: {
          range: {
            sheetId: sheetId,
            startRowIndex: 1,
            startColumnIndex: colIndex,
            endColumnIndex: colIndex + 1
          },
          rule: {
            condition: { type: "ONE_OF_LIST", values: condVals },
            strict: Boolean(strictFlag),
            showCustomUi: true
          }
        }
      };
    }

    setupReqs.push(buildDropdownReq(actId, 9, ["Open", "Closed"], false));
    setupReqs.push(buildDropdownReq(memId, 7, HIKING_CLUB_CONSTANTS.MEMBER_COMMANDS, false));
    setupReqs.push(buildDropdownReq(regId, 14, HIKING_CLUB_CONSTANTS.ADMIN_COMMANDS, false));

    batchUpdateSpreadsheet(cfg.SPREADSHEET_ID, setupReqs);

    // Strip any non-owner editors via SpreadsheetApp Protection API & post-verify Fail-Closed
    // so both existing and future shared spreadsheet editors are strictly blocked from hard-protected columns.
    enforceOwnerOnlyHardProtectionsOrThrow(cfg.SPREADSHEET_ID, ownerEmail);

    // Deduplicate and install ONLY the 2 installable triggers — Fail-Closed if trigger installation or post-check fails (G06-003)
    var sa = getScriptApp();
    if (
      !sa ||
      typeof sa.getProjectTriggers !== "function" ||
      typeof sa.deleteTrigger !== "function" ||
      typeof sa.newTrigger !== "function"
    ) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "ScriptApp 觸發器服務不可用，中止建表初始化。");
    }
    var triggerCount = 0;
    try {
      var existing = sa.getProjectTriggers();
      for (var ti = 0; ti < existing.length; ti++) {
        sa.deleteTrigger(existing[ti]);
      }
      var ssObj = getSpreadsheetApp().openById(cfg.SPREADSHEET_ID);
      sa.newTrigger("onSpreadsheetEditInstalled").forSpreadsheet(ssObj).onEdit().create();
      sa.newTrigger("onCompensationTick").timeBased().everyMinutes(5).create();
      var installedList = sa.getProjectTriggers();
      var hasEditTrig = false;
      var hasTickTrig = false;
      for (var vi = 0; vi < installedList.length; vi++) {
        var fnName =
          typeof installedList[vi].getHandlerFunction === "function"
            ? installedList[vi].getHandlerFunction()
            : installedList[vi].handlerFunction;
        if (fnName === "onSpreadsheetEditInstalled") hasEditTrig = true;
        if (fnName === "onCompensationTick") hasTickTrig = true;
      }
      if (installedList.length !== 2 || !hasEditTrig || !hasTickTrig) {
        throw new Error("Post-install trigger verification mismatch");
      }
      triggerCount = installedList.length;
    } catch (_trigErr) {
      throw new AppError("STORAGE_OR_INTERNAL_ERROR", "安裝或核驗雙安裝型觸發器失敗，中止建表初始化。");
    }

    return {
      initialized: true,
      spreadsheet_id: cfg.SPREADSHEET_ID,
      owner_email: ownerEmail,
      installed_triggers: triggerCount
    };
  }

  return {
    doGet: handleDoGet,
    doPost: handleDoPost,
    onSpreadsheetEditInstalled: handleSpreadsheetEditInstalled,
    onCompensationTick: handleCompensationTick,
    configureScriptProperties: configureScriptProperties,
    initializeSpreadsheetAndTriggers: initializeSpreadsheetAndTriggers,
    _internals: {
      utf8ByteLength: utf8ByteLength,
      normalizePhone: normalizePhone,
      normalizeBirthday: normalizeBirthday,
      maskNameUnicode: maskNameUnicode,
      sha256Base64: sha256Base64,
      hmacSha256Base64: hmacSha256Base64,
      computeBindSig: computeBindSig
    }
  };
}

// ===========================================================================
// Top-Level Google Apps Script Entrypoints
// (GAS-10 deployment helpers are NEVER exposed via doGet / doPost)
// ===========================================================================

function doGet(e) {
  return createHikingClubApp().doGet(e);
}

function doPost(e) {
  return createHikingClubApp().doPost(e);
}

function onSpreadsheetEditInstalled(e) {
  return createHikingClubApp().onSpreadsheetEditInstalled(e);
}

function onCompensationTick() {
  return createHikingClubApp().onCompensationTick();
}

function configureScriptProperties(configObj) {
  return createHikingClubApp().configureScriptProperties(configObj);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    HIKING_CLUB_CONSTANTS: HIKING_CLUB_CONSTANTS,
    REGEX: REGEX,
    AppError: AppError,
    utf8ByteLength: utf8ByteLength,
    normalizePhone: normalizePhone,
    normalizeBirthday: normalizeBirthday,
    maskNameUnicode: maskNameUnicode,
    createHikingClubApp: createHikingClubApp
  };
}
