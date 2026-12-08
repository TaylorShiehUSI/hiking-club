/**
 * FE-01 公開環境組態常數（TB-1 公開靜態邊界 — 嚴禁放入任何密鑰、Channel Secret 或 Access Token）
 */
(function (root) {
  "use strict";
  var defaultConfig = {
    LIFF_ID: "2013051274-JUk5VG8s",
    GAS_EXEC_URL: "https://script.google.com/macros/s/AKfycbwz4IGvyYZjoDn6gMV6mBsq8StcoF-uqw5MdJLBb2-ean0GhD2zlLSI1LGY4e3B9O6TCQ/exec",
    FRONTEND_BUILD_SHA: "fe-sha256-7ee3d744375723b4"
  };
  var merged = root.HIKING_CLUB_CONFIG
    ? Object.assign({}, defaultConfig, root.HIKING_CLUB_CONFIG)
    : defaultConfig;
  root.HIKING_CLUB_CONFIG = Object.freeze(merged);
  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.HIKING_CLUB_CONFIG;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
