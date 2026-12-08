import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const gasModule = require("../gas/Code.gs");

function colLetterToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseA1Range(a1) {
  const bang = a1.indexOf("!");
  const sheetTitle = a1.slice(0, bang).replace(/^'|'$/g, "");
  const ref = a1.slice(bang + 1);
  const parts = ref.split(":");
  const m1 = /^([A-Z]+)(\d+)?$/.exec(parts[0]);
  const m2 = parts[1] ? /^([A-Z]+)(\d+)?$/.exec(parts[1]) : m1;
  const startCol = colLetterToIndex(m1[1]);
  const startRow = m1[2] ? Number(m1[2]) - 1 : 0;
  const endCol = colLetterToIndex(m2[1]) + 1;
  const endRow = m2[2] ? Number(m2[2]) : null;
  return { sheetTitle, startRow, endRow, startCol, endCol };
}

function deepClone(v) {
  return JSON.parse(JSON.stringify(v));
}

export function createGasTestHarness(options = {}) {
  const ownerEmail = options.ownerEmail || "gas-owner@hiking-club.test";
  const officerEmail = options.officerEmail || "officer@hiking-club.test";
  const spreadsheetId = options.spreadsheetId || "1TestIsolatedSheetId_000001";
  const channelId = options.channelId || "2006000001";
  const accessToken = options.accessToken || "SYNTHETIC_TEST_LINE_ACCESS_TOKEN_DO_NOT_USE";
  const hmacSecret = options.hmacSecret || "SYNTHETIC_TEST_HMAC_SECRET_KEY_32BYTES_MIN_01";
  const buildVersion = options.buildVersion || "git-gate06-test-v1";

  let currentTimeMs = options.initialTimeMs || Date.parse("2026-12-08T10:00:00.000Z");
  let lockAvailable = true;
  let nextSheetId = 100;
  let nextProtectedRangeId = 5000;
  let nextFileId = 1;

  // Hooks for fault-injection & concurrency tests
  const hooks = {
    beforeBatchUpdate: null,
    afterBatchUpdate: null,
    onSetProperty: null,
    linePushHandler: null
  };

  // ScriptProperties store
  const scriptProps = {};

  // Private Drive store (includes spreadsheet file metadata + cold archive files)
  const driveFiles = new Map();
  const ACCESS_PRIVATE = "PRIVATE";
  const PERM_NONE = "NONE";

  function registerDriveFile(id, name, content, access = ACCESS_PRIVATE, permission = PERM_NONE) {
    const fileRecord = {
      id,
      name,
      content,
      access,
      permission,
      trashed: false
    };
    driveFiles.set(id, fileRecord);
    return makeDriveFileHandle(fileRecord);
  }

  function makeDriveFileHandle(rec) {
    return {
      getId: () => rec.id,
      getName: () => rec.name,
      isTrashed: () => rec.trashed,
      setTrashed: (flag) => {
        rec.trashed = Boolean(flag);
      },
      setSharing: (acc, perm) => {
        rec.access = acc;
        rec.permission = perm;
      },
      getSharingAccess: () => rec.access,
      getSharingPermission: () => rec.permission,
      setContent: (newContent) => {
        rec.content = String(newContent);
      },
      getBlob: () => ({
        getDataAsString: () => rec.content
      })
    };
  }

  // Register the spreadsheet itself in simulated Drive
  registerDriveFile(spreadsheetId, "HikingClub-Test-Sheet", "", "ANYONE_WITH_LINK", "VIEW");

  // In-memory Google Spreadsheet model
  const spreadsheet = {
    spreadsheetId,
    sheets: [
      {
        sheetId: 1,
        title: "Sheet1",
        rowCount: 100,
        columnCount: 26,
        cells: [],
        colFormats: {},
        validations: [],
        protectedRanges: []
      }
    ]
  };

  function ensureCellMatrix(sheet) {
    while (sheet.cells.length < sheet.rowCount) {
      sheet.cells.push([]);
    }
  }

  function getCellObj(sheet, r, c) {
    ensureCellMatrix(sheet);
    if (!sheet.cells[r]) sheet.cells[r] = [];
    if (!sheet.cells[r][c]) {
      const fmt = sheet.colFormats[c] || { type: "TEXT", pattern: "@" };
      sheet.cells[r][c] = { type: "EMPTY", value: "", format: deepClone(fmt) };
    }
    return sheet.cells[r][c];
  }

  function formatCellForDisplay(cell) {
    if (!cell || cell.type === "EMPTY") return "";
    if (cell.type === "STRING") return cell.value;
    if (cell.type === "NUMBER") {
      if (cell.format && cell.format.type === "NUMBER" && cell.format.pattern === "0") {
        return String(Math.round(cell.value));
      }
      return String(cell.value);
    }
    return String(cell.value);
  }

  function unformattedCellValue(cell) {
    if (!cell || cell.type === "EMPTY") return "";
    return cell.value;
  }

  function findSheetById(id) {
    return spreadsheet.sheets.find((s) => s.sheetId === id) || null;
  }

  function findSheetByTitle(title) {
    return spreadsheet.sheets.find((s) => s.title === title) || null;
  }

  function isCellProtectedFromActor(sheet, row0, col0, actorEmail) {
    for (const pr of sheet.protectedRanges) {
      if (pr.warningOnly) continue;
      const editors = (pr.editors && Array.isArray(pr.editors.users)) ? pr.editors.users : [];
      if (editors.includes(actorEmail)) continue;
      const rng = pr.range || {};
      if (rng.sheetId !== undefined && rng.sheetId !== sheet.sheetId) continue;
      const rStart = rng.startRowIndex !== undefined ? rng.startRowIndex : 0;
      const rEnd = rng.endRowIndex !== undefined ? rng.endRowIndex : Infinity;
      const cStart = rng.startColumnIndex !== undefined ? rng.startColumnIndex : 0;
      const cEnd = rng.endColumnIndex !== undefined ? rng.endColumnIndex : Infinity;
      if (row0 >= rStart && row0 < rEnd && col0 >= cStart && col0 < cEnd) {
        return pr.description || "PROTECTED_RANGE";
      }
    }
    return null;
  }

  // Simulated authorized Club Officer UI edit (enforces Hard Range Protection!)
  function officerEditCell(sheetTitle, row1Based, col1Based, rawVal, actor = officerEmail) {
    const sh = findSheetByTitle(sheetTitle);
    if (!sh) throw new Error(`Unknown sheet: ${sheetTitle}`);
    const r0 = row1Based - 1;
    const c0 = col1Based - 1;
    const blockedBy = isCellProtectedFromActor(sh, r0, c0, actor);
    if (blockedBy) {
      const err = new Error(`PERMISSION_DENIED: Cell ${sheetTitle}!R${row1Based}C${col1Based} is protected by ${blockedBy}`);
      err.code = "PERMISSION_DENIED";
      throw err;
    }
    while (sh.rowCount <= r0) sh.rowCount++;
    ensureCellMatrix(sh);
    const prevCell = getCellObj(sh, r0, c0);
    const fmt = deepClone(prevCell.format || sh.colFormats[c0] || { type: "TEXT", pattern: "@" });
    if (rawVal === "" || rawVal === null || rawVal === undefined) {
      sh.cells[r0][c0] = { type: "EMPTY", value: "", format: fmt };
    } else if (typeof rawVal === "number") {
      sh.cells[r0][c0] = { type: "NUMBER", value: rawVal, format: fmt };
    } else {
      sh.cells[r0][c0] = { type: "STRING", value: String(rawVal), format: fmt };
    }
  }

  function officerSetRowObject(sheetTitle, row1Based, colValuesByHeader) {
    const sh = findSheetByTitle(sheetTitle);
    if (!sh) throw new Error(`Unknown sheet: ${sheetTitle}`);
    for (let c = 0; c < sh.columnCount; c++) {
      const header = formatCellForDisplay(getCellObj(sh, 0, c));
      if (Object.prototype.hasOwnProperty.call(colValuesByHeader, header)) {
        officerEditCell(sheetTitle, row1Based, c + 1, colValuesByHeader[header]);
      }
    }
  }

  // Valid synthetic LINE id_tokens registry
  const validTokens = new Map();
  function issueSyntheticIdToken(tokenStr, sub, opts = {}) {
    validTokens.set(tokenStr, {
      iss: opts.iss || "https://access.line.me",
      sub,
      aud: opts.aud || channelId,
      exp: opts.exp !== undefined ? opts.exp : Math.floor((currentTimeMs + 3600 * 1000) / 1000),
      iat: opts.iat !== undefined ? opts.iat : Math.floor(currentTimeMs / 1000),
      ...(opts.extraClaims || {})
    });
  }

  const pushHistory = [];
  const triggers = [];

  const env = {
    nowFn: () => new Date(currentTimeMs),
    Session: {
      getEffectiveUser: () => ({ getEmail: () => ownerEmail })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ ...scriptProps }),
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(scriptProps, k) ? scriptProps[k] : null),
        setProperty: (k, v) => {
          if (hooks.onSetProperty) hooks.onSetProperty(k, String(v));
          scriptProps[k] = String(v);
        },
        deleteProperty: (k) => {
          delete scriptProps[k];
        }
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: (_ms) => {
          if (!lockAvailable) {
            throw new Error("Could not obtain lock within 30000 milliseconds.");
          }
          return undefined; // Matches real GAS Lock.waitLock() void return
        },
        releaseLock: () => {}
      })
    },
    DriveApp: {
      Access: { PRIVATE: ACCESS_PRIVATE },
      Permission: { NONE: PERM_NONE },
      createFile: (name, content, _mime) => {
        const id = `drive_cold_${nextFileId++}`;
        return registerDriveFile(id, name, String(content), "DEFAULT", "VIEW");
      },
      getFileById: (id) => {
        const rec = driveFiles.get(id);
        if (!rec || rec.trashed) throw new Error(`File not found: ${id}`);
        return makeDriveFileHandle(rec);
      },
      getFiles: () => {
        const active = Array.from(driveFiles.values()).filter((f) => !f.trashed);
        let idx = 0;
        return {
          hasNext: () => idx < active.length,
          next: () => makeDriveFileHandle(active[idx++])
        };
      },
      getFilesByName: (targetName) => {
        const active = Array.from(driveFiles.values()).filter(
          (f) => !f.trashed && f.name === String(targetName)
        );
        let idx = 0;
        return {
          hasNext: () => idx < active.length,
          next: () => makeDriveFileHandle(active[idx++])
        };
      },
      searchFiles: (_query) => {
        const active = Array.from(driveFiles.values()).filter(
          (f) => !f.trashed && f.name.includes("member-consumed-")
        );
        let idx = 0;
        return {
          hasNext: () => idx < active.length,
          next: () => makeDriveFileHandle(active[idx++])
        };
      }
    },
    SpreadsheetApp: {
      ProtectionType: { RANGE: "RANGE", SHEET: "SHEET" },
      openById: (id) => {
        if (id !== spreadsheet.spreadsheetId) throw new Error("Spreadsheet not found");
        function makeProtectionHandle(sh, pr) {
          const rng = pr.range || {};
          return {
            getDescription: () => pr.description || "",
            isWarningOnly: () => Boolean(pr.warningOnly),
            setWarningOnly: (flag) => {
              pr.warningOnly = Boolean(flag);
            },
            getUnprotectedRanges: () => Array.isArray(pr.unprotectedRanges) ? pr.unprotectedRanges : [],
            getRange: () => ({
              getSheet: () => ({ getName: () => sh.title }),
              getRow: () => (rng.startRowIndex !== undefined ? rng.startRowIndex : 0) + 1,
              getLastRow: () => (rng.endRowIndex !== undefined ? rng.endRowIndex : sh.rowCount),
              getColumn: () => (rng.startColumnIndex !== undefined ? rng.startColumnIndex : 0) + 1,
              getLastColumn: () => (rng.endColumnIndex !== undefined ? rng.endColumnIndex : sh.columnCount)
            }),
            addEditor: (em) => {
              const email = typeof em === "string" ? em : (em && typeof em.getEmail === "function" ? em.getEmail() : "");
              if (!pr.editors) pr.editors = { users: [] };
              if (!Array.isArray(pr.editors.users)) pr.editors.users = [];
              if (email && !pr.editors.users.includes(email)) pr.editors.users.push(email);
            },
            getEditors: () => {
              const users = (pr.editors && Array.isArray(pr.editors.users)) ? pr.editors.users : [];
              return users.map((u) => ({ getEmail: () => u }));
            },
            removeEditors: (arr) => {
              if (hooks.failRemoveProtectionEditors) return;
              const toStrip = new Set(
                (arr || []).map((x) => (typeof x === "string" ? x : (x && typeof x.getEmail === "function" ? x.getEmail() : ""))).filter(Boolean)
              );
              const cur = (pr.editors && Array.isArray(pr.editors.users)) ? pr.editors.users : [];
              pr.editors = {
                ...(pr.editors || {}),
                users: cur.filter((u) => u === ownerEmail || !toStrip.has(u))
              };
              if (!pr.editors.users.includes(ownerEmail)) pr.editors.users.push(ownerEmail);
              pr.ownerOnlyLocked = true;
            },
            canDomainEdit: () => Boolean(pr.editors && pr.editors.domainUsersCanEdit),
            setDomainEdit: (flag) => {
              if (!pr.editors) pr.editors = { users: [ownerEmail] };
              pr.editors.domainUsersCanEdit = Boolean(flag);
            }
          };
        }
        function filterProtectionsForSheet(sh, pType) {
          const out = [];
          for (const pr of sh.protectedRanges) {
            const rng = pr.range || {};
            const isWholeSheet =
              rng.startRowIndex === undefined &&
              rng.endRowIndex === undefined &&
              rng.startColumnIndex === undefined &&
              rng.endColumnIndex === undefined;
            if (pType === "SHEET" && !isWholeSheet) continue;
            if (pType === "RANGE" && isWholeSheet) continue;
            out.push(makeProtectionHandle(sh, pr));
          }
          return out;
        }
        return {
          getId: () => id,
          getSheetByName: (name) => {
            const sh = findSheetByTitle(name);
            if (!sh) return null;
            return {
              getName: () => sh.title,
              getMaxRows: () => sh.rowCount,
              getMaxColumns: () => sh.columnCount,
              getProtections: (pType) => filterProtectionsForSheet(sh, pType)
            };
          },
          getProtections: (pType) => {
            const out = [];
            for (const sh of spreadsheet.sheets) {
              out.push(...filterProtectionsForSheet(sh, pType));
            }
            return out;
          }
        };
      }
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => {
        const idx = triggers.indexOf(t);
        if (idx !== -1) triggers.splice(idx, 1);
      },
      newTrigger: (handlerName) => ({
        forSpreadsheet: (_ss) => ({
          onEdit: () => ({
            create: () => {
              const trig = { handlerFunction: handlerName, type: "ON_EDIT" };
              triggers.push(trig);
              return trig;
            }
          })
        }),
        timeBased: () => ({
          everyMinutes: (mins) => ({
            create: () => {
              const trig = { handlerFunction: handlerName, type: "TIME_BASED", everyMinutes: mins };
              triggers.push(trig);
              return trig;
            }
          })
        })
      })
    },
    Sheets: {
      Spreadsheets: {
        get: (ssId) => {
          if (ssId !== spreadsheet.spreadsheetId) throw new Error("Spreadsheet not found");
          return {
            spreadsheetId: spreadsheet.spreadsheetId,
            sheets: spreadsheet.sheets.map((s) => ({
              properties: {
                sheetId: s.sheetId,
                title: s.title,
                gridProperties: {
                  rowCount: s.rowCount,
                  columnCount: s.columnCount
                }
              },
              protectedRanges: deepClone(s.protectedRanges)
            }))
          };
        },
        Values: {
          get: (ssId, rangeA1, opts = {}) => {
            if (ssId !== spreadsheet.spreadsheetId) throw new Error("Spreadsheet not found");
            const parsed = parseA1Range(rangeA1);
            const sh = findSheetByTitle(parsed.sheetTitle);
            if (!sh) throw new Error(`Sheet not found: ${parsed.sheetTitle}`);
            const endRow = parsed.endRow !== null ? Math.min(parsed.endRow, sh.rowCount) : sh.rowCount;
            const unfmt = opts.valueRenderOption === "UNFORMATTED_VALUE";
            const allRows = [];
            let lastNonEmptyRowIdx = -1;

            for (let r = parsed.startRow; r < endRow; r++) {
              const rowArr = [];
              let lastNonEmptyColIdx = -1;
              for (let c = parsed.startCol; c < Math.min(parsed.endCol, sh.columnCount); c++) {
                const cell = (sh.cells[r] && sh.cells[r][c]) ? sh.cells[r][c] : null;
                const val = unfmt ? unformattedCellValue(cell) : formatCellForDisplay(cell);
                rowArr.push(val);
                if (val !== "") lastNonEmptyColIdx = rowArr.length - 1;
              }
              const trimmedRow = lastNonEmptyColIdx === -1 ? [] : rowArr.slice(0, lastNonEmptyColIdx + 1);
              allRows.push(trimmedRow);
              if (trimmedRow.length > 0) lastNonEmptyRowIdx = allRows.length - 1;
            }
            if (lastNonEmptyRowIdx === -1) return {};
            return { values: allRows.slice(0, lastNonEmptyRowIdx + 1) };
          }
        },
        batchUpdate: (resource, ssId) => {
          if (ssId !== spreadsheet.spreadsheetId) throw new Error("Spreadsheet not found");
          const requests = (resource && resource.requests) || [];
          if (hooks.beforeBatchUpdate) {
            hooks.beforeBatchUpdate(requests);
          }

          // Snapshot state for atomic all-or-nothing rollback on failure
          const backup = deepClone(spreadsheet.sheets);
          const replies = [];
          try {
            for (const req of requests) {
              if (req.addSheet) {
                const props = req.addSheet.properties;
                const gp = props.gridProperties || {};
                const sh = {
                  sheetId: nextSheetId++,
                  title: props.title,
                  rowCount: gp.rowCount || 100,
                  columnCount: gp.columnCount || 20,
                  cells: [],
                  colFormats: {},
                  validations: [],
                  protectedRanges: []
                };
                spreadsheet.sheets.push(sh);
                replies.push({ addSheet: { properties: { sheetId: sh.sheetId, title: sh.title } } });
              } else if (req.deleteSheet) {
                const idx = spreadsheet.sheets.findIndex((s) => s.sheetId === req.deleteSheet.sheetId);
                if (idx === -1) throw new Error("deleteSheet target missing");
                spreadsheet.sheets.splice(idx, 1);
                replies.push({});
              } else if (req.appendDimension) {
                const sh = findSheetById(req.appendDimension.sheetId);
                if (req.appendDimension.dimension === "ROWS") sh.rowCount += req.appendDimension.length;
                else sh.columnCount += req.appendDimension.length;
                replies.push({});
              } else if (req.repeatCell) {
                const rng = req.repeatCell.range;
                const sh = findSheetById(rng.sheetId);
                const fmt = req.repeatCell.cell.userEnteredFormat.numberFormat;
                const cStart = rng.startColumnIndex || 0;
                const cEnd = rng.endColumnIndex !== undefined ? rng.endColumnIndex : sh.columnCount;
                for (let c = cStart; c < cEnd; c++) {
                  sh.colFormats[c] = deepClone(fmt);
                }
                replies.push({});
              } else if (req.updateCells) {
                const rng = req.updateCells.range;
                const sh = findSheetById(rng.sheetId);
                const rows = req.updateCells.rows || [];
                for (let ri = 0; ri < rows.length; ri++) {
                  const rIdx = rng.startRowIndex + ri;
                  while (sh.rowCount <= rIdx) sh.rowCount++;
                  ensureCellMatrix(sh);
                  const vals = rows[ri].values || [];
                  for (let ci = 0; ci < vals.length; ci++) {
                    const cIdx = rng.startColumnIndex + ci;
                    const cd = vals[ci];
                    const fmt = (cd.userEnteredFormat && cd.userEnteredFormat.numberFormat)
                      ? deepClone(cd.userEnteredFormat.numberFormat)
                      : deepClone(sh.colFormats[cIdx] || { type: "TEXT", pattern: "@" });
                    if (!cd.userEnteredValue) {
                      sh.cells[rIdx][cIdx] = { type: "EMPTY", value: "", format: fmt };
                    } else if (Object.prototype.hasOwnProperty.call(cd.userEnteredValue, "stringValue")) {
                      const sv = String(cd.userEnteredValue.stringValue);
                      sh.cells[rIdx][cIdx] = sv === ""
                        ? { type: "EMPTY", value: "", format: fmt }
                        : { type: "STRING", value: sv, format: fmt };
                    } else if (Object.prototype.hasOwnProperty.call(cd.userEnteredValue, "numberValue")) {
                      sh.cells[rIdx][cIdx] = {
                        type: "NUMBER",
                        value: Number(cd.userEnteredValue.numberValue),
                        format: fmt
                      };
                    } else if (Object.prototype.hasOwnProperty.call(cd.userEnteredValue, "formulaValue")) {
                      throw new Error("SECURITY_VIOLATION: formulaValue is strictly forbidden");
                    }
                  }
                }
                replies.push({});
              } else if (req.findReplace) {
                const fr = req.findReplace;
                const rng = fr.range;
                const sh = findSheetById(rng.sheetId);
                let changed = 0;
                for (let r = rng.startRowIndex; r < rng.endRowIndex; r++) {
                  for (let c = rng.startColumnIndex; c < rng.endColumnIndex; c++) {
                    const cellObj = getCellObj(sh, r, c);
                    const curStr = formatCellForDisplay(cellObj);
                    if (fr.matchEntireCell && curStr === fr.find) {
                      const fmt = deepClone(cellObj.format || { type: "TEXT", pattern: "@" });
                      sh.cells[r][c] = fr.replacement === ""
                        ? { type: "EMPTY", value: "", format: fmt }
                        : { type: "STRING", value: String(fr.replacement), format: fmt };
                      changed++;
                    }
                  }
                }
                // Match real Google Sheets API v4 protobuf zero-omission behavior when changed === 0
                replies.push({ findReplace: changed === 0 ? {} : { occurrencesChanged: changed } });
              } else if (req.addProtectedRange) {
                const prIn = deepClone(req.addProtectedRange.protectedRange);
                prIn.protectedRangeId = nextProtectedRangeId++;
                // Mirror real Google Sheets v4 quirk: addProtectedRange alone without SpreadsheetApp removeEditors
                // leaves ownerOnlyLocked=false so later Drive collaborators inherit range access unless locked!
                prIn.ownerOnlyLocked = false;
                const sh = findSheetById(prIn.range.sheetId);
                sh.protectedRanges.push(prIn);
                replies.push({ addProtectedRange: { protectedRange: deepClone(prIn) } });
              } else if (req.updateProtectedRange) {
                const upd = req.updateProtectedRange.protectedRange;
                for (const sh of spreadsheet.sheets) {
                  const target = sh.protectedRanges.find((p) => p.protectedRangeId === upd.protectedRangeId);
                  if (target) {
                    if (upd.warningOnly !== undefined) target.warningOnly = Boolean(upd.warningOnly);
                    if (upd.editors !== undefined) target.editors = deepClone(upd.editors);
                  }
                }
                replies.push({});
              } else if (req.deleteProtectedRange) {
                const idToDel = req.deleteProtectedRange.protectedRangeId;
                for (const sh of spreadsheet.sheets) {
                  const idx = sh.protectedRanges.findIndex((p) => p.protectedRangeId === idToDel);
                  if (idx !== -1) sh.protectedRanges.splice(idx, 1);
                }
                replies.push({});
              } else if (req.setDataValidation) {
                const sh = findSheetById(req.setDataValidation.range.sheetId);
                sh.validations.push(deepClone(req.setDataValidation));
                replies.push({});
              } else {
                replies.push({});
              }
            }
          } catch (err) {
            spreadsheet.sheets = backup;
            throw err;
          }

          if (hooks.afterBatchUpdate) {
            hooks.afterBatchUpdate(requests, replies);
          }
          return { spreadsheetId: spreadsheet.spreadsheetId, replies };
        }
      }
    },
    UrlFetchApp: {
      fetch: (url, params = {}) => {
        if (url === "https://api.line.me/oauth2/v2.1/verify") {
          const sp = new URLSearchParams(params.payload || "");
          const tok = sp.get("id_token") || "";
          const cid = sp.get("client_id") || "";
          if (tok === "__THROW_NETWORK__") {
            throw new Error("Simulated network error to LINE verify");
          }
          if (tok === "__NON_JSON_200__") {
            return {
              getResponseCode: () => 200,
              getContentText: () => "<html>Bad Gateway</html>"
            };
          }
          const rec = validTokens.get(tok);
          if (!rec || cid !== channelId) {
            return {
              getResponseCode: () => 400,
              getContentText: () => JSON.stringify({ error: "invalid_request", error_description: "Invalid IdToken." })
            };
          }
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify(rec)
          };
        }

        if (url === "https://api.line.me/v2/bot/message/push") {
          const bodyObj = JSON.parse(params.payload);
          const callRecord = {
            url,
            headers: deepClone(params.headers || {}),
            body: bodyObj
          };
          pushHistory.push(callRecord);
          if (hooks.linePushHandler) {
            return hooks.linePushHandler(callRecord);
          }
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({ sentMessages: [{ id: `msg_${pushHistory.length}`, quoteToken: "qt" }] })
          };
        }

        throw new Error(`Unexpected UrlFetchApp URL: ${url}`);
      }
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: (_algo, str) => crypto.createHash("sha256").update(String(str), "utf8").digest(),
      computeHmacSha256Signature: (msg, key) => crypto.createHmac("sha256", String(key)).update(String(msg), "utf8").digest(),
      base64Encode: (buf) => Buffer.from(buf).toString("base64"),
      getUuid: () => crypto.randomUUID()
    },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput: (txt) => {
        let mime = "text/plain";
        return {
          setMimeType: function (m) {
            mime = m;
            return this;
          },
          getContent: () => txt,
          getMimeType: () => mime
        };
      }
    }
  };

  const app = gasModule.createHikingClubApp(env);

  function configureDefaultSystem() {
    app.configureScriptProperties({
      SPREADSHEET_ID: spreadsheetId,
      LINE_LOGIN_CHANNEL_ID: channelId,
      LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: accessToken,
      BIND_HMAC_SECRET: hmacSecret,
      APP_BUILD_VERSION: buildVersion
    });
    return app.initializeSpreadsheetAndTriggers();
  }

  function callPost(payloadObjOrRawString) {
    const contents = typeof payloadObjOrRawString === "string"
      ? payloadObjOrRawString
      : JSON.stringify(payloadObjOrRawString);
    const out = app.doPost({ postData: { contents, type: "text/plain" } });
    return JSON.parse(out.getContent());
  }

  function callGet(parameters = {}) {
    const out = app.doGet({ parameters });
    return JSON.parse(out.getContent());
  }

  function inspectRawCell(sheetTitle, row1Based, col1Based) {
    const sh = findSheetByTitle(sheetTitle);
    return getCellObj(sh, row1Based - 1, col1Based - 1);
  }

  function shareSpreadsheetWithNewEditor(newEditorEmail) {
    // Mirrors real Google Sheets quirk caught in Gate 7: if a range was only created via addProtectedRange
    // without SpreadsheetApp Protection.removeEditors() owner-only lock, Google Sheets leaks access to newly shared editors.
    for (const sh of spreadsheet.sheets) {
      for (const pr of sh.protectedRanges) {
        if (!pr.ownerOnlyLocked) {
          if (!pr.editors) pr.editors = { users: [ownerEmail] };
          if (!Array.isArray(pr.editors.users)) pr.editors.users = [ownerEmail];
          if (!pr.editors.users.includes(newEditorEmail)) {
            pr.editors.users.push(newEditorEmail);
          }
        }
      }
    }
  }

  return {
    gasModule,
    app,
    env,
    hooks,
    scriptProps,
    driveFiles,
    spreadsheet,
    pushHistory,
    triggers,
    ownerEmail,
    officerEmail,
    spreadsheetId,
    channelId,
    accessToken,
    hmacSecret,
    buildVersion,
    configureDefaultSystem,
    issueSyntheticIdToken,
    officerEditCell,
    officerSetRowObject,
    shareSpreadsheetWithNewEditor,
    callPost,
    callGet,
    inspectRawCell,
    setLockAvailable: (flag) => {
      lockAvailable = Boolean(flag);
    },
    advanceTimeMs: (deltaMs) => {
      currentTimeMs += deltaMs;
    }
  };
}
