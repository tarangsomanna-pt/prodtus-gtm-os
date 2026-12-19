/**
 * Prodtus intake relay: a thin bridge from the intake sheet to n8n (ADR 0004).
 *
 * What triggers a send:
 *  - An operator ticks the `ready_to_sync` checkbox on a row (installable edit trigger), or
 *  - Prodtus > Send selected rows to Prodtus (menu).
 * Edits made by scripts, the API, imports or formula recalculation do not fire edit triggers.
 * Rows that are ready but were never delivered are picked up by n8n's reconciliation job.
 *
 * Settings (Project Settings > Script properties; never in cells):
 *   PRODTUS_WEBHOOK_URL   n8n production webhook URL for gsheets_intake_v1
 *   PRODTUS_HMAC_SECRET   shared secret, same value as PRODTUS_HMAC_SECRET in n8n
 *   PRODTUS_INTAKE_SHEET  tab name of the intake sheet (default "Prospect Intake")
 */

var PRODTUS_LOG_SHEET = 'Integration_Log';
var PRODTUS_LOG_COLUMNS = ['event_id', 'record_id', 'row_number', 'idempotency_key', 'created_at', 'attempts', 'state', 'last_http_code', 'last_message', 'next_retry_at', 'payload'];
var PRODTUS_MAX_PER_RUN = 25;

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Prodtus')
    .addItem('Send selected rows to Prodtus', 'prodtusSendSelectedRows')
    .addItem('Retry failed deliveries', 'prodtusRetryFailed')
    .addSeparator()
    .addItem('Set up (install triggers)', 'prodtusSetup')
    .addToUi();
}

function prodtusConfig_() {
  var props = PropertiesService.getScriptProperties();
  var cfg = {
    url: props.getProperty('PRODTUS_WEBHOOK_URL'),
    secret: props.getProperty('PRODTUS_HMAC_SECRET'),
    sheetName: props.getProperty('PRODTUS_INTAKE_SHEET') || 'Prospect Intake'
  };
  if (!cfg.url || !/^https:\/\//.test(cfg.url)) throw new Error('Script property PRODTUS_WEBHOOK_URL is missing or not https.');
  if (!cfg.secret || cfg.secret.length < 32) throw new Error('Script property PRODTUS_HMAC_SECRET is missing or shorter than 32 characters.');
  return cfg;
}

var PRODTUS_DEFAULT_WEBHOOK_URL = 'https://hive.prodtus.com/webhook/prodtus/gsheets-intake-v1';

/**
 * First run of Set up: fills in missing settings so nobody has to open Script properties.
 * The URL defaults to the live Hive webhook; the shared secret is asked for once and kept
 * only in Script properties.
 */
function prodtusAskForSettings_() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('PRODTUS_WEBHOOK_URL')) props.setProperty('PRODTUS_WEBHOOK_URL', PRODTUS_DEFAULT_WEBHOOK_URL);
  var secret = props.getProperty('PRODTUS_HMAC_SECRET');
  if (secret && secret.length >= 32) return;
  var ui = SpreadsheetApp.getUi();
  var answer = ui.prompt('Connect to Prodtus', 'Paste the intake key you were given (64 characters).', ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) throw new Error('Set up cancelled: no intake key entered.');
  var value = String(answer.getResponseText() || '').trim();
  if (value.length < 32) throw new Error('That intake key is too short. Run Prodtus > Set up again.');
  props.setProperty('PRODTUS_HMAC_SECRET', value);
}

/** Installs the edit trigger and the 5-minute retry trigger. Safe to run more than once. */
function prodtusSetup() {
  var ss = SpreadsheetApp.getActive();
  prodtusAskForSettings_();
  prodtusConfig_();
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    var fn = existing[i].getHandlerFunction();
    if (fn === 'prodtusHandleEdit' || fn === 'prodtusRetryDue') ScriptApp.deleteTrigger(existing[i]);
  }
  ScriptApp.newTrigger('prodtusHandleEdit').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('prodtusRetryDue').timeBased().everyMinutes(5).create();
  prodtusLogSheet_();
  SpreadsheetApp.getActive().toast('Prodtus relay is set up.', 'Prodtus', 5);
}

/** Installable edit trigger: reacts only to `ready_to_sync` being ticked on the intake sheet. */
function prodtusHandleEdit(e) {
  if (!e || !e.range) return;
  var cfg = prodtusConfig_();
  var sheet = e.range.getSheet();
  if (sheet.getName() !== cfg.sheetName) return;
  var header = prodtusHeader_(sheet);
  var readyCol = header.indexOf('ready_to_sync') + 1;
  if (readyCol < 1 || e.range.getColumn() > readyCol || e.range.getLastColumn() < readyCol) return;
  var rows = [];
  for (var r = e.range.getRow(); r <= e.range.getLastRow(); r++) {
    if (r === 1) continue;
    if (sheet.getRange(r, readyCol).getValue() === true) rows.push(r);
  }
  if (rows.length) prodtusEnqueueRows_(cfg, sheet, rows, e.user && e.user.getEmail ? e.user.getEmail() : '');
}

function prodtusSendSelectedRows() {
  var cfg = prodtusConfig_();
  var sheet = SpreadsheetApp.getActiveSheet();
  if (sheet.getName() !== cfg.sheetName) {
    SpreadsheetApp.getUi().alert('Open the "' + cfg.sheetName + '" tab and select the rows to send.');
    return;
  }
  var rows = [];
  var ranges = sheet.getActiveRangeList() ? sheet.getActiveRangeList().getRanges() : [];
  for (var i = 0; i < ranges.length; i++) {
    for (var r = ranges[i].getRow(); r <= ranges[i].getLastRow(); r++) if (r > 1 && rows.indexOf(r) < 0) rows.push(r);
  }
  if (!rows.length) return;
  var res = prodtusEnqueueRows_(cfg, sheet, rows, Session.getActiveUser().getEmail());
  SpreadsheetApp.getActive().toast(res.queued + ' queued, ' + res.skipped + ' skipped (see delivery_status).', 'Prodtus', 8);
}

function prodtusHeader_(sheet) {
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
}

function prodtusLogSheet_() {
  var ss = SpreadsheetApp.getActive();
  var log = ss.getSheetByName(PRODTUS_LOG_SHEET);
  if (!log) {
    log = ss.insertSheet(PRODTUS_LOG_SHEET);
    log.getRange(1, 1, 1, PRODTUS_LOG_COLUMNS.length).setValues([PRODTUS_LOG_COLUMNS]).setFontWeight('bold');
    log.setFrozenRows(1);
    log.protect().setWarningOnly(true);
  }
  return log;
}

/** Validates rows, gives each a stable record id, writes them to the delivery log, then delivers. */
function prodtusEnqueueRows_(cfg, sheet, rowNumbers, actorEmail) {
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(20000)) throw new Error('Another Prodtus send is running. Try again in a moment.');
  var queued = 0, skipped = 0;
  try {
    var header = prodtusHeader_(sheet);
    var col = function (name) { return header.indexOf(name) + 1; };
    if (col('prodtus_record_id') < 1 || col('delivery_status') < 1) throw new Error('Intake sheet is missing prodtus_record_id or delivery_status columns.');
    var log = prodtusLogSheet_();
    var now = new Date();
    for (var i = 0; i < rowNumbers.length; i++) {
      var r = rowNumbers[i];
      // Display values match what the Sheets API returns to reconciliation, so both paths hash the same text.
      var values = sheet.getRange(r, 1, 1, header.length).getDisplayValues()[0];
      var rowObj = {};
      for (var c = 0; c < header.length; c++) rowObj[header[c]] = values[c];
      var problem = prodtusRowProblem_(rowObj);
      if (problem) {
        sheet.getRange(r, col('delivery_status')).setValue('Not sent: ' + problem);
        skipped++;
        continue;
      }
      var recordId = String(rowObj.prodtus_record_id || '').trim();
      if (!recordId) {
        recordId = Utilities.getUuid();
        sheet.getRange(r, col('prodtus_record_id')).setValue(recordId);
      }
      var env = prodtusBuildEnvelope_({
        spreadsheetId: sheet.getParent().getId(),
        sheetId: sheet.getSheetId(),
        sheetName: sheet.getName(),
        rowNumber: r,
        recordId: recordId,
        rowObj: rowObj,
        actorEmail: actorEmail || '',
        eventId: Utilities.getUuid(),
        occurredAt: now.toISOString()
      });
      log.appendRow([env.event_id, recordId, r, env.idempotency_key, now.toISOString(), 0, 'queued', '', '', now.toISOString(), JSON.stringify(env)]);
      sheet.getRange(r, col('delivery_status')).setValue('Queued ' + Utilities.formatDate(now, Session.getScriptTimeZone(), 'HH:mm'));
      queued++;
    }
  } finally {
    lock.releaseLock();
  }
  prodtusDeliverDue_(cfg);
  return { queued: queued, skipped: skipped };
}

/** Time-driven trigger: retries deliveries whose next_retry_at has passed. */
function prodtusRetryDue() {
  prodtusDeliverDue_(prodtusConfig_());
}

/** Menu: puts failed deliveries back in the queue for one more round of attempts. */
function prodtusRetryFailed() {
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(20000)) return;
  try {
    var log = prodtusLogSheet_();
    var data = log.getDataRange().getValues();
    var h = data[0];
    for (var i = 1; i < data.length; i++) {
      if (data[i][h.indexOf('state')] === 'failed') {
        log.getRange(i + 1, h.indexOf('state') + 1).setValue('queued');
        log.getRange(i + 1, h.indexOf('attempts') + 1).setValue(0);
        log.getRange(i + 1, h.indexOf('next_retry_at') + 1).setValue(new Date().toISOString());
      }
    }
  } finally {
    lock.releaseLock();
  }
  prodtusDeliverDue_(prodtusConfig_());
}

function prodtusDeliverDue_(cfg) {
  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(1000)) return; // another run is delivering; it will pick these up
  try {
    var log = prodtusLogSheet_();
    var data = log.getDataRange().getValues();
    var h = data[0];
    var idx = function (n) { return h.indexOf(n); };
    var sheet = SpreadsheetApp.getActive().getSheetByName(cfg.sheetName);
    var sent = 0;
    var nowMs = Date.now();
    for (var i = 1; i < data.length && sent < PRODTUS_MAX_PER_RUN; i++) {
      var row = data[i];
      var state = row[idx('state')];
      if (state !== 'queued' && state !== 'retrying') continue;
      if (new Date(row[idx('next_retry_at')]).getTime() > nowMs) continue;

      var body = String(row[idx('payload')]);
      var attempts = Number(row[idx('attempts')] || 0) + 1;
      var code = 0, text = '';
      try {
        var ts = String(Math.floor(Date.now() / 1000));
        var resp = UrlFetchApp.fetch(cfg.url, {
          method: 'post',
          contentType: 'application/json',
          payload: body,
          muteHttpExceptions: true,
          followRedirects: false,
          headers: {
            'X-Prodtus-Timestamp': ts,
            'X-Prodtus-Signature': prodtusSign_(cfg.secret, ts, body),
            'X-Prodtus-Event-Id': String(row[idx('event_id')])
          }
        });
        code = resp.getResponseCode();
        text = resp.getContentText();
      } catch (err) {
        code = 0;
        text = '';
      }
      sent++;
      var result = prodtusClassify_(code, text);
      var newState = result.state === 'delivered' ? 'delivered' : result.state === 'rejected' ? 'rejected' : (attempts >= PRODTUS_MAX_ATTEMPTS ? 'failed' : 'retrying');
      var next = newState === 'retrying' ? new Date(nowMs + prodtusBackoffMs_(attempts)).toISOString() : '';
      log.getRange(i + 1, 1, 1, h.length).setValues([[
        row[idx('event_id')], row[idx('record_id')], row[idx('row_number')], row[idx('idempotency_key')], row[idx('created_at')],
        attempts, newState, code, result.message.slice(0, 300), next, newState === 'delivered' ? '' : body
      ]]);
      prodtusSetDeliveryStatus_(sheet, String(row[idx('record_id')]), newState, result.message, next);
    }
  } finally {
    lock.releaseLock();
  }
}

/** Finds the row by its record id (rows may have moved since queueing) and updates delivery_status. */
function prodtusSetDeliveryStatus_(sheet, recordId, state, message, next) {
  if (!sheet) return;
  var header = prodtusHeader_(sheet);
  var idCol = header.indexOf('prodtus_record_id') + 1;
  var statusCol = header.indexOf('delivery_status') + 1;
  if (idCol < 1 || statusCol < 1 || sheet.getLastRow() < 2) return;
  var ids = sheet.getRange(2, idCol, sheet.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === recordId) {
      var label = state === 'delivered' ? message
        : state === 'retrying' ? message + '; retrying ' + Utilities.formatDate(new Date(next), Session.getScriptTimeZone(), 'HH:mm')
        : state === 'failed' ? 'Failed after ' + PRODTUS_MAX_ATTEMPTS + ' attempts: ' + message + ' (Prodtus > Retry failed deliveries)'
        : message;
      sheet.getRange(i + 2, statusCol).setValue(label);
      return;
    }
  }
}
