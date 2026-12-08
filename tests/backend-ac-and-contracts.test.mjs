import test from "node:test";
import assert from "node:assert/strict";
import { createGasTestHarness } from "./gas-mock-harness.mjs";

function seedStandardOpenActivity(h, overrides = {}) {
  h.officerSetRowObject("Activities", 2, {
    configured_activity_id: "2026-12-TEST-ACT",
    configured_title: "12月大屯主峰合成測試連走",
    configured_datetime: "2026-12-20 07:30",
    configured_location: "捷運測試站 1 號出口",
    configured_description: "請攜帶雨具、頭燈與飲水（合成測試文案）",
    configured_max_people: 2,
    configured_member_price: 500,
    configured_guest_price: 1100,
    configured_bank_info: "測試銀行(000) 合成帳號 000-000-000000",
    configured_status: "Open",
    ...overrides
  });
  h.app.onSpreadsheetEditInstalled({});
}

function seedApprovedMember(h, row1Based, opts = {}) {
  h.officerSetRowObject("Members", row1Based, {
    configured_member_id: opts.member_id || "M001",
    configured_name: opts.name || "林志豪",
    configured_phone: opts.phone || "0900000101",
    configured_national_id: opts.national_id !== undefined ? opts.national_id : "Z9000101",
    configured_birthday: opts.birthday !== undefined ? opts.birthday : "1990-01-15",
    configured_emergency_contact: opts.emergency_contact !== undefined ? opts.emergency_contact : "林父 0900999101",
    configured_bind_code: opts.bind_code !== undefined ? opts.bind_code : "K9P4X2"
  });
  h.app.onSpreadsheetEditInstalled({});
}

test("GAS-10, AC-06a & G05-002/006: Sheet initialization, hard protections, triggers, and GET ?mode=health closure", () => {
  const h = createGasTestHarness();
  const initRes = h.configureDefaultSystem();
  assert.equal(initRes.initialized, true);
  assert.equal(initRes.installed_triggers, 2);

  // Verify exact 2 deduplicated installable triggers (never simple onEdit)
  assert.equal(h.triggers.length, 2);
  assert.deepEqual(
    h.triggers.map((t) => t.handlerFunction).sort(),
    ["onCompensationTick", "onSpreadsheetEditInstalled"]
  );
  // Re-running GAS-10 must remain deduplicated at 2 triggers
  h.app.initializeSpreadsheetAndTriggers();
  assert.equal(h.triggers.length, 2);

  // Verify Drive sharing set to Restricted (PRIVATE / NONE)
  const ssDriveFile = h.driveFiles.get(h.spreadsheetId);
  assert.equal(ssDriveFile.access, "PRIVATE");
  assert.equal(ssDriveFile.permission, "NONE");

  // AC-06a(3): Officer cannot edit ANY hard-protected authority column or Notifications sheet
  assert.throws(() => h.officerEditCell("Activities", 2, 11, "{}"), /PERMISSION_DENIED/); // Col K effective_snapshot_json
  assert.throws(() => h.officerEditCell("Activities", 1, 1, "hack"), /PERMISSION_DENIED/); // Header row
  assert.throws(() => h.officerEditCell("Members", 2, 9, "{}"), /PERMISSION_DENIED/); // Col I effective_member_snapshot_json
  assert.throws(() => h.officerEditCell("Members", 2, 17, "U_HACK"), /PERMISSION_DENIED/); // Col Q line_sub
  assert.throws(() => h.officerEditCell("Members", 2, 18, "2026-12-08T00:00:00.000Z"), /PERMISSION_DENIED/); // Col R bound_at
  assert.throws(() => h.officerEditCell("Members", 2, 19, "fakesig"), /PERMISSION_DENIED/); // Col S bind_sig
  assert.throws(() => h.officerEditCell("Registrations", 2, 16, "已繳"), /PERMISSION_DENIED/); // Col P pay_status
  assert.throws(() => h.officerEditCell("Registrations", 2, 13, "99999"), /PERMISSION_DENIED/); // Col M last5
  assert.throws(() => h.officerEditCell("Notifications", 2, 1, "hack"), /PERMISSION_DENIED/); // Whole-sheet protected

  // Gate 7 Defect Fix Regression: Newly shared spreadsheet editor added AFTER initializeSpreadsheetAndTriggers()
  // must STILL be blocked by owner-only hard protections, while remaining allowed on command/config columns!
  const lateOfficer = "late-officer@club.test";
  h.shareSpreadsheetWithNewEditor(lateOfficer);
  assert.throws(() => h.officerEditCell("Registrations", 6, 16, "fefefe", lateOfficer), /PERMISSION_DENIED/);
  assert.throws(() => h.officerEditCell("Activities", 2, 17, 99, lateOfficer), /PERMISSION_DENIED/);
  assert.throws(() => h.officerEditCell("Members", 2, 17, "U_LATE", lateOfficer), /PERMISSION_DENIED/);
  assert.doesNotThrow(() => h.officerEditCell("Registrations", 6, 15, "", lateOfficer)); // Col O admin_action allowed

  // Self-heal check: even if a foreign email were injected into protectedRange.editors.users, trigger patrol strips it
  h.spreadsheet.sheets[2].protectedRanges[0].editors.users.push(lateOfficer);
  h.app.onSpreadsheetEditInstalled({});
  assert.throws(() => h.officerEditCell("Registrations", 1, 1, "hack", lateOfficer), /PERMISSION_DENIED/);

  // Fail-Closed enum check: if owner ever corrupted pay_status to "fefefe", public_query must fail closed (STORAGE_OR_INTERNAL_ERROR)
  seedStandardOpenActivity(h);
  const tokOwnerCheck = "tok_enum_guard";
  h.issueSyntheticIdToken(tokOwnerCheck, "U00000000000000000000000000000099");
  const gReg = h.callPost({
    action: "register",
    id_token: tokOwnerCheck,
    meal: "葷",
    name: "張測試",
    phone: "0900111222",
    national_id: "Z9000909",
    birthday: "1995-05-05",
    emergency_contact: "張聯絡 0900111333"
  });
  assert.equal(gReg.status, "success");
  h.officerEditCell("Registrations", 2, 16, "fefefe", h.ownerEmail);
  const corruptedRes = h.callPost({ action: "public_query" });
  assert.equal(corruptedRes.status, "error");
  assert.equal(corruptedRes.error.code, "STORAGE_OR_INTERNAL_ERROR");
  h.officerEditCell("Registrations", 2, 16, "取消", h.ownerEmail);

  // Fail-Closed check: if SpreadsheetApp.Protection.removeEditors fails to strip foreign editors, GAS-10 must abort
  const hFailProt = createGasTestHarness();
  hFailProt.app.configureScriptProperties({
    SPREADSHEET_ID: hFailProt.spreadsheetId,
    LINE_LOGIN_CHANNEL_ID: hFailProt.channelId,
    LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: hFailProt.accessToken,
    BIND_HMAC_SECRET: hFailProt.hmacSecret,
    APP_BUILD_VERSION: hFailProt.buildVersion
  });
  hFailProt.configureDefaultSystem();
  hFailProt.spreadsheet.sheets[0].protectedRanges[0].editors.users.push("unremovable@club.test");
  hFailProt.hooks.failRemoveProtectionEditors = true;
  const origBatch = hFailProt.env.Sheets.Spreadsheets.batchUpdate;
  hFailProt.env.Sheets.Spreadsheets.batchUpdate = (res, id) => {
    const filtered = (res.requests || []).filter((r) => !r.updateProtectedRange);
    return origBatch({ requests: filtered }, id);
  };
  assert.throws(() => hFailProt.app.onSpreadsheetEditInstalled({}), /硬保護範圍/);

  // G06-007 Fault-Injection Proofs:
  // 1) Missing native getSheetByName / getProtections or missing removeEditors method MUST abort
  const hNoGetProt = createGasTestHarness();
  hNoGetProt.app.configureScriptProperties({
    SPREADSHEET_ID: hNoGetProt.spreadsheetId,
    LINE_LOGIN_CHANNEL_ID: hNoGetProt.channelId,
    LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: hNoGetProt.accessToken,
    BIND_HMAC_SECRET: hNoGetProt.hmacSecret,
    APP_BUILD_VERSION: hNoGetProt.buildVersion
  });
  hNoGetProt.env.SpreadsheetApp.openById = (id) => ({ getId: () => id }); // missing getSheetByName
  assert.throws(() => hNoGetProt.app.initializeSpreadsheetAndTriggers(), /getSheetByName/);

  const hNoRemoveMethod = createGasTestHarness();
  hNoRemoveMethod.configureDefaultSystem();
  const origOpen = hNoRemoveMethod.env.SpreadsheetApp.openById;
  hNoRemoveMethod.env.SpreadsheetApp.openById = (id) => {
    const ss = origOpen(id);
    return {
      getId: () => id,
      getSheetByName: (name) => {
        const sh = ss.getSheetByName(name);
        return {
          getName: sh.getName,
          getMaxRows: sh.getMaxRows,
          getMaxColumns: sh.getMaxColumns,
          getProtections: (t) =>
            sh.getProtections(t).map((p) => ({
              getDescription: p.getDescription,
              setWarningOnly: p.setWarningOnly,
              isWarningOnly: p.isWarningOnly,
              getRange: p.getRange,
              getUnprotectedRanges: p.getUnprotectedRanges,
              addEditor: p.addEditor,
              getEditors: p.getEditors
              // removeEditors intentionally omitted while Sheets API editors.users is clean!
            }))
        };
      }
    };
  };
  assert.throws(() => hNoRemoveMethod.app.onCompensationTick(), /缺少必要權限鎖定方法/);

  const hFewerThan8 = createGasTestHarness();
  hFewerThan8.configureDefaultSystem();
  const origOpen8 = hFewerThan8.env.SpreadsheetApp.openById;
  hFewerThan8.env.SpreadsheetApp.openById = (id) => {
    const ss = origOpen8(id);
    return {
      getId: () => id,
      getSheetByName: (name) => {
        const sh = ss.getSheetByName(name);
        return {
          getName: sh.getName,
          getMaxRows: sh.getMaxRows,
          getMaxColumns: sh.getMaxColumns,
          getProtections: (t) => (t === "SHEET" ? [] : sh.getProtections(t)) // drops Notifications SHEET protection -> 7 < 8
        };
      }
    };
  };
  assert.throws(() => hFewerThan8.app.onCompensationTick(), /總數不符/);

  // 2) Codex Round 5 exact counterexample: remove Registrations_Authority_P_U and duplicate Activities_Header
  // so total count remains 8 — both onSpreadsheetEditInstalled and onCompensationTick MUST detect & abort!
  const hDupMask = createGasTestHarness();
  hDupMask.configureDefaultSystem();
  const actSheet = hDupMask.spreadsheet.sheets.find((s) => s.title === "Activities");
  const regSheet = hDupMask.spreadsheet.sheets.find((s) => s.title === "Registrations");
  regSheet.protectedRanges = regSheet.protectedRanges.filter(
    (p) => p.description !== "HIKING_CLUB_HARD_PROTECT:Registrations_Authority_P_U"
  );
  const dupHeader = JSON.parse(JSON.stringify(actSheet.protectedRanges[0]));
  dupHeader.protectedRangeId = 99999;
  actSheet.protectedRanges.push(dupHeader);
  assert.throws(() => hDupMask.app.onCompensationTick(), /硬保護/);
  assert.throws(() => hDupMask.app.onSpreadsheetEditInstalled({}), /硬保護/);

  // 3) Tampered coordinates (e.g. shrinking Registrations_Authority_P_U to endColumnIndex 16 instead of 21) MUST abort!
  const hBadCoord = createGasTestHarness();
  hBadCoord.configureDefaultSystem();
  const regSheet2 = hBadCoord.spreadsheet.sheets.find((s) => s.title === "Registrations");
  const puRule = regSheet2.protectedRanges.find(
    (p) => p.description === "HIKING_CLUB_HARD_PROTECT:Registrations_Authority_P_U"
  );
  puRule.range.endColumnIndex = 16; // leaves Q:U unprotected!
  assert.throws(() => hBadCoord.app.onCompensationTick(), /座標與 Gate 5 規格不符/);
  assert.throws(() => hBadCoord.app.onSpreadsheetEditInstalled({}), /座標與 Gate 5 規格不符/);

  // 4) Unprotected exception hole added inside Notifications_WholeSheet MUST abort!
  const hHole = createGasTestHarness();
  hHole.configureDefaultSystem();
  const ntfSheet = hHole.spreadsheet.sheets.find((s) => s.title === "Notifications");
  ntfSheet.protectedRanges[0].unprotectedRanges = [{ sheetId: ntfSheet.sheetId, startRowIndex: 1, endRowIndex: 2 }];
  assert.throws(() => hHole.app.onCompensationTick(), /座標與 Gate 5 規格不符/);

  // 5) Structured owner-private patrol diagnostic trace (G06-008): records lock acquisition, spreadsheetId,
  // patrol steps, and all 8 native + Sheets API rules before/after readback with masked owner email & zero raw PII!
  const traceFile = h.env.DriveApp.createFile(
    `hiking-club-patrol-trace-${h.spreadsheetId}.json`,
    "{}",
    "application/json"
  );
  // Inject a healable foreign editor before tick so before/after healing delta is captured in the trace
  h.spreadsheet.sheets[0].protectedRanges[0].editors.users.push("latewriter@club.test");
  h.app.onCompensationTick();
  assert.equal(traceFile.getSharingAccess(), h.env.DriveApp.Access.PRIVATE);
  assert.equal(traceFile.getSharingPermission(), h.env.DriveApp.Permission.NONE);
  const traceRaw = traceFile.getBlob().getDataAsString();
  assert.equal(traceRaw.includes(h.ownerEmail), false, "Raw ownerEmail must be masked in patrol trace");
  assert.equal(traceRaw.includes("latewriter@club.test"), false, "Raw foreign editor email must be masked in patrol trace");
  const traceJson = JSON.parse(traceRaw);
  assert.equal(traceJson.acquiredGlobalLock, true);
  assert.equal(traceJson.scriptPropertiesLoaded, true);
  assert.equal(traceJson.spreadsheetId, h.spreadsheetId);
  assert.equal(traceJson.triggerEntrypoint, "onCompensationTick");
  assert.equal(traceJson.isCompensationTick, true);
  assert.equal(traceJson.needsHardProtectionHealBefore, true);
  assert.equal(traceJson.enteredHardProtectionPatrol, true);
  assert.equal(traceJson.hardProtectionAudit.uniqueRulesVerified, 8);
  assert.equal(traceJson.hardProtectionAudit.postCheckNeedsHeal, false);
  assert.equal(traceJson.hardProtectionAudit.beforeNativeProtections.length, 8);
  assert.equal(traceJson.hardProtectionAudit.beforeSheetsApiProtectedRanges.length, 8);
  assert.equal(traceJson.hardProtectionAudit.afterNativeProtections.length, 8);
  assert.equal(traceJson.hardProtectionAudit.afterSheetsApiProtectedRanges.length, 8);
  for (const r of traceJson.hardProtectionAudit.afterSheetsApiProtectedRanges) {
    assert.equal(r.unprotectedRangesCount, 0);
    assert.equal(r.warningOnly, false);
    assert.equal(r.domainUsersCanEdit, false);
    assert.equal(r.nonOwnerEditorCount, 0);
  }

  // GET ?mode=health success contract (G05-002)
  const healthOk = h.callGet({ mode: ["health"] });
  assert.equal(healthOk.status, "success");
  assert.equal(healthOk.backend_version, h.buildVersion);
  assert.equal(healthOk.service, "hiking-club-gas");
  assert.match(healthOk.checked_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.deepEqual(Object.keys(healthOk).sort(), ["backend_version", "checked_at", "service", "status"]);

  // URL query credential / extra param block
  for (const badParams of [
    { id_token: ["tok"] },
    { userId: ["U1"] },
    { line_sub: ["U1"] },
    { mode: ["health"], action: ["public_query"] },
    { action: ["me_query"] }
  ]) {
    const blocked = h.callGet(badParams);
    assert.equal(blocked.status, "error");
    assert.equal(blocked.error.code, "CREDENTIAL_IN_URL_FORBIDDEN");
    assert.equal(blocked.error.retryable, false);
  }

  // G05-006: 129-char APP_BUILD_VERSION must fail health check and fall back backend_version to "unconfigured"
  h.scriptProps.APP_BUILD_VERSION = "v".repeat(129);
  const healthOverlong = h.callGet({ mode: ["health"] });
  assert.equal(healthOverlong.status, "error");
  assert.equal(healthOverlong.backend_version, "unconfigured");
  assert.equal(healthOverlong.error.code, "STORAGE_OR_INTERNAL_ERROR");
  h.scriptProps.APP_BUILD_VERSION = h.buildVersion;

  // G06-001: Prototype-chain property names ("constructor", "toString", "valueOf", "hasOwnProperty", "__proto__") MUST NOT be silently stripped or allowed!
  for (const protoPayload of [
    '{"action":"public_query","constructor":"unexpected"}',
    '{"action":"public_query","toString":"unexpected"}',
    '{"action":"public_query","valueOf":1}',
    '{"action":"public_query","hasOwnProperty":true}',
    '{"action":"public_query","__proto__":{"polluted":1}}'
  ]) {
    const protoRes = h.callPost(protoPayload);
    assert.equal(protoRes.status, "error");
    assert.equal(protoRes.error.code, "INVALID_INPUT");
  }

  // G06-002: initializeSpreadsheetAndTriggers MUST fail-closed (never return initialized: true) if setSharing(PRIVATE, NONE) throws or fails verification
  const origGetFileById = h.env.DriveApp.getFileById;
  h.env.DriveApp.getFileById = () => {
    throw new Error("Simulated Drive setSharing permission error");
  };
  assert.throws(() => h.app.initializeSpreadsheetAndTriggers(), /私密試算表/);
  h.env.DriveApp.getFileById = origGetFileById;

  // G06-003: initializeSpreadsheetAndTriggers MUST fail-closed (never return initialized: true) if dual trigger installation fails
  const origNewTrigger = h.env.ScriptApp.newTrigger;
  h.env.ScriptApp.newTrigger = () => {
    throw new Error("Simulated trigger quota/permission failure");
  };
  assert.throws(() => h.app.initializeSpreadsheetAndTriggers(), /雙安裝型觸發器/);
  h.env.ScriptApp.newTrigger = origNewTrigger;
});

test("AC-01a, AC-01b, AC-04a, AC-04b & G05-003: Activity queries, stats, Closed fallback, empty table, Unicode masking & float rejection", () => {
  const h = createGasTestHarness();
  h.configureDefaultSystem();

  // AC-01b(2): Empty table -> NO_ACTIVE_ACTIVITY
  const emptyRes = h.callPost({ action: "public_query" });
  assert.equal(emptyRes.status, "error");
  assert.equal(emptyRes.error.code, "NO_ACTIVE_ACTIVITY");

  // G05-003: Float 1.6 in configured_max_people must be rejected via UNFORMATTED_VALUE (stays Draft)
  seedStandardOpenActivity(h, { configured_max_people: 1.6 });
  const floatRes = h.callPost({ action: "public_query" });
  assert.equal(floatRes.status, "error");
  assert.equal(floatRes.error.code, "NO_ACTIVE_ACTIVITY");

  // Approve valid Open activity with effective_max_people = 2
  seedStandardOpenActivity(h, { configured_max_people: 2 });

  // Seed & bind 2 members ("陳" 1-char, "林志豪" 3-char) and prepare 3 guests ("王美" 2-char, "歐陽修明" 4-char, "張三" to cancel)
  seedApprovedMember(h, 2, { member_id: "M1", name: "陳", phone: "0900000001", bind_code: "CODE01" });
  seedApprovedMember(h, 3, { member_id: "M2", name: "林志豪", phone: "0900000003", bind_code: "CODE03" });

  h.issueSyntheticIdToken("TOK_M1", "U_SUB_M1");
  h.issueSyntheticIdToken("TOK_G2", "U_SUB_G2");
  h.issueSyntheticIdToken("TOK_CANCEL", "U_SUB_CANCEL");
  h.issueSyntheticIdToken("TOK_M2", "U_SUB_M2");
  h.issueSyntheticIdToken("TOK_G4", "U_SUB_G4");

  assert.equal(h.callPost({ action: "bind_member", id_token: "TOK_M1", name: "陳", phone: "0900-000-001", bind_code: "CODE01" }).status, "success");
  assert.equal(h.callPost({ action: "bind_member", id_token: "TOK_M2", name: "林志豪", phone: "0900000003", bind_code: "CODE03" }).status, "success");

  // Register #1 陳 (會員, 葷 -> 未繳 -> officer confirms 已繳)
  assert.equal(h.callPost({ action: "register", id_token: "TOK_M1", meal: "葷" }).registration.pay_status, "未繳");
  // Register #2 張三 (非會員, 葷 -> 未繳 -> officer cancels 取消 so slot frees up while 0 waitlist)
  assert.equal(
    h.callPost({
      action: "register",
      id_token: "TOK_CANCEL",
      meal: "葷",
      name: "張三",
      phone: "0900000099",
      national_id: "Z9000099",
      birthday: "1991-03-03",
      emergency_contact: "張母 0900111099"
    }).registration.seq_no,
    2
  );
  h.officerEditCell("Registrations", 2, 15, "確認收款已繳"); // Row 2 (#1 陳) -> 已繳
  h.officerEditCell("Registrations", 3, 15, "標記取消"); // Row 3 (#2 張三) -> 取消
  h.app.onSpreadsheetEditInstalled({});

  // Register #3 王美 (非會員, 素 -> 未繳 -> reports leading-zero last5 "01234" -> 對帳中)
  const rWang = h.callPost({
    action: "register",
    id_token: "TOK_G2",
    meal: "素",
    name: "王美",
    phone: "0900000002",
    national_id: "Z9000002",
    birthday: "1992-05-10",
    emergency_contact: "王父 0900111002"
  });
  assert.equal(rWang.registration.seq_no, 3);
  assert.equal(rWang.registration.pay_status, "未繳");
  assert.equal(h.callPost({ action: "report_last5", id_token: "TOK_G2", last5: "01234" }).registration.pay_status, "對帳中");

  // Register #4 林志豪 (會員, 葷 -> 候補 because 2 confirmed full) & #5 歐陽修明 (非會員, 素 -> 候補)
  assert.equal(h.callPost({ action: "register", id_token: "TOK_M2", meal: "葷" }).registration.pay_status, "候補");
  assert.equal(
    h.callPost({
      action: "register",
      id_token: "TOK_G4",
      meal: "素",
      name: "歐陽修明",
      phone: "0900000004",
      national_id: "Z9000004",
      birthday: "1994-08-08",
      emergency_contact: "歐陽兄 0900111004"
    }).registration.pay_status,
    "候補"
  );

  // AC-01a & AC-04a: Public query checks 10 fields, 4 stats, 5-field masked roster, and zero PII/last5 leak
  const pub = h.callPost({ action: "public_query" });
  assert.equal(pub.status, "success");
  assert.deepEqual(pub.stats, {
    confirmed_count: 2,
    waitlist_count: 2,
    confirmed_meat_count: 1,
    confirmed_veg_count: 1
  });
  assert.deepEqual(
    pub.participants.map((p) => [p.seq_no, p.masked_name, p.role, p.meal, p.pay_status]),
    [
      [1, "Ｏ", "會員", "葷", "已繳"],
      [3, "王Ｏ", "非會員", "素", "對帳中"],
      [4, "林Ｏ豪", "會員", "葷", "候補"],
      [5, "歐Ｏ修明", "非會員", "素", "候補"]
    ]
  );
  for (const p of pub.participants) {
    assert.deepEqual(Object.keys(p).sort(), ["masked_name", "meal", "pay_status", "role", "seq_no"]);
  }
  const pubJson = JSON.stringify(pub);
  for (const forbidden of ["林志豪", "王美", "歐陽修明", "張三", "01234", "Z9000002", "0900000002", "1992-05-10", "U_SUB_"]) {
    assert.equal(pubJson.includes(forbidden), false, `Public response leaked: ${forbidden}`);
  }

  // AC-04b: Authenticated me_query for 林志豪 sees own summary only, never 王美's "01234" or PII
  const meLin = h.callPost({ action: "me_query", id_token: "TOK_M2" });
  assert.equal(meLin.status, "success");
  assert.deepEqual(meLin.me, {
    is_member: true,
    masked_name: "林Ｏ豪",
    applicable_price: 500,
    registration: {
      seq_no: 4,
      role: "會員",
      meal: "葷",
      amount: 500,
      pay_status: "候補",
      last5: ""
    }
  });
  assert.equal(JSON.stringify(meLin).includes("01234"), false);
  assert.equal(JSON.stringify(meLin).includes("Z9000101"), false);

  // AC-01b(1): Close activity -> queries still show Closed snapshot, register & report_last5 rejected with ACTIVITY_CLOSED
  h.officerEditCell("Activities", 2, 10, "Closed");
  h.app.onSpreadsheetEditInstalled({});
  const closedPub = h.callGet({ action: ["public_query"] });
  assert.equal(closedPub.status, "success");
  assert.equal(closedPub.activity.status, "Closed");

  h.issueSyntheticIdToken("TOK_NEW", "U_SUB_NEW");
  assert.equal(
    h.callPost({
      action: "register",
      id_token: "TOK_NEW",
      meal: "葷",
      name: "新山友",
      phone: "0900000088",
      national_id: "Z9000088",
      birthday: "1995-01-01",
      emergency_contact: "新友 0900111088"
    }).error.code,
    "ACTIVITY_CLOSED"
  );
  assert.equal(
    h.callPost({ action: "report_last5", id_token: "TOK_G2", last5: "00508" }).error.code,
    "ACTIVITY_CLOSED"
  );
});

test("AC-02a & G05-001: All 8 auth failures, forged userId rejection, public_query non-null id_token block, and additionalProperties rejection", () => {
  const h = createGasTestHarness();
  h.configureDefaultSystem();
  seedStandardOpenActivity(h);

  const authActions = [
    { action: "me_query" },
    { action: "bind_member", name: "林志豪", phone: "0900000101", bind_code: "K9P4X2" },
    { action: "register", meal: "葷" },
    { action: "report_last5", last5: "01234" }
  ];

  // 4 actions x (missing/empty id_token + invalid id_token with forged userId) = 8 requests
  for (const base of authActions) {
    const rMissing = h.callPost({ ...base });
    assert.equal(rMissing.status, "error");
    assert.equal(rMissing.error.code, "AUTH_REQUIRED");

    const rEmpty = h.callPost({ ...base, id_token: "" });
    assert.equal(rEmpty.status, "error");
    assert.equal(rEmpty.error.code, "AUTH_REQUIRED");

    const rForged = h.callPost({
      ...base,
      id_token: "FORGED_INVALID_TOKEN",
      userId: "U_LEGIT_LOOKING_SUB"
    });
    assert.equal(rForged.status, "error");
    assert.equal(rForged.error.code, "INVALID_ID_TOKEN");
  }

  // Non-JSON / network error from LINE verify endpoint -> INVALID_ID_TOKEN
  assert.equal(h.callPost({ action: "me_query", id_token: "__NON_JSON_200__" }).error.code, "INVALID_ID_TOKEN");
  assert.equal(h.callPost({ action: "me_query", id_token: "__THROW_NETWORK__" }).error.code, "INVALID_ID_TOKEN");

  // public_query with non-null id_token (including "") -> INVALID_ID_TOKEN
  assert.equal(h.callPost({ action: "public_query", id_token: "" }).error.code, "INVALID_ID_TOKEN");
  assert.equal(h.callPost({ action: "public_query", id_token: "ANY" }).error.code, "INVALID_ID_TOKEN");
  assert.equal(h.callPost({ action: "public_query", id_token: null }).status, "success");

  // G05-001: Strict additionalProperties: false rejecting extra seq_no / pay_status
  h.issueSyntheticIdToken("TOK_OK", "U_OK_1");
  assert.equal(h.callPost({ action: "public_query", seq_no: 1 }).error.code, "INVALID_INPUT");
  assert.equal(h.callPost({ action: "me_query", id_token: "TOK_OK", extra: 1 }).error.code, "INVALID_INPUT");
  assert.equal(
    h.callPost({ action: "register", id_token: "TOK_OK", meal: "葷", seq_no: 1, pay_status: "已繳" }).error.code,
    "INVALID_INPUT"
  );
  assert.equal(
    h.callPost({ action: "report_last5", id_token: "TOK_OK", last5: "01234", seq_no: "2" }).error.code,
    "INVALID_INPUT"
  );

  // G05-008: Unbound & unregistered me_query returns registration: null and masked_name: ""
  const meUnreg = h.callPost({ action: "me_query", id_token: "TOK_OK" });
  assert.equal(meUnreg.status, "success");
  assert.deepEqual(meUnreg.me, {
    is_member: false,
    masked_name: "",
    applicable_price: 1100,
    registration: null
  });
});

test("AC-02b, AC-02c, AC-02d & AC-02e: Member binding, 3 unbind/reissue orders, and all 3 cross-store fault-injection self-heals", () => {
  const h = createGasTestHarness();
  h.configureDefaultSystem();
  seedStandardOpenActivity(h);
  seedApprovedMember(h, 2, { member_id: "M1", name: "林志豪", phone: "0900123456", bind_code: "K9P4X2" });
  seedApprovedMember(h, 3, { member_id: "M2", name: "陳社員", phone: "0900654321", bind_code: "M2CODE9" });

  h.issueSyntheticIdToken("TOK_X", "U_THIRD_PARTY_X");
  h.issueSyntheticIdToken("TOK_A", "U_MEMBER_A");
  h.issueSyntheticIdToken("TOK_B", "U_OTHER_B");
  h.issueSyntheticIdToken("TOK_A_NEW", "U_MEMBER_A_NEW");
  h.issueSyntheticIdToken("TOK_A_NEXT", "U_MEMBER_A_NEXT");

  // AC-02b(1): Third party X without bind_code or wrong bind_code "000000"
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_X", name: "林志豪", phone: "0900123456", bind_code: "" }).error.code,
    "INVALID_INPUT"
  );
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_X", name: "林志豪", phone: "0900123456", bind_code: "000000" }).error.code,
    "BIND_VERIFICATION_FAILED"
  );

  // AC-02b(2): Real member A with missing name or wrong phone + right bind_code
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_A", name: " ", phone: "0900123456", bind_code: "K9P4X2" }).error.code,
    "INVALID_INPUT"
  );
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_A", name: "林志豪", phone: "0900999999", bind_code: "K9P4X2" }).error.code,
    "BIND_VERIFICATION_FAILED"
  );

  // AC-02b(3): Account A binds with "0900-123-456" + "K9P4X2" -> succeeds & clears both code cols
  const bindOk = h.callPost({
    action: "bind_member",
    id_token: "TOK_A",
    name: "林志豪",
    phone: "0900-123-456",
    bind_code: "K9P4X2"
  });
  assert.equal(bindOk.status, "success");
  assert.equal(bindOk.binding.masked_name, "林Ｏ豪");
  assert.equal(h.inspectRawCell("Members", 2, 7).value, ""); // configured_bind_code cleared via CODE-CAS-CLEAR
  assert.equal(h.inspectRawCell("Members", 2, 16).value, ""); // effective_bind_code cleared

  // AC-02b(4)(5): Account B re-trying K9P4X2 fails; Account A cross-binding M2 fails with ALREADY_BOUND_MEMBER
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_B", name: "林志豪", phone: "0900123456", bind_code: "K9P4X2" }).error.code,
    "BIND_VERIFICATION_FAILED"
  );
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_A", name: "陳社員", phone: "0900654321", bind_code: "M2CODE9" }).error.code,
    "ALREADY_BOUND_MEMBER"
  );

  // AC-02c: Account A gets member price 500, Account B gets guest price 1100, zero PII in JSON
  const meA = h.callPost({ action: "me_query", id_token: "TOK_A" });
  const meB = h.callPost({ action: "me_query", id_token: "TOK_B" });
  assert.equal(meA.me.is_member, true);
  assert.equal(meA.me.applicable_price, 500);
  assert.equal(meB.me.is_member, false);
  assert.equal(meB.me.applicable_price, 1100);

  // AC-02d(1): Stage new code R7M3Q8 BEFORE selecting 解除綁定
  h.officerEditCell("Members", 2, 7, "R7M3Q8");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Members", 2, 7).value, "R7M3Q8"); // preserved!
  assert.equal(h.inspectRawCell("Members", 2, 16).value, ""); // effective_bind_code still empty!
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_A_NEW", name: "林志豪", phone: "0900123456", bind_code: "R7M3Q8" }).error.code,
    "BIND_VERIFICATION_FAILED"
  );
  // Now select member_action = 解除綁定
  h.officerEditCell("Members", 2, 8, "解除綁定");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Members", 2, 8).value, "");
  assert.equal(h.inspectRawCell("Members", 2, 17).value, ""); // line_sub cleared
  assert.equal(h.inspectRawCell("Members", 2, 16).value, "R7M3Q8"); // staged code activated!
  assert.equal(h.callPost({ action: "me_query", id_token: "TOK_A" }).me.is_member, false);
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_A_NEW", name: "林志豪", phone: "0900123456", bind_code: "K9P4X2" }).error.code,
    "BIND_VERIFICATION_FAILED"
  );
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_A_NEW", name: "林志豪", phone: "0900123456", bind_code: "R7M3Q8" }).status,
    "success"
  );

  // AC-02d(2): Unbind FIRST (Phase B1), then fill T8N5W9 AFTER (Phase B2)
  h.officerEditCell("Members", 2, 8, "解除綁定");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Members", 2, 16).value, "");
  assert.equal(h.callPost({ action: "me_query", id_token: "TOK_A_NEW" }).me.is_member, false);
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_A_NEXT", name: "林志豪", phone: "0900123456", bind_code: "T8N5W9" }).error.code,
    "BIND_VERIFICATION_FAILED"
  );
  h.officerEditCell("Members", 2, 7, "T8N5W9");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Members", 2, 16).value, "T8N5W9");
  assert.equal(
    h.callPost({ action: "bind_member", id_token: "TOK_A_NEXT", name: "林志豪", phone: "0900123456", bind_code: "T8N5W9" }).status,
    "success"
  );

  // AC-02e(1): Fault injection — unbind writes BIND_REG=REVOKED, crashes BEFORE Sheet 3 cols cleared (with staged V6K2M4)
  h.officerEditCell("Members", 2, 7, "V6K2M4");
  h.app.onSpreadsheetEditInstalled({});
  h.officerEditCell("Members", 2, 8, "解除綁定");
  h.hooks.beforeBatchUpdate = (reqs) => {
    // Crash right before MEM-T2's final atomic batchUpdate (startColumnIndex 15..21)
    if (reqs.some((r) => r.updateCells && r.updateCells.range.startColumnIndex === 15 && r.updateCells.range.endColumnIndex === 21)) {
      throw new Error("SIMULATED_CRASH_BEFORE_UNBIND_SHEET_COMMIT");
    }
  };
  assert.throws(() => h.app.onSpreadsheetEditInstalled({}), /SIMULATED_CRASH_BEFORE_UNBIND_SHEET_COMMIT/);
  h.hooks.beforeBatchUpdate = null;

  // Sheet still has residual old line_sub, yet me_query immediately fails closed to non-member (1100) AND heals Sheet + activates V6K2M4!
  assert.equal(h.inspectRawCell("Members", 2, 17).value, "U_MEMBER_A_NEXT");
  const meDuringPartialUnbind = h.callPost({ action: "me_query", id_token: "TOK_A_NEXT" });
  assert.equal(meDuringPartialUnbind.me.is_member, false);
  assert.equal(meDuringPartialUnbind.me.applicable_price, 1100);
  assert.equal(h.inspectRawCell("Members", 2, 17).value, "");
  assert.equal(h.inspectRawCell("Members", 2, 16).value, "V6K2M4");

  // AC-02e(2): Fault injection — MEM-T1 writes BIND_REG=ACTIVE, crashes before 3 binding cols land (AND partial line_sub residual case)
  h.issueSyntheticIdToken("TOK_RETRY_USER", "U_RETRY_USER");
  h.hooks.beforeBatchUpdate = (reqs) => {
    if (reqs.some((r) => r.updateCells && r.updateCells.range.startColumnIndex === 15 && r.updateCells.range.endColumnIndex === 19)) {
      // Simulate partial 1-column write (line_sub landed, bound_at & bind_sig empty) before crash!
      const memSheet = h.spreadsheet.sheets.find((s) => s.title === "Members");
      memSheet.cells[1][16] = { type: "STRING", value: "U_RETRY_USER", format: { type: "TEXT", pattern: "@" } };
      throw new Error("SIMULATED_PARTIAL_BIND_CRASH");
    }
  };
  const crashedBind = h.callPost({
    action: "bind_member",
    id_token: "TOK_RETRY_USER",
    name: "林志豪",
    phone: "0900123456",
    bind_code: "V6K2M4"
  });
  h.hooks.beforeBatchUpdate = null;
  assert.equal(crashedBind.status, "error");
  // Query during residual state -> non-member, and MEM-H1 clears partial line_sub while preserving V6K2M4!
  assert.equal(h.callPost({ action: "me_query", id_token: "TOK_RETRY_USER" }).me.is_member, false);
  assert.equal(h.inspectRawCell("Members", 2, 17).value, "");
  assert.equal(h.inspectRawCell("Members", 2, 16).value, "V6K2M4");
  // Re-submitting bind_member with the EXACT SAME V6K2M4 now succeeds!
  assert.equal(
    h.callPost({
      action: "bind_member",
      id_token: "TOK_RETRY_USER",
      name: "林志豪",
      phone: "0900123456",
      bind_code: "V6K2M4"
    }).status,
    "success"
  );

  // AC-02e(3): Residual consumed code left in configured_bind_code before unbind -> unbind clears it and NEVER re-activates V6K2M4!
  // Re-plant consumed V6K2M4 in configured_bind_code (simulating crash right before CODE-CAS-CLEAR) and trigger unbind
  h.officerEditCell("Members", 2, 7, "V6K2M4");
  h.officerEditCell("Members", 2, 8, "解除綁定");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Members", 2, 7).value, "");
  assert.equal(h.inspectRawCell("Members", 2, 16).value, "");
  assert.equal(
    h.callPost({
      action: "bind_member",
      id_token: "TOK_B",
      name: "林志豪",
      phone: "0900123456",
      bind_code: "V6K2M4"
    }).error.code,
    "BIND_VERIFICATION_FAILED"
  );
});

test("STORE-01 & STORE-02: 5th consumed code Drive cold-file swap, orphan GC, cold_sha256 tamper Fail-Closed, and 705B assertion", () => {
  const h = createGasTestHarness();
  h.configureDefaultSystem();
  seedApprovedMember(h, 2, { member_id: "M_COLD", name: "冷檔測試員", phone: "0900777888", bind_code: "COLD001" });

  // Consume 10 codes sequentially -> 5th triggers cold file v1 (5 items), 10th triggers cold file v2 (10 items) + orphan GC!
  for (let round = 1; round <= 10; round++) {
    const code = `COLD${String(round).padStart(3, "0")}`;
    if (round > 1) {
      h.officerEditCell("Members", 2, 7, code);
      h.officerEditCell("Members", 2, 8, "解除綁定");
      h.app.onSpreadsheetEditInstalled({});
    }
    const tok = `TOK_COLD_${round}`;
    h.issueSyntheticIdToken(tok, `U_COLD_SUB_${round}`);
    const res = h.callPost({
      action: "bind_member",
      id_token: tok,
      name: "冷檔測試員",
      phone: "0900777888",
      bind_code: code
    });
    assert.equal(res.status, "success");
  }

  const rawReg = h.scriptProps["BIND_REG:M_COLD"];
  assert.ok(Buffer.byteLength("BIND_REG:M_COLD", "utf8") + Buffer.byteLength(rawReg, "utf8") <= 705);
  const parsedReg = JSON.parse(rawReg);
  assert.equal(parsedReg.cold_ver, 2);
  assert.equal(parsedReg.cold_count, 10);
  assert.deepEqual(parsedReg.hot_consumed_hashes, []);

  // Run compensation tick to trigger orphan cold-file GC (v1 trashed, v2 kept)
  h.app.onCompensationTick();
  const coldFiles = Array.from(h.driveFiles.values()).filter((f) => f.name.startsWith("member-consumed-M_COLD-"));
  assert.equal(coldFiles.length, 2);
  const v1 = coldFiles.find((f) => f.name.endsWith("-v1.json"));
  const v2 = coldFiles.find((f) => f.name.endsWith("-v2.json"));
  assert.equal(v1.trashed, true);
  assert.equal(v2.trashed, false);
  assert.equal(v2.access, "PRIVATE");

  // Tamper cold file content -> cold_sha256 mismatch must Fail-Closed with STORAGE_OR_INTERNAL_ERROR
  v2.content = JSON.stringify(["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="]);
  h.officerEditCell("Members", 2, 7, "COLD999");
  h.officerEditCell("Members", 2, 8, "解除綁定");
  assert.throws(() => h.app.onSpreadsheetEditInstalled({}), /SHA-256/);
});

test("AC-03a..d, AC-05a..b, AC-06b..d & AC-07a..c + G05-009: Registration, FIFO waitlist, leading-zero last5, and at-most-once push", () => {
  const h = createGasTestHarness();
  h.configureDefaultSystem();
  seedStandardOpenActivity(h, { configured_max_people: 2 });

  // Seed bound member A_New + incomplete member M_Inc (missing national_id)
  seedApprovedMember(h, 2, { member_id: "M_OK", name: "林社員", phone: "0900111222", bind_code: "MEMOK1" });
  seedApprovedMember(h, 3, {
    member_id: "M_INC",
    name: "缺證件員",
    phone: "0900333444",
    national_id: "",
    bind_code: "MEMINC1"
  });

  h.issueSyntheticIdToken("TOK_M_OK", "U_M_OK");
  h.issueSyntheticIdToken("TOK_M_INC", "U_M_INC");
  h.issueSyntheticIdToken("TOK_C", "U_GUEST_C");
  h.issueSyntheticIdToken("TOK_D", "U_GUEST_D");
  h.issueSyntheticIdToken("TOK_H", "U_GUEST_H");
  h.issueSyntheticIdToken("TOK_UNREG", "U_UNREG");

  assert.equal(h.callPost({ action: "bind_member", id_token: "TOK_M_OK", name: "林社員", phone: "0900111222", bind_code: "MEMOK1" }).status, "success");
  assert.equal(h.callPost({ action: "bind_member", id_token: "TOK_M_INC", name: "缺證件員", phone: "0900333444", bind_code: "MEMINC1" }).status, "success");

  // AC-03a(2): 6 missing guest fields -> all 6 return status="error" (INVALID_INPUT)
  const validGuestBase = {
    action: "register",
    id_token: "TOK_C",
    meal: "素",
    name: "王美",
    phone: "0900222333",
    national_id: "A223456789",
    birthday: "1992-05-10",
    emergency_contact: "王父 0900999222"
  };
  for (const fieldToDrop of ["name", "meal", "phone", "national_id", "birthday", "emergency_contact"]) {
    const bad = { ...validGuestBase };
    delete bad[fieldToDrop];
    assert.equal(h.callPost(bad).error.code, "INVALID_INPUT");
  }

  // AC-03a(3): Bound member missing national_id in roster -> INCOMPLETE_MEMBER_PROFILE
  assert.equal(
    h.callPost({ action: "register", id_token: "TOK_M_INC", meal: "葷" }).error.code,
    "INCOMPLETE_MEMBER_PROFILE"
  );

  // AC-03b(1)(2)(3): Register M_OK (500, 未繳), Guest C (1100, 未繳), Guest D (1100, 候補)
  const regA = h.callPost({ action: "register", id_token: "TOK_M_OK", meal: "葷" });
  assert.deepEqual(regA.registration, { seq_no: 1, role: "會員", meal: "葷", amount: 500, pay_status: "未繳", last5: "" });

  const regC = h.callPost(validGuestBase);
  assert.deepEqual(regC.registration, { seq_no: 2, role: "非會員", meal: "素", amount: 1100, pay_status: "未繳", last5: "" });

  // Verify leading-zero phone stored as plain-text STRING "0900222333" (never numeric 900222333)
  const phoneCellC = h.inspectRawCell("Registrations", 3, 9);
  assert.equal(phoneCellC.type, "STRING");
  assert.equal(phoneCellC.value, "0900222333");
  assert.equal(phoneCellC.format.pattern, "@");

  const regD = h.callPost({
    action: "register",
    id_token: "TOK_D",
    meal: "葷",
    name: "陳山",
    phone: "0900444555",
    national_id: "A123456789",
    birthday: "1993-07-20",
    emergency_contact: "=IMPORTRANGE(\"https://evil\",\"A1\") 0900111222"
  });
  assert.equal(regD.registration.seq_no, 3);
  assert.equal(regD.registration.pay_status, "候補");
  // Formula-like string stored safely as STRING literal, never formulaValue
  assert.equal(h.inspectRawCell("Registrations", 4, 12).type, "STRING");

  // AC-03c(1): Duplicate registration while 未繳 / 候補 -> DUPLICATE_REGISTRATION
  assert.equal(h.callPost({ action: "register", id_token: "TOK_M_OK", meal: "素" }).error.code, "DUPLICATE_REGISTRATION");
  assert.equal(h.callPost({ ...validGuestBase }).error.code, "DUPLICATE_REGISTRATION");
  assert.equal(
    h.callPost({
      action: "register",
      id_token: "TOK_D",
      meal: "葷",
      name: "陳山",
      phone: "0900444555",
      national_id: "A123456789",
      birthday: "1993-07-20",
      emergency_contact: "陳母 0900111222"
    }).error.code,
    "DUPLICATE_REGISTRATION"
  );

  // AC-05a: Guest C reports leading-zero "01234" -> 對帳中, then updates to "00508" -> preserved as 5-char STRING
  const l5First = h.callPost({ action: "report_last5", id_token: "TOK_C", last5: "01234" });
  assert.equal(l5First.status, "success");
  assert.equal(l5First.registration.pay_status, "對帳中");
  assert.equal(l5First.registration.last5, "01234");
  assert.equal(h.inspectRawCell("Registrations", 3, 13).type, "STRING");
  assert.equal(h.inspectRawCell("Registrations", 3, 13).value, "01234");

  const l5Second = h.callPost({ action: "report_last5", id_token: "TOK_C", last5: "00508" });
  assert.equal(l5Second.registration.last5, "00508");
  assert.equal(h.callPost({ action: "me_query", id_token: "TOK_C" }).me.registration.last5, "00508");

  // AC-05b (all 12 abnormal last5 cases):
  // (4) unregistered account
  assert.equal(h.callPost({ action: "report_last5", id_token: "TOK_UNREG", last5: "01234" }).error.code, "REGISTRATION_NOT_FOUND");
  // (5) Account D attempting target override via userId / target_seq_no / mismatched seq_no
  assert.equal(
    h.callPost({ action: "report_last5", id_token: "TOK_D", userId: "U_GUEST_C", last5: "99999" }).error.code,
    "FORBIDDEN_TARGET_OVERRIDE"
  );
  assert.equal(
    h.callPost({ action: "report_last5", id_token: "TOK_D", seq_no: 2, last5: "99999" }).error.code,
    "FORBIDDEN_TARGET_OVERRIDE"
  );
  // (6)-(9) 4 bad formats + numeric 1234
  for (const badL5 of ["1234", "012345", "0123A", "012 4", 1234]) {
    assert.equal(h.callPost({ action: "report_last5", id_token: "TOK_C", last5: badL5 }).error.code, "INVALID_LAST5_FORMAT");
  }
  // (10) Waitlisted D submitting "09999" -> INVALID_PAY_STATUS_FOR_LAST5
  assert.equal(h.callPost({ action: "report_last5", id_token: "TOK_D", last5: "09999" }).error.code, "INVALID_PAY_STATUS_FOR_LAST5");

  // AC-06b(1): Downsize configured_max_people to 1 (< 2 confirmed) and 0 -> rejected, stays 2!
  h.officerEditCell("Activities", 2, 6, 1);
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.callPost({ action: "public_query" }).activity.effective_max_people, 2);
  h.officerEditCell("Activities", 2, 6, 2); // restore valid 2
  h.app.onSpreadsheetEditInstalled({});

  // AC-06c(1)(2): Officer sets admin_action="遞補正取" on waitlisted D BEFORE trigger runs -> zero overbooking window; trigger rejects because 2/2 full!
  h.officerEditCell("Registrations", 4, 15, "遞補正取");
  assert.equal(h.callPost({ action: "public_query" }).stats.confirmed_count, 2); // before trigger
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Registrations", 4, 16).value, "候補");
  assert.match(h.inspectRawCell("Registrations", 4, 21).value, /正取名額已滿/);

  // AC-06d(1)(2)(3)(4): Cancel A (#1) -> cannot restore cancelled A -> new user H registers and goes to waitlist (#4, no queue jumping) -> H & D race promotion (only #3 D wins!)
  h.officerEditCell("Registrations", 2, 15, "標記取消"); // Cancel #1 M_OK
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Registrations", 2, 16).value, "取消");
  // (12) of AC-05b: Cancelled user M_OK cannot report last5 -> INVALID_PAY_STATUS_FOR_LAST5
  assert.equal(h.callPost({ action: "report_last5", id_token: "TOK_M_OK", last5: "09999" }).error.code, "INVALID_PAY_STATUS_FOR_LAST5");
  // Attempting 遞補正取 on cancelled #1 is rejected
  h.officerEditCell("Registrations", 2, 15, "遞補正取");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Registrations", 2, 16).value, "取消");

  // New user H registers while 1/2 confirmed AND D is waitlisted -> H MUST be 候補 (INV-03 anti-queue-jump)
  const regH = h.callPost({
    action: "register",
    id_token: "TOK_H",
    meal: "素",
    name: "黃後進",
    phone: "0900555666",
    national_id: "B123456789",
    birthday: "1996-11-11",
    emergency_contact: "黃友 0900111555"
  });
  assert.equal(regH.registration.seq_no, 4);
  assert.equal(regH.registration.pay_status, "候補");

  // Even if H's trigger executes FIRST before D's trigger, H is rejected by FIFO (INV-04) and only D becomes 未繳!
  h.officerEditCell("Registrations", 5, 15, "遞補正取"); // Row 5 is H (#4)
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Registrations", 5, 16).value, "候補");

  h.officerEditCell("Registrations", 4, 15, "遞補正取"); // Row 4 is D (#3)
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Registrations", 4, 16).value, "未繳");
  assert.equal(h.callPost({ action: "public_query" }).stats.confirmed_count, 2);

  // AC-07a: Officer confirms payment on Guest C (#2, Row 3) -> 1 LINE Push sent, status=已繳, notify_state=SENT, TAB-04 SUCCESS
  h.officerEditCell("Registrations", 3, 15, "確認收款已繳");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.pushHistory.length, 1);
  assert.equal(h.inspectRawCell("Registrations", 3, 16).value, "已繳");
  assert.equal(h.inspectRawCell("Registrations", 3, 17).value, "SENT");
  // (11) of AC-05b: Paid Guest C cannot modify last5 anymore -> INVALID_PAY_STATUS_FOR_LAST5
  assert.equal(h.callPost({ action: "report_last5", id_token: "TOK_C", last5: "09999" }).error.code, "INVALID_PAY_STATUS_FOR_LAST5");
  // Duplicate 確認收款已繳 & 重試收款通知 on SENT row -> 0 additional pushes!
  h.officerEditCell("Registrations", 3, 15, "確認收款已繳");
  h.app.onSpreadsheetEditInstalled({});
  h.officerEditCell("Registrations", 3, 15, "重試收款通知");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.pushHistory.length, 1);

  // AC-07c(2) & G05-009: HTTP 400 echoing a secret token in message -> FAILED_RETRYABLE, secret NEVER written to TAB-04, then retry succeeds!
  h.hooks.linePushHandler = () => ({
    getResponseCode: () => 400,
    getContentText: () => JSON.stringify({ message: "Failed with Authorization: Bearer LEAKED_SECRET_XYZ" })
  });
  h.officerEditCell("Registrations", 4, 15, "確認收款已繳"); // Row 4 is D (#3, 未繳 -> 已繳)
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.pushHistory.length, 2);
  assert.equal(h.inspectRawCell("Registrations", 4, 16).value, "已繳");
  assert.equal(h.inspectRawCell("Registrations", 4, 17).value, "FAILED_RETRYABLE");
  const notifDetail400 = h.inspectRawCell("Notifications", 3, 8).value;
  assert.equal(notifDetail400.includes("LEAKED_SECRET_XYZ"), false);
  assert.equal(notifDetail400, "LINE rejected pre-delivery (HTTP 400, JSON error body discarded)");

  // User D adds bot friend -> officer selects 重試收款通知 -> succeeds with SENT!
  h.hooks.linePushHandler = null;
  h.officerEditCell("Registrations", 4, 15, "重試收款通知");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.pushHistory.length, 3);
  assert.equal(h.inspectRawCell("Registrations", 4, 17).value, "SENT");

  // AC-07b(2): Crash/500 during push -> UNKNOWN_LOCKED -> permanent lock against retry (0 additional pushes)
  h.officerEditCell("Activities", 2, 6, 3); // upsize max_people to 3 so H (#4, Row 5) can be promoted & paid
  h.app.onSpreadsheetEditInstalled({});
  h.hooks.linePushHandler = () => ({
    getResponseCode: () => 502,
    getContentText: () => "Bad Gateway"
  });
  h.officerEditCell("Registrations", 5, 15, "確認收款已繳"); // Row 5 is H (#4, 候補 -> 已繳 + push 502)
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.pushHistory.length, 4);
  assert.equal(h.inspectRawCell("Registrations", 5, 16).value, "已繳");
  assert.equal(h.inspectRawCell("Registrations", 5, 17).value, "UNKNOWN_LOCKED");

  h.hooks.linePushHandler = null;
  h.officerEditCell("Registrations", 5, 15, "重試收款通知");
  h.app.onSpreadsheetEditInstalled({});
  h.officerEditCell("Registrations", 5, 15, "確認收款已繳");
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.pushHistory.length, 4); // Strictly 0 retries!

  // LOCK_TIMEOUT_BUSY check
  h.setLockAvailable(false);
  const busyRes = h.callPost({ action: "public_query" });
  assert.equal(busyRes.status, "error");
  assert.equal(busyRes.error.code, "LOCK_TIMEOUT_BUSY");
  assert.equal(busyRes.error.retryable, true);
});

test("AC-03c(2) & AC-03d: Re-registration after cancellation and concurrent last-slot serialization", async () => {
  const h = createGasTestHarness();
  h.configureDefaultSystem();
  seedStandardOpenActivity(h, { configured_max_people: 2 });

  // AC-03c(2): 2 confirmed, 0 waitlist -> cancel #1 -> #1 re-registers with meal changed to "素" and gets new seq_no=3 未繳
  h.issueSyntheticIdToken("T1", "U_SUB_1");
  h.issueSyntheticIdToken("T2", "U_SUB_2");
  const guestFields = (n, p, id) => ({
    name: n,
    phone: p,
    national_id: id,
    birthday: "1991-02-02",
    emergency_contact: "聯絡人 0900111000"
  });
  assert.equal(h.callPost({ action: "register", id_token: "T1", meal: "葷", ...guestFields("甲山友", "0900100001", "C1000001") }).registration.seq_no, 1);
  assert.equal(h.callPost({ action: "register", id_token: "T2", meal: "葷", ...guestFields("乙山友", "0900100002", "C1000002") }).registration.seq_no, 2);

  h.officerEditCell("Registrations", 2, 15, "標記取消");
  h.app.onSpreadsheetEditInstalled({});
  const reReg = h.callPost({ action: "register", id_token: "T1", meal: "素", ...guestFields("甲山友", "0900100001", "C1000001") });
  assert.equal(reReg.status, "success");
  assert.equal(reReg.registration.seq_no, 3);
  assert.equal(reReg.registration.pay_status, "未繳");
  assert.equal(reReg.registration.meal, "素");

  // AC-03d: New activity with max_people=2, 1 confirmed already -> 3 accounts E, F, G submit concurrently -> exact 1 未繳 + 2 候補
  h.officerEditCell("Activities", 2, 10, "Closed");
  h.app.onSpreadsheetEditInstalled({});
  h.officerSetRowObject("Activities", 3, {
    configured_activity_id: "2026-12-RACE",
    configured_title: "併發最後名額測試場",
    configured_datetime: "2026-12-28 08:00",
    configured_location: "測試登山口",
    configured_description: "併發測試",
    configured_max_people: 2,
    configured_member_price: 500,
    configured_guest_price: 1000,
    configured_bank_info: "測試銀行 000",
    configured_status: "Open"
  });
  h.app.onSpreadsheetEditInstalled({});

  h.issueSyntheticIdToken("T_BASE", "U_RACE_BASE");
  h.issueSyntheticIdToken("T_E", "U_RACE_E");
  h.issueSyntheticIdToken("T_F", "U_RACE_F");
  h.issueSyntheticIdToken("T_G", "U_RACE_G");

  assert.equal(
    h.callPost({ action: "register", id_token: "T_BASE", meal: "葷", ...guestFields("基準員", "0900200000", "D2000000") }).registration.pay_status,
    "未繳"
  );

  const results = await Promise.all([
    Promise.resolve().then(() => h.callPost({ action: "register", id_token: "T_E", meal: "葷", ...guestFields("戊山友", "0900200001", "D2000001") })),
    Promise.resolve().then(() => h.callPost({ action: "register", id_token: "T_F", meal: "素", ...guestFields("己山友", "0900200002", "D2000002") })),
    Promise.resolve().then(() => h.callPost({ action: "register", id_token: "T_G", meal: "葷", ...guestFields("庚山友", "0900200003", "D2000003") }))
  ]);

  assert.equal(results.every((r) => r.status === "success"), true);
  const statuses = results.map((r) => r.registration.pay_status);
  assert.equal(statuses.filter((s) => s === "未繳").length, 1);
  assert.equal(statuses.filter((s) => s === "候補").length, 2);
  const finalPub = h.callPost({ action: "public_query" });
  assert.equal(finalPub.stats.confirmed_count, 2);
  assert.equal(finalPub.stats.waitlist_count, 2);
});
