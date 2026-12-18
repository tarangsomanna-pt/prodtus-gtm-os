/**
 * Pure functions: envelope building, canonical hashing and signing.
 * They must produce exactly what packages/core expects (identity.ts, hmac.ts).
 * Covered by google-apps-script/tests/relay.test.mjs, which runs this file against the core library.
 */

/** Field order for the canonical row JSON. Must match INTAKE_FIELDS in packages/core/src/identity.ts. */
var PRODTUS_INTAKE_FIELDS = ['company_name', 'website', 'contact_name', 'contact_email', 'contact_title', 'source_note'];

function prodtusBytesToHex_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] & 0xff;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

/** Canonical row data: fields in fixed order, trimmed, empty values omitted. */
function prodtusCanonicalData_(rowObj) {
  var data = {};
  for (var i = 0; i < PRODTUS_INTAKE_FIELDS.length; i++) {
    var f = PRODTUS_INTAKE_FIELDS[i];
    var v = rowObj[f];
    if (v === undefined || v === null) continue;
    var s = String(v).trim();
    if (s !== '') data[f] = s;
  }
  return data;
}

function prodtusContentHash_(data) {
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(data), Utilities.Charset.UTF_8);
  return prodtusBytesToHex_(digest);
}

/**
 * Builds the v1.0 event envelope for one intake row.
 * @param {Object} p {spreadsheetId, sheetId, sheetName, rowNumber, recordId, rowObj, actorEmail, eventId, occurredAt}
 */
function prodtusBuildEnvelope_(p) {
  var data = prodtusCanonicalData_(p.rowObj);
  var hash = prodtusContentHash_(data);
  var env = {
    schema_version: '1.0',
    event_id: p.eventId,
    event_type: 'google_sheets.row_submitted',
    source: {
      system: 'google_sheets',
      spreadsheet_id: p.spreadsheetId,
      sheet_id: p.sheetId,
      sheet_name: p.sheetName,
      row_number: p.rowNumber,
      record_id: p.recordId
    },
    occurred_at: p.occurredAt,
    data: data,
    content_hash: hash,
    idempotency_key: p.spreadsheetId + ':' + p.sheetId + ':' + p.recordId + ':' + hash.slice(0, 16)
  };
  if (p.actorEmail) env.actor = { email: p.actorEmail };
  return env;
}

/** "sha256=" + hex(HMAC_SHA256(secret, timestamp + "." + body)). */
function prodtusSign_(secret, timestamp, body) {
  var sig = Utilities.computeHmacSha256Signature(timestamp + '.' + body, secret, Utilities.Charset.UTF_8);
  return 'sha256=' + prodtusBytesToHex_(sig);
}

/** Why a row cannot be sent yet, or '' when it can. Only light validation: n8n owns the rules. */
function prodtusRowProblem_(rowObj) {
  var data = prodtusCanonicalData_(rowObj);
  if (!data.company_name && !data.website && !data.contact_email) return 'Add a company name, website or contact email first.';
  if (data.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.contact_email)) return 'Contact email looks invalid.';
  if (JSON.stringify(data).length > 8000) return 'Row is too long to send.';
  return '';
}

var PRODTUS_MAX_ATTEMPTS = 6;

/** Exponential backoff with full jitter: up to 1, 2, 4, 8, 16 minutes. */
function prodtusBackoffMs_(attempt, random) {
  var cap = Math.min(16, Math.pow(2, Math.max(0, attempt - 1))) * 60 * 1000;
  return Math.floor((random === undefined ? Math.random() : random) * cap) + 30 * 1000;
}

/**
 * Classifies an HTTP outcome. Returns {state, message}:
 * state 'delivered' (n8n accepted or already has it), 'retry' (temporary), 'rejected' (permanent).
 */
function prodtusClassify_(code, bodyText) {
  var body = {};
  try { body = JSON.parse(bodyText || '{}'); } catch (e) { body = {}; }
  if (code >= 200 && code < 300) {
    if (body.status === 'accepted') return { state: 'delivered', message: 'Accepted by Prodtus' };
    if (body.status === 'duplicate') return { state: 'delivered', message: 'Already received (' + (body.original_status || 'in progress') + ')' };
    return { state: 'retry', message: 'Unexpected reply from Prodtus' };
  }
  if (code === 408 || code === 429 || code >= 500 || code === 0) return { state: 'retry', message: 'Temporary error ' + code };
  if (code === 401 && body.reason === 'stale_timestamp') return { state: 'retry', message: 'Clock skew; retrying' };
  return { state: 'rejected', message: 'Rejected: ' + (body.reason || ('HTTP ' + code)) };
}
