/**
 * FE-01 公開環境組態常數（TB-1 公開靜態邊界 — 嚴禁放入任何密鑰、Channel Secret 或 Access Token）
 */
(function (root) {
  "use strict";
  var defaultConfig = {
    LIFF_ID: "PENDING_LIFF_ID_CONFIG",
    GAS_EXEC_URL: "https://script.google.com/macros/s/AKfycbxspT47HmhHcShxVeH2W2gNXtwaoVAf1W-4bTUjVb5gpSsCFt92D0NhlhXJmh26E6V3zA/exec",
    FRONTEND_BUILD_SHA: "gate-06-dev"
  };
  var merged = root.HIKING_CLUB_CONFIG
    ? Object.assign({}, defaultConfig, root.HIKING_CLUB_CONFIG)
    : defaultConfig;
  root.HIKING_CLUB_CONFIG = Object.freeze(merged);
  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.HIKING_CLUB_CONFIG;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
