/**
 * 登山社「活動形象網頁 ＋ LINE 智慧報名對帳系統」GAS 後端核心
 *
 * Script Properties（專案設定 > 指令碼屬性）需填入：
 * - LINE_LOGIN_CHANNEL_ID     : LIFF 所屬之 LINE Login Channel ID（驗證 id_token 取回真實 sub）
 * - LINE_CHANNEL_ACCESS_TOKEN : 同 Provider 下之官方帳號 Messaging API Channel Access Token
 */

const SHEET_NAMES = {
  ACTIVITIES: 'Activities',
  MEMBERS: 'Members',
  REGISTRATIONS: 'Registrations',
  INSURANCE: 'Insurance_Export',
  NOTIFICATIONS: 'Notifications'
};

const MONTHLY_FREE_PUSH_SAFE_LIMIT = 195; // 台灣輕用量免費 200 則，保留 5 則安全緩衝

// ============================================================================
// 1. 一鍵初始化 Google 試算表 5 大分頁結構（首次建立試算表時手動執行一次）
// ============================================================================
function setupSpreadsheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // (1) Activities 活動設定表
  const actSheet = ensureSheet_(ss, SHEET_NAMES.ACTIVITIES, [
    'activity_id', 'org_name', 'name', 'session_badge', 'status',
    'event_datetime', 'location', 'map_url', 'route_desc', 'meals_desc',
    'notice', 'max_people', 'member_price', 'guest_price',
    'bank_account_copy', 'bank_info_display'
  ]);
  if (actSheet.getLastRow() === 1) {
    actSheet.appendRow([
      '20261227-yunjia',
      '山嵐登山聯誼會｜12月例會',
      '雲嘉五連峰 ⛰️',
      '12月例會｜適合新手',
      'Open',
      '2026/12/27（日）早上 07:30 準時發車',
      '永春路 & 永春東路口（導航搜「廣兼停12」）',
      'https://www.google.com/maps/search/?api=1&query=%E5%BB%A3%E5%85%BC%E5%81%9C12',
      '太平山 → 梨子腳山 → 馬鞍山 → 二尖山 → 大尖山，全長約 10～12 公里、約 5～7 小時',
      '大巴接送（梅山三元宮起登），提供早餐、午吃飯糰（可選葷素），回程餐廳晚餐',
      '上山經「梅山 36 灣」，易暈車者請提前準備暈車藥；活動前 5 天恕不退費（可找會員替補）。',
      40, 500, 1100,
      '260500000000',
      '013 國泰世華（範例分行）2605-00-000000-0｜備註姓名，繳費才算完成報名'
    ]);
  }

  // (2) Members 本屆會員名冊（私密，不對外公開）
  const memSheet = ensureSheet_(ss, SHEET_NAMES.MEMBERS, [
    'member_no', 'name', 'title', 'phone', 'id_number',
    'birthday', 'emergency_contact', 'default_meal', 'line_sub', 'bound_at'
  ]);
  if (memSheet.getLastRow() === 1) {
    memSheet.appendRow(['M001', '林志豪', '會員', '0912345678', 'B123456789', '1982-05-16', '林太太 0911000111', '葷', '', '']);
  }

  // (3) Registrations 報名與對帳主表（總幹事唯一日常操作表）
  const regSheet = ensureSheet_(ss, SHEET_NAMES.REGISTRATIONS, [
    'seq', 'activity_id', 'created_at', 'name', 'role',
    'host_name', 'meal', 'fee', 'last5', 'pay_status',
    'notified_at', 'line_sub', 'phone', 'id_number', 'birthday', 'emergency', 'note'
  ]);
  const statusRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['未繳', '對帳中', '已繳', '候補', '取消'], true)
    .setAllowInvalid(false)
    .build();
  regSheet.getRange('J2:J500').setDataValidation(statusRule);

  // (4) Insurance_Export 旅平險匯出表（自動篩選當期非取消與非候補名單）
  const insSheet = ensureSheet_(ss, SHEET_NAMES.INSURANCE, [
    '活動代碼', '參加者姓名', '身分', '聯絡手機', '身分證字號', '出生年月日', '緊急聯絡人', '繳費狀態'
  ]);
  insSheet.getRange('A2').setFormula(
    '=IFERROR(FILTER({Registrations!B2:B, Registrations!D2:E, Registrations!M2:P, Registrations!J2:J}, ' +
    'Registrations!B2:B <> "", Registrations!J2:J <> "取消", Registrations!J2:J <> "候補"), "尚無符合之正取名單")'
  );

  // (5) Notifications LINE 推播紀錄與免費額度保護表
  ensureSheet_(ss, SHEET_NAMES.NOTIFICATIONS, [
    'sent_at', 'month_key', 'activity_id', 'recipient_name', 'line_sub', 'type', 'result'
  ]);
}

function ensureSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    const headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setBackground('#065F46').setFontColor('#FFFFFF').setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ============================================================================
// 2. HTTP 入口（支援前端 text/plain JSON API 與 LINE Messaging Webhook）
// ============================================================================
function doGet(e) {
  const result = handleInitData_({ id_token: (e && e.parameter && e.parameter.id_token) || '' });
  return jsonOut_(result);
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);

    // 分流 A：LINE 官方帳號 Webhook 事件（使用免費無上限 Reply API 回傳匯款資訊卡）
    if (Array.isArray(body.events)) {
      handleLineWebhookEvents_(body.events);
      return jsonOut_({ status: 'ok' });
    }

    // 分流 B：前端 LIFF 網頁請求
    const action = body.action || 'init_data';
    if (action === 'init_data') return jsonOut_(handleInitData_(body));
    if (action === 'bind_member') return jsonOut_(handleBindMember_(body));
    if (action === 'register') return jsonOut_(handleRegister_(body));
    if (action === 'report_payment') return jsonOut_(handleReportPayment_(body));

    return jsonOut_({ status: 'error', message: '未知的請求動作：' + action });
  } catch (err) {
    return jsonOut_({ status: 'error', message: err.message || String(err) });
  }
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// 3. LINE Login ID Token 後端正規驗章（防止前端偽造 userId）
// ============================================================================
function verifyLineIdToken_(idToken) {
  if (!idToken) return null;
  const channelId = PropertiesService.getScriptProperties().getProperty('LINE_LOGIN_CHANNEL_ID');
  if (!channelId) throw new Error('後端尚未設定 LINE_LOGIN_CHANNEL_ID');

  const resp = UrlFetchApp.fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'post',
    payload: { id_token: idToken, client_id: channelId },
    muteHttpExceptions: true
  });

  const code = resp.getResponseCode();
  const data = JSON.parse(resp.getContentText());
  if (code !== 200 || !data.sub) {
    throw new Error('LINE 身分憑證驗證失敗或已過期，請重新開啟頁面');
  }
  return data.sub;
}

// ============================================================================
// 4. 業務邏輯：讀取公開名冊（嚴格去識別化）與會員狀態
// ============================================================================
function handleInitData_(body) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const activity = getCurrentActivity_(ss, body.activity_id);
  let callerSub = '';
  if (body.id_token) {
    try { callerSub = verifyLineIdToken_(body.id_token) || ''; } catch (_) {}
  }

  // 查找是否為已綁定會員
  let memberInfo = { is_member: false, sub: callerSub };
  if (callerSub) {
    const m = findMemberBySub_(ss, callerSub);
    if (m) {
      memberInfo = {
        is_member: true,
        sub: callerSub,
        name: m.name,
        default_meal: m.default_meal || '葷'
      };
    }
  }

  // 讀取當期報名名單（過濾掉身分證、電話、生日，僅本人可見自己的末五碼）
  const regSheet = ss.getSheetByName(SHEET_NAMES.REGISTRATIONS);
  const rows = regSheet.getLastRow() > 1
    ? regSheet.getRange(2, 1, regSheet.getLastRow() - 1, 17).getValues()
    : [];

  const participants = rows
    .filter(r => String(r[1]) === String(activity.activity_id))
    .map(r => {
      const rowSub = String(r[11] || '');
      const isOwner = Boolean(callerSub && rowSub === callerSub);
      return {
        seq: r[0],
        name: r[3],
        role: r[4],
        meal: r[6],
        fee: Number(r[7] || 0),
        last5: isOwner ? String(r[8] || '') : '',
        payStatus: r[9] || '未繳',
        time: formatShortTime_(r[2]),
        ownerSub: isOwner ? callerSub : ''
      };
    });

  return {
    status: 'success',
    activity,
    member_info: memberInfo,
    participants
  };
}

// ============================================================================
// 5. 業務邏輯：首次會員綁定、排隊鎖名額報名、回報匯款末五碼
// ============================================================================
function handleBindMember_(body) {
  const callerSub = verifyLineIdToken_(body.id_token);
  if (!callerSub) throw new Error('請從 LINE 開啟頁面以完成會員綁定');

  const targetName = String(body.name || '').trim();
  const targetPhone = normalizePhone_(body.phone);
  if (!targetName || !targetPhone) throw new Error('請輸入完整姓名與手機號碼');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const memSheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  const lastRow = memSheet.getLastRow();
  if (lastRow < 2) throw new Error('會員名冊尚無資料，請聯繫總幹事');

  const data = memSheet.getRange(2, 1, lastRow - 1, 10).getValues();
  for (let i = 0; i < data.length; i++) {
    const rowName = String(data[i][1]).trim();
    const rowPhone = normalizePhone_(data[i][3]);
    if (rowName === targetName && rowPhone === targetPhone) {
      memSheet.getRange(i + 2, 9).setValue(callerSub);
      memSheet.getRange(i + 2, 10).setValue(new Date());
      return { status: 'success', member_name: rowName };
    }
  }
  throw new Error('查無相符之會員姓名與手機號碼，請確認是否與會務登記一致');
}

function handleRegister_(body) {
  const callerSub = verifyLineIdToken_(body.id_token);
  if (!callerSub) throw new Error('無法驗證 LINE 身分，請重新開啟連結');

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const activity = getCurrentActivity_(ss, body.activity_id);
    if (activity.status !== 'Open') {
      throw new Error('本場次活動已截止報名');
    }

    const boundMember = findMemberBySub_(ss, callerSub);
    const selfInput = body.self || {};
    const companions = Array.isArray(body.companions) ? body.companions.slice(0, 3) : [];
    const note = String(body.note || '').trim();

    const selfName = boundMember ? boundMember.name : String(selfInput.name || '').trim();
    if (!selfName) throw new Error('請填寫參加者姓名');

    const regSheet = ss.getSheetByName(SHEET_NAMES.REGISTRATIONS);
    const lastRow = regSheet.getLastRow();
    const allRows = lastRow > 1 ? regSheet.getRange(2, 1, lastRow - 1, 17).getValues() : [];

    // 若同場次同一 LINE 帳號曾報名且尚未取消，將舊紀錄標記取消或直接更新（避免重複佔位）
    for (let i = 0; i < allRows.length; i++) {
      if (String(allRows[i][1]) === String(activity.activity_id) &&
          String(allRows[i][11]) === callerSub &&
          String(allRows[i][9]) !== '已繳' &&
          String(allRows[i][9]) !== '取消') {
        regSheet.getRange(i + 2, 10).setValue('取消');
        allRows[i][9] = '取消';
      }
    }

    // 重新計算目前有效正取人數
    let confirmedCount = allRows.filter(r =>
      String(r[1]) === String(activity.activity_id) &&
      String(r[9]) !== '取消' &&
      String(r[9]) !== '候補'
    ).length;

    const now = new Date();
    const entries = [];

    // 主報名人
    entries.push({
      name: selfName,
      role: boundMember ? '會員' : '非會員',
      host_name: selfName,
      meal: selfInput.meal === '素' ? '素' : '葷',
      fee: boundMember ? Number(activity.member_price) : Number(activity.guest_price),
      phone: boundMember ? boundMember.phone : String(selfInput.phone || ''),
      id_number: boundMember ? boundMember.id_number : String(selfInput.id_number || ''),
      birthday: boundMember ? boundMember.birthday : String(selfInput.birthday || ''),
      emergency: boundMember ? boundMember.emergency : String(selfInput.emergency || '')
    });

    // 同行親友
    companions.forEach(c => {
      if (!c || !c.name) return;
      entries.push({
        name: selfName + '親友-' + String(c.name).trim(),
        role: '非會員',
        host_name: selfName,
        meal: c.meal === '素' ? '素' : '葷',
        fee: Number(activity.guest_price),
        phone: String(c.phone || ''),
        id_number: String(c.id_number || ''),
        birthday: String(c.birthday || ''),
        emergency: selfName
      });
    });

    let totalFee = 0;
    let waitlistCount = 0;
    let nextSeq = regSheet.getLastRow();

    entries.forEach(item => {
      const isWaitlist = confirmedCount >= Number(activity.max_people);
      if (!isWaitlist) {
        confirmedCount++;
        totalFee += item.fee;
      } else {
        waitlistCount++;
      }
      regSheet.appendRow([
        nextSeq++,
        activity.activity_id,
        now,
        item.name,
        item.role,
        item.host_name,
        item.meal,
        item.fee,
        '',
        isWaitlist ? '候補' : '未繳',
        '',
        callerSub,
        "'" + item.phone,
        item.id_number,
        item.birthday,
        item.emergency,
        note
      ]);
    });

    const msg = waitlistCount > 0
      ? `已完成登記（含候補 ${waitlistCount} 位）`
      : `已完成正取登記（共 ${entries.length} 位，應繳 NT$${totalFee}）`;

    return { status: 'success', total_fee: totalFee, message: msg };
  } finally {
    lock.releaseLock();
  }
}

function handleReportPayment_(body) {
  const callerSub = verifyLineIdToken_(body.id_token);
  if (!callerSub) throw new Error('無法驗證 LINE 身分');

  const last5 = String(body.last5 || '').trim();
  if (!last5) throw new Error('請輸入匯款帳號末五碼');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const activity = getCurrentActivity_(ss, body.activity_id);
  const regSheet = ss.getSheetByName(SHEET_NAMES.REGISTRATIONS);
  const lastRow = regSheet.getLastRow();
  if (lastRow < 2) throw new Error('查無報名紀錄');

  const rows = regSheet.getRange(2, 1, lastRow - 1, 12).getValues();
  let updated = 0;
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][1]) === String(activity.activity_id) &&
        String(rows[i][11]) === callerSub &&
        (String(rows[i][9]) === '未繳' || String(rows[i][9]) === '對帳中')) {
      regSheet.getRange(i + 2, 9).setValue("'" + last5);
      regSheet.getRange(i + 2, 10).setValue('對帳中');
      updated++;
    }
  }
  if (updated === 0) throw new Error('查無可回報末五碼之未繳訂單');
  return { status: 'success', updated };
}

// ============================================================================
// 6. 總幹事下拉改「已繳」自動發 LINE 收款通知（需設為「安裝型編輯觸發條件」）
// ============================================================================
function handleStatusEdit(e) {
  if (!e || !e.range) return;
  const sheet = e.range.getSheet();
  if (sheet.getName() !== SHEET_NAMES.REGISTRATIONS) return;

  const col = e.range.getColumn();
  const row = e.range.getRow();
  if (col !== 10 || row < 2) return; // 第 10 欄為 pay_status

  const newStatus = String(e.range.getValue() || '').trim();
  if (newStatus !== '已繳') return;

  const rowValues = sheet.getRange(row, 1, 1, 12).getValues()[0];
  const activityId = String(rowValues[1] || '');
  const participantName = String(rowValues[3] || '');
  const fee = Number(rowValues[7] || 0);
  const notifiedAt = rowValues[10];
  const lineSub = String(rowValues[11] || '');

  // 防重發鎖：已發過通知或無 LINE ID 則略過
  if (notifiedAt || !lineSub) return;

  const ss = sheet.getParent();
  const monthKey = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM');
  const usedPush = countMonthlyPush_(ss, monthKey);
  if (usedPush >= MONTHLY_FREE_PUSH_SAFE_LIMIT) {
    logNotification_(ss, monthKey, activityId, participantName, lineSub, 'PUSH_SKIPPED_QUOTA', '已達免費推播安全上限 195 則');
    return;
  }

  const activity = getCurrentActivity_(ss, activityId);
  const text = `✅ 收款確認通知\n\n${participantName} 您好：\n總幹事已核對確認您的款項（NT$${fee}），您已完成【${activity.name}】報名！\n\n📅 發車時間：${activity.event_datetime}\n📍 集合地點：${activity.location}`;

  const ok = sendLinePushMessage_(lineSub, text);
  if (ok) {
    sheet.getRange(row, 11).setValue(new Date());
    logNotification_(ss, monthKey, activityId, participantName, lineSub, 'PAYMENT_CONFIRMED_PUSH', 'SUCCESS');
  } else {
    logNotification_(ss, monthKey, activityId, participantName, lineSub, 'PAYMENT_CONFIRMED_PUSH', 'FAILED');
  }
}

// ============================================================================
// 7. LINE Messaging API 輔助（免費 Reply API ＋ 額度受控 Push API）
// ============================================================================
function handleLineWebhookEvents_(events) {
  const token = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  if (!token) return;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const act = getCurrentActivity_(ss, '');

  events.forEach(ev => {
    if (ev.type !== 'message' || !ev.replyToken || !ev.message || ev.message.type !== 'text') return;
    const msg = String(ev.message.text || '');

    if (msg.indexOf('【已完成報名登記】') === 0) {
      replyLineMessage_(token, ev.replyToken,
        `🏔️ 已收到您的【${act.name}】報名登記！\n\n💳 匯款資訊：\n${act.bank_info_display}\n\n轉帳完成後，請回到活動連結點選「回報匯款末五碼」，總幹事對帳完成後將自動傳訊通知您！`
      );
    } else if (msg.indexOf('【回報匯款末五碼】') === 0) {
      replyLineMessage_(token, ev.replyToken,
        `🟡 已收到您的匯款末五碼回報！目前已標記為「對帳中」，待總幹事確認入帳後會自動通知您。`
      );
    }
  });
}

function replyLineMessage_(accessToken, replyToken, text) {
  UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + accessToken },
    payload: JSON.stringify({
      replyToken: replyToken,
      messages: [{ type: 'text', text: text }]
    }),
    muteHttpExceptions: true
  });
}

function sendLinePushMessage_(toUserId, text) {
  const accessToken = PropertiesService.getScriptProperties().getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  if (!accessToken) return false;

  const resp = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + accessToken },
    payload: JSON.stringify({
      to: toUserId,
      messages: [{ type: 'text', text: text }]
    }),
    muteHttpExceptions: true
  });
  return resp.getResponseCode() === 200;
}

// ============================================================================
// 8. 內部查詢工具函式
// ============================================================================
function getCurrentActivity_(ss, targetId) {
  const sheet = ss.getSheetByName(SHEET_NAMES.ACTIVITIES);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) throw new Error('Activities 工作表尚無活動設定');

  const rows = sheet.getRange(2, 1, lastRow - 1, 16).getValues();
  let picked = null;

  if (targetId) {
    picked = rows.find(r => String(r[0]) === String(targetId));
  }
  if (!picked) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i][4]) === 'Open') { picked = rows[i]; break; }
    }
  }
  if (!picked) picked = rows[rows.length - 1];

  return {
    activity_id: picked[0],
    org_name: picked[1],
    name: picked[2],
    session_badge: picked[3],
    status: picked[4],
    event_datetime: picked[5],
    location: picked[6],
    map_url: picked[7],
    route_desc: picked[8],
    meals_desc: picked[9],
    notice: picked[10],
    max_people: Number(picked[11] || 40),
    member_price: Number(picked[12] || 500),
    guest_price: Number(picked[13] || 1100),
    bank_account_copy: String(picked[14] || ''),
    bank_info_display: String(picked[15] || '')
  };
}

function findMemberBySub_(ss, sub) {
  const sheet = ss.getSheetByName(SHEET_NAMES.MEMBERS);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const rows = sheet.getRange(2, 1, lastRow - 1, 10).getValues();
  const hit = rows.find(r => String(r[8]) === sub);
  if (!hit) return null;
  return {
    member_no: hit[0],
    name: String(hit[1]),
    phone: String(hit[3]),
    id_number: String(hit[4]),
    birthday: hit[5] ? Utilities.formatDate(new Date(hit[5]), 'Asia/Taipei', 'yyyy-MM-dd') : '',
    emergency: String(hit[6]),
    default_meal: String(hit[7] || '葷')
  };
}

function countMonthlyPush_(ss, monthKey) {
  const sheet = ss.getSheetByName(SHEET_NAMES.NOTIFICATIONS);
  if (!sheet || sheet.getLastRow() < 2) return 0;
  const rows = sheet.getRange(2, 2, sheet.getLastRow() - 1, 6).getValues();
  return rows.filter(r => String(r[0]) === monthKey && String(r[5]) === 'SUCCESS').length;
}

function logNotification_(ss, monthKey, activityId, name, sub, type, result) {
  const sheet = ss.getSheetByName(SHEET_NAMES.NOTIFICATIONS);
  if (!sheet) return;
  sheet.appendRow([new Date(), monthKey, activityId, name, sub, type, result]);
}

function normalizePhone_(p) {
  return String(p || '').replace(/\D/g, '');
}

function formatShortTime_(val) {
  if (!val) return '';
  try {
    return Utilities.formatDate(new Date(val), 'Asia/Taipei', 'MM/dd HH:mm');
  } catch (_) {
    return String(val);
  }
}
