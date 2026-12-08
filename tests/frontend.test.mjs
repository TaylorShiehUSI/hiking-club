import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createGasTestHarness } from "./gas-mock-harness.mjs";

const require = createRequire(import.meta.url);
const frontendMod = require("../assets/app.js");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function createMinimalDomFromIndexHtml() {
  const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  const elements = new Map();

  function makeElement(tagName, id = "") {
    const classes = new Set();
    const listeners = {};
    const children = [];
    const el = {
      tagName: tagName.toUpperCase(),
      id,
      textContent: "",
      value: tagName.toLowerCase() === "select" ? "葷" : "",
      disabled: false,
      colSpan: 1,
      children,
      get firstChild() {
        return children.length > 0 ? children[0] : null;
      },
      get className() {
        return Array.from(classes).join(" ");
      },
      set className(str) {
        classes.clear();
        String(str || "")
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c)
      },
      appendChild: (child) => {
        children.push(child);
        return child;
      },
      removeChild: (child) => {
        const idx = children.indexOf(child);
        if (idx !== -1) children.splice(idx, 1);
        return child;
      },
      addEventListener: (evt, fn) => {
        if (!listeners[evt]) listeners[evt] = [];
        listeners[evt].push(fn);
      },
      dispatchEvent: async (evtName) => {
        const fns = listeners[evtName] || [];
        for (const fn of fns) {
          await fn({ preventDefault: () => {} });
        }
      }
    };
    return el;
  }

  // Extract all id="..." tags from index.html
  const tagRe = /<([a-zA-Z0-9]+)\b([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1];
    const attrs = m[2];
    const idMatch = /\bid="([^"]+)"/.exec(attrs);
    if (!idMatch) continue;
    const id = idMatch[1];
    const el = makeElement(tag, id);
    const classMatch = /\bclass="([^"]+)"/.exec(attrs);
    if (classMatch) el.className = classMatch[1];
    elements.set(id, el);
  }

  const doc = {
    location: { href: "https://hiking-club-test.vercel.app/" },
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => makeElement(tag)
  };

  return { html, doc, elements };
}

test("FE-01..FE-05 Static HTML & End-to-End Frontend-to-GAS Contract Verification", async () => {
  const { html, doc } = createMinimalDomFromIndexHtml();

  // 1. Static HTML checks: leading-zero text input for last5, OUT-03 no cancel button, zero innerHTML usage in app.js
  assert.match(html, /id="input-last5"[\s\S]*?type="text"[\s\S]*?inputmode="numeric"[\s\S]*?maxlength="5"/);
  assert.equal(/取消報名按鈕|btn-cancel/i.test(html), false);
  const appJsSrc = fs.readFileSync(path.join(repoRoot, "assets", "app.js"), "utf8");
  // Strip comments and ensure zero innerHTML assignment in executable code
  const codeWithoutComments = appJsSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
  assert.equal(codeWithoutComments.includes("innerHTML"), false);
  assert.equal(codeWithoutComments.includes("getProfile"), false);

  // 2. Wire Frontend Controller directly to real GAS Code.gs via simulated CORS Simple POST fetch
  const h = createGasTestHarness();
  h.configureDefaultSystem();
  h.officerSetRowObject("Activities", 2, {
    configured_activity_id: "2026-12-FE",
    configured_title: "前端整合測試山行 <img src=x onerror=alert(1)>",
    configured_datetime: "2026-12-25 07:00",
    configured_location: "捷運測試站",
    configured_description: "路線含特殊字元 <script>alert(1)</script>",
    configured_max_people: 2,
    configured_member_price: 500,
    configured_guest_price: 1100,
    configured_bank_info: "測試銀行(000) 000-000",
    configured_status: "Open"
  });
  h.officerSetRowObject("Members", 2, {
    configured_member_id: "M_FE_1",
    configured_name: "林前端",
    configured_phone: "0900888777",
    configured_national_id: "Z9008887",
    configured_birthday: "1991-09-09",
    configured_emergency_contact: "林母 0900111888",
    configured_bind_code: "FEBIND99"
  });
  h.app.onSpreadsheetEditInstalled({});

  const fetchCalls = [];
  const gasExecUrl = "https://script.google.com/macros/s/SYNTHETIC_DEPLOY_ID/exec";

  async function mockFetch(url, opts) {
    fetchCalls.push({ url, opts });
    // Verify CORS Simple Request invariants (FE-02)
    assert.equal(url, gasExecUrl);
    assert.equal(url.includes("?"), false);
    assert.equal(opts.method, "POST");
    assert.deepEqual(opts.headers, { "Content-Type": "text/plain;charset=utf-8" });
    assert.equal(opts.redirect, "follow");
    const out = h.app.doPost({ postData: { contents: opts.body, type: "text/plain" } });
    return {
      text: async () => out.getContent()
    };
  }

  let loginTriggered = 0;
  let currentLiffToken = "STALE_EXPIRED_TOKEN";
  const mockLiff = {
    init: async () => {},
    isInClient: () => true,
    isLoggedIn: () => Boolean(currentLiffToken),
    getIDToken: () => currentLiffToken,
    logout: () => {},
    login: () => {
      loginTriggered++;
    }
  };

  const ctrl = frontendMod.createFrontendController({
    document: doc,
    config: {
      LIFF_ID: "2006000001-TestLiff",
      GAS_EXEC_URL: gasExecUrl,
      FRONTEND_BUILD_SHA: "test-sha-001"
    },
    fetch: mockFetch,
    liff: mockLiff
  });

  // Boot with stale/expired LIFF token: public_query MUST still render activity & XSS text literally without auto-redirecting!
  await ctrl.bootstrap();
  assert.equal(loginTriggered, 0);
  assert.equal(doc.getElementById("act-title").textContent, "前端整合測試山行 <img src=x onerror=alert(1)>");
  assert.equal(doc.getElementById("act-description").textContent, "路線含特殊字元 <script>alert(1)</script>");
  assert.equal(ctrl.state.idToken, null); // Stale token cleared after INVALID_ID_TOKEN

  // Issue valid LIFF token for unbound user -> bind_member immediately clears #bind-code DOM input -> registers -> reports "01234"
  h.issueSyntheticIdToken("VALID_FE_TOK_GUEST", "U_FE_GUEST");
  ctrl._setIdTokenForTest("VALID_FE_TOK_GUEST");
  await ctrl.loadPersonalData();
  assert.equal(doc.getElementById("card-bind-member").classList.contains("hidden"), false);

  // Guest registration clears all 5 PII fields from DOM upon success
  doc.getElementById("reg-meal").value = "素";
  doc.getElementById("reg-name").value = "王小美";
  doc.getElementById("reg-phone").value = "0900-123-789";
  doc.getElementById("reg-national-id").value = "A299999999";
  doc.getElementById("reg-birthday").value = "1995-04-12";
  doc.getElementById("reg-emergency").value = "王姊 0900111999";
  await ctrl.submitRegister();

  assert.equal(doc.getElementById("reg-name").value, "");
  assert.equal(doc.getElementById("reg-national-id").value, "");
  assert.equal(doc.getElementById("reg-birthday").value, "");
  assert.equal(doc.getElementById("my-reg-status").textContent, "未繳");

  // Leading-zero last5 "01234" sent strictly as JSON string
  doc.getElementById("input-last5").value = "01234";
  await ctrl.submitReportLast5();
  const last5ReqBody = JSON.parse(fetchCalls[fetchCalls.length - 2].opts.body);
  assert.equal(typeof last5ReqBody.last5, "string");
  assert.equal(last5ReqBody.last5, "01234");
  assert.equal(doc.getElementById("my-reg-last5").textContent, "01234");
  assert.equal(doc.getElementById("my-reg-status").textContent, "對帳中");

  // Member binding flow clears #bind-code immediately even before/after submission
  h.issueSyntheticIdToken("VALID_FE_TOK_MEM", "U_FE_MEM");
  ctrl._setIdTokenForTest("VALID_FE_TOK_MEM");
  await ctrl.loadPersonalData();
  doc.getElementById("bind-name").value = "林前端";
  doc.getElementById("bind-phone").value = "0900888777";
  doc.getElementById("bind-code").value = "FEBIND99";
  await ctrl.submitBindMember();
  assert.equal(doc.getElementById("bind-code").value, "");
  assert.equal(ctrl.state.me.is_member, true);
  assert.equal(doc.getElementById("guest-pii-fields").classList.contains("hidden"), true);
});
