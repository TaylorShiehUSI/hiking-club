import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGasTestHarness } from "./gas-mock-harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// Lightweight Draft 2020-12 subset validator supporting $defs, $ref, type, const, enum, required, additionalProperties, properties, items, minLength, maxLength, minimum, maximum, pattern, oneOf
function validateAgainstJsonSchema(instance, schema, defsByUri) {
  if (schema.$ref) {
    const ref = schema.$ref;
    const hashIdx = ref.indexOf("#/$defs/");
    assert.notEqual(hashIdx, -1, `Unsupported $ref: ${ref}`);
    const defName = ref.slice(hashIdx + 8);
    const targetDef = defsByUri.get(defName);
    assert.ok(targetDef, `Missing $defs.${defName}`);
    return validateAgainstJsonSchema(instance, targetDef, defsByUri);
  }

  if (schema.oneOf) {
    const matched = schema.oneOf.filter((sub) => {
      try {
        validateAgainstJsonSchema(instance, sub, defsByUri);
        return true;
      } catch {
        return false;
      }
    });
    assert.equal(matched.length, 1, `Expected exact 1 oneOf match for ${JSON.stringify(instance)}`);
    return;
  }

  if (Object.prototype.hasOwnProperty.call(schema, "const")) {
    assert.equal(instance, schema.const);
  }
  if (schema.enum) {
    assert.ok(schema.enum.includes(instance), `Value ${instance} not in enum`);
  }

  if (schema.type === "null") {
    assert.equal(instance, null);
    return;
  }
  if (schema.type === "boolean") {
    assert.equal(typeof instance, "boolean");
    return;
  }
  if (schema.type === "integer") {
    assert.equal(typeof instance, "number");
    assert.equal(Number.isInteger(instance), true);
    if (schema.minimum !== undefined) assert.ok(instance >= schema.minimum);
    if (schema.maximum !== undefined) assert.ok(instance <= schema.maximum);
    return;
  }
  if (schema.type === "string") {
    assert.equal(typeof instance, "string");
    if (schema.minLength !== undefined) assert.ok(instance.length >= schema.minLength);
    if (schema.maxLength !== undefined) assert.ok(instance.length <= schema.maxLength);
    if (schema.pattern !== undefined) {
      const re = new RegExp(schema.pattern, "u");
      assert.equal(re.test(instance), true, `String "${instance}" failed pattern ${schema.pattern}`);
    }
    return;
  }
  if (schema.type === "array") {
    assert.equal(Array.isArray(instance), true);
    if (schema.minItems !== undefined) assert.ok(instance.length >= schema.minItems);
    if (schema.maxItems !== undefined) assert.ok(instance.length <= schema.maxItems);
    if (schema.items) {
      for (const item of instance) {
        validateAgainstJsonSchema(item, schema.items, defsByUri);
      }
    }
    return;
  }
  if (schema.type === "object") {
    assert.equal(typeof instance === "object" && instance !== null && !Array.isArray(instance), true);
    for (const reqKey of schema.required || []) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(instance, reqKey),
        true,
        `Missing required key "${reqKey}"`
      );
    }
    const props = schema.properties || {};
    for (const k of Object.keys(instance)) {
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        validateAgainstJsonSchema(instance[k], props[k], defsByUri);
      } else if (schema.additionalProperties === false) {
        assert.fail(`Unexpected additional property "${k}"`);
      }
    }
  }
}

function loadSchemasFromGate5Doc() {
  const md = fs.readFileSync(path.join(repoRoot, "docs", "05-interfaces.md"), "utf8");
  const re = /^\s*```json\r?\n([\s\S]*?)\r?\n\s*```/gm;
  const byTitle = new Map();
  const defs = new Map();
  let m;
  while ((m = re.exec(md)) !== null) {
    const obj = JSON.parse(m[1]);
    if (obj.$defs) {
      for (const [k, v] of Object.entries(obj.$defs)) defs.set(k, v);
    }
    if (obj.title) {
      byTitle.set(obj.title, obj);
    }
  }
  return { byTitle, defs };
}

test("Contract Drift Proof: Live gas/Code.gs responses validate 100% against docs/05-interfaces.md Draft 2020-12 JSON Schemas", () => {
  const { byTitle, defs } = loadSchemasFromGate5Doc();
  const h = createGasTestHarness();
  h.configureDefaultSystem();

  // 1. HealthSuccessResponse
  const healthRes = h.callGet({ mode: ["health"] });
  validateAgainstJsonSchema(healthRes, byTitle.get("HealthSuccessResponse"), defs);

  // 2. ErrorResponse on NO_ACTIVE_ACTIVITY
  const errNoAct = h.callPost({ action: "public_query" });
  validateAgainstJsonSchema(errNoAct, defs.get("ErrorResponse"), defs);

  // Seed Open activity + Member
  h.officerSetRowObject("Activities", 2, {
    configured_activity_id: "2026-12-SCHEMA",
    configured_title: "Schema 契約驗證山行",
    configured_datetime: "2026-12-30 07:00",
    configured_location: "測試集合點",
    configured_description: "契約測試說明",
    configured_max_people: 3,
    configured_member_price: 500,
    configured_guest_price: 1100,
    configured_bank_info: "測試銀行 000",
    configured_status: "Open"
  });
  h.officerSetRowObject("Members", 2, {
    configured_member_id: "M_SCH_1",
    configured_name: "𠮷野家", // Supplementary-plane surrogate pair CJK char!
    configured_phone: "0900321654",
    configured_national_id: "Z9003216",
    configured_birthday: "1990-10-10",
    configured_emergency_contact: "聯絡人 0900111222",
    configured_bind_code: "SCHCODE1"
  });
  h.app.onSpreadsheetEditInstalled({});

  // Verify ActivityEffectiveSnapshot & MemberEffectiveSnapshot cell JSON against Section 2.5 schemas!
  const actSnapObj = JSON.parse(h.inspectRawCell("Activities", 2, 11).value);
  const memSnapObj = JSON.parse(h.inspectRawCell("Members", 2, 9).value);
  validateAgainstJsonSchema(actSnapObj, byTitle.get("ActivityEffectiveSnapshot"), defs);
  validateAgainstJsonSchema(memSnapObj, byTitle.get("MemberEffectiveSnapshot"), defs);

  // 3. MeQuerySuccessResponse with registration === null
  h.issueSyntheticIdToken("TOK_SCH_1", "U_SCH_1");
  const meNullRes = h.callPost({ action: "me_query", id_token: "TOK_SCH_1" });
  validateAgainstJsonSchema(meNullRes, byTitle.get("MeQuerySuccessResponse"), defs);

  // 4. BindMemberSuccessResponse (also tests surrogate-pair masking "𠮷野家" -> "𠮷Ｏ家"!)
  const bindRes = h.callPost({
    action: "bind_member",
    id_token: "TOK_SCH_1",
    name: "𠮷野家",
    phone: "0900321654",
    bind_code: "SCHCODE1"
  });
  assert.equal(bindRes.binding.masked_name, "𠮷Ｏ家");
  validateAgainstJsonSchema(bindRes, byTitle.get("BindMemberSuccessResponse"), defs);
  validateAgainstJsonSchema(JSON.parse(h.scriptProps["BIND_REG:M_SCH_1"]), byTitle.get("BindRegistryRecord"), defs);

  // 5. RegisterSuccessResponse
  const regRes = h.callPost({ action: "register", id_token: "TOK_SCH_1", meal: "葷" });
  validateAgainstJsonSchema(regRes, byTitle.get("RegisterSuccessResponse"), defs);

  // 6. ReportLast5SuccessResponse
  const l5Res = h.callPost({ action: "report_last5", id_token: "TOK_SCH_1", last5: "00508", seq_no: 1 });
  validateAgainstJsonSchema(l5Res, byTitle.get("ReportLast5SuccessResponse"), defs);

  // 7. PublicQuerySuccessResponse & MeQuerySuccessResponse with registration !== null
  const pubRes = h.callPost({ action: "public_query" });
  validateAgainstJsonSchema(pubRes, byTitle.get("PublicQuerySuccessResponse"), defs);
  const meRegRes = h.callPost({ action: "me_query", id_token: "TOK_SCH_1" });
  validateAgainstJsonSchema(meRegRes, byTitle.get("MeQuerySuccessResponse"), defs);
});

test("CMD-C1 Crash Recovery (PRE_CAS / CLAIMED / SENDING), Concurrent CAS-CLEAR Loop, ACT-H1 Mirror Heal & 300-Member Cap", () => {
  const h = createGasTestHarness();
  h.configureDefaultSystem();

  // 1. ACT-H1 Mirror Crash Self-Heal: Crash right after Step 1 single-cell effective_snapshot_json write before mirror cols L..V land
  h.officerSetRowObject("Activities", 2, {
    configured_activity_id: "2026-12-HEAL",
    configured_title: "鏡像自癒測試場",
    configured_datetime: "2026-12-31 07:00",
    configured_location: "測試站",
    configured_description: "說明",
    configured_max_people: 5,
    configured_member_price: 500,
    configured_guest_price: 1000,
    configured_bank_info: "銀行 000",
    configured_status: "Open"
  });
  h.hooks.beforeBatchUpdate = (reqs) => {
    if (reqs.some((r) => r.updateCells && r.updateCells.range.startColumnIndex === 11 && r.updateCells.range.endColumnIndex === 22)) {
      throw new Error("CRASH_BEFORE_ACTIVITY_MIRRORS");
    }
  };
  assert.throws(() => h.app.onSpreadsheetEditInstalled({}), /CRASH_BEFORE_ACTIVITY_MIRRORS/);
  h.hooks.beforeBatchUpdate = null;

  // Before heal, mirror Col L (col 12) is still empty, yet public_query reads Col K snapshot cleanly AND heals Col L..U!
  assert.equal(h.inspectRawCell("Activities", 2, 12).value, "");
  const pubAfterHeal = h.callPost({ action: "public_query" });
  assert.equal(pubAfterHeal.status, "success");
  assert.equal(pubAfterHeal.activity.title, "鏡像自癒測試場");
  assert.equal(h.inspectRawCell("Activities", 2, 12).value, "2026-12-HEAL");
  assert.equal(h.inspectRawCell("Activities", 2, 21).value, "Open");

  // 2. Interrupted in-lock SENDING push crash (360s hard termination simulation) -> Step 0 recovers to UNKNOWN_LOCKED with 0 extra HTTP pushes!
  h.issueSyntheticIdToken("TOK_CRASH_PUSH", "U_CRASH_PUSH");
  h.callPost({
    action: "register",
    id_token: "TOK_CRASH_PUSH",
    meal: "葷",
    name: "推播中斷員",
    phone: "0900111999",
    national_id: "E123456789",
    birthday: "1990-06-06",
    emergency_contact: "友 0900111000"
  });

  h.hooks.linePushHandler = () => {
    // Simulate GAS 360s execution hard kill mid-HTTP call (so Phase 3 never runs, leaving CLAIMED + SENDING + pre_epoch)
    throw new Error("__HARD_TERMINATION__");
  };
  // Intercept Phase 3 batchUpdate to simulate process death before Phase 3 commits
  h.hooks.beforeBatchUpdate = (reqs) => {
    if (
      reqs.length >= 2 &&
      reqs[0].updateCells &&
      reqs[0].updateCells.range.startColumnIndex === 15 &&
      reqs[0].updateCells.range.endColumnIndex === 21
    ) {
      throw new Error("GAS_360S_HARD_KILL_DURING_PUSH");
    }
  };
  h.officerEditCell("Registrations", 2, 15, "確認收款已繳");
  assert.throws(() => h.app.onSpreadsheetEditInstalled({}), /GAS_360S_HARD_KILL_DURING_PUSH/);
  h.hooks.beforeBatchUpdate = null;
  h.hooks.linePushHandler = null;

  assert.equal(h.pushHistory.length, 1);
  assert.equal(h.inspectRawCell("Registrations", 2, 17).value, "SENDING"); // stuck in SENDING with CLAIMED journal

  // Next request/tick enters Global Lock Step 0 -> converges SENDING to UNKNOWN_LOCKED with ZERO outbound HTTP push and clears admin_action!
  h.app.onCompensationTick();
  assert.equal(h.pushHistory.length, 1); // Strictly 0 additional pushes!
  assert.equal(h.inspectRawCell("Registrations", 2, 16).value, "已繳");
  assert.equal(h.inspectRawCell("Registrations", 2, 17).value, "UNKNOWN_LOCKED");
  assert.equal(h.inspectRawCell("Registrations", 2, 15).value, ""); // token cleared via CAS-CLEAR
  assert.equal(h.inspectRawCell("Notifications", 2, 7).value, "EXEC_TERMINATED_RECOVERY");

  // 3. Concurrent officer command edit during in-flight execution (CAS-CLEAR returns occurrencesChanged == 0 -> preserved & executed in same lock!)
  h.issueSyntheticIdToken("TOK_CONC_CMD", "U_CONC_CMD");
  h.callPost({
    action: "register",
    id_token: "TOK_CONC_CMD",
    meal: "素",
    name: "併發指令員",
    phone: "0900222999",
    national_id: "F123456789",
    birthday: "1992-07-07",
    emergency_contact: "友 0900111000"
  });
  // Row 3 is #2 (未繳). Officer first selects "確認收款已繳", and WHILE push is running (after CAS_LOCK released), officer changes Col O to "標記取消"!
  h.hooks.linePushHandler = () => {
    h.officerEditCell("Registrations", 3, 15, "標記取消");
    return {
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({ sentMessages: [{ id: "m_ok" }] })
    };
  };
  h.officerEditCell("Registrations", 3, 15, "確認收款已繳");
  h.app.onSpreadsheetEditInstalled({});
  h.hooks.linePushHandler = null;

  // CAS-CLEAR saw "標記取消" != "⏳處理中#<uuid>" (occurrencesChanged == 0), preserved "標記取消", looped in same lock, and executed "標記取消"!
  assert.equal(h.inspectRawCell("Registrations", 3, 16).value, "取消");
  assert.equal(h.inspectRawCell("Registrations", 3, 15).value, "");

  // 4. Pre-admission 300-member capacity guard: when 300 BIND_REG:* keys exist, 301st new member is Fail-Closed rejected!
  for (let i = 1; i <= 300; i++) {
    const mid = `M_CAP_${String(i).padStart(3, "0")}`;
    h.scriptProps[`BIND_REG:${mid}`] = JSON.stringify({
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
    });
  }
  h.officerSetRowObject("Members", 2, {
    configured_member_id: "M_CAP_301",
    configured_name: "超額第301員",
    configured_phone: "0900999301",
    configured_bind_code: "OVER301"
  });
  h.app.onSpreadsheetEditInstalled({});
  assert.equal(h.inspectRawCell("Members", 2, 9).value, ""); // effective_member_snapshot_json remains empty (rejected!)
  assert.match(h.inspectRawCell("Members", 2, 21).value, /REJECTED[\s\S]*300/);
});
