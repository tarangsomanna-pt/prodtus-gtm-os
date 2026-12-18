// End-to-end acceptance run against the real local stack:
//   signed request -> n8n gsheets_intake_v1 -> Twenty v2.9.0 (real) + State sheet (emulator)
// Run inside the `prodtus` Docker network: see docs/testing/e2e.md.
import { randomUUID, createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../../packages/core/dist/index.cjs");

const N8N = process.env.N8N_URL || "http://n8n:5678";
const SHEETS = process.env.SHEETS_URL || "http://sheets-emulator:8099";
const TWENTY = process.env.TWENTY_API_URL || "http://twenty-server:3000";
const TWENTY_KEY = process.env.TWENTY_API_KEY;
const SECRET = process.env.PRODTUS_HMAC_SECRET;
const INTAKE_ID = "intake-local-0001";
const STATE_ID = "state-local-0001";
const SHEET_ID = 101;
const TAB = "Prospect Intake";
const RUN = createHash("sha256").update(String(Date.now())).digest("hex").slice(0, 6);

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = async (id, tab) => (await fetch(`${SHEETS}/_debug/rows?id=${encodeURIComponent(id)}&tab=${encodeURIComponent(tab)}`)).json();
const twenty = async (path) => (await fetch(`${TWENTY}${path}`, { headers: { authorization: `Bearer ${TWENTY_KEY}` } })).json();
const companiesByDomain = async (d) =>
  ((await twenty(`/rest/companies?limit=60&filter=${encodeURIComponent(`domainName.primaryLinkUrl[ilike]:"%${d}%"`)}`)).data.companies || []).filter(
    (c) => core.normaliseDomain(c.domainName.primaryLinkUrl) === d,
  );

function envelope(recordId, data, eventId = randomUUID()) {
  const hash = core.contentHash(data);
  return {
    schema_version: "1.0",
    event_id: eventId,
    event_type: "google_sheets.row_submitted",
    source: { system: "google_sheets", spreadsheet_id: INTAKE_ID, sheet_id: SHEET_ID, sheet_name: TAB, row_number: 2, record_id: recordId },
    occurred_at: new Date().toISOString(),
    actor: { email: "operator@example.com" },
    data,
    content_hash: hash,
    idempotency_key: core.idempotencyKey({ spreadsheetId: INTAKE_ID, sheetId: SHEET_ID, recordId, contentHash: hash }),
  };
}

async function post(env, { secret = SECRET, ts = Math.floor(Date.now() / 1000), mutate } = {}) {
  let body = JSON.stringify(env);
  const sig = core.sign(secret, String(ts), body);
  if (mutate) body = mutate(body);
  const res = await fetch(`${N8N}/webhook/prodtus/gsheets-intake-v1`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-prodtus-timestamp": String(ts), "x-prodtus-signature": sig, "x-prodtus-event-id": env.event_id },
    body,
  });
  let json = {};
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  return undefined;
}

async function seedIntake(rowsToSeed) {
  await fetch(`${SHEETS}/_debug/seed`, {
    method: "POST",
    body: JSON.stringify({ id: INTAKE_ID, tab: TAB, header: [...core.INTAKE_COLUMNS], rows: rowsToSeed }),
  });
}

async function main() {
  await fetch(`${SHEETS}/_debug/reset`, { method: "POST" });
  const domain = `acme-${RUN}.example`;
  const recordId = randomUUID();
  const data = { company_name: `Acme ${RUN}`, website: `https://www.${domain}/`, contact_name: "Asha Rao", contact_email: `asha@${domain}`, contact_title: "COO" };
  await seedIntake([{ prodtus_record_id: recordId, ...data, ready_to_sync: "TRUE" }]);

  // 1. Valid event: accepted, then processed.
  const env1 = envelope(recordId, data);
  const r1 = await post(env1);
  check("valid event is acknowledged as accepted (202)", r1.status === 202 && r1.json.status === "accepted", `${r1.status} ${JSON.stringify(r1.json)}`);
  const receipt = await waitFor(async () => (await rows(STATE_ID, "event_receipts")).find((r) => r.event_id === env1.event_id && r.status !== "processing"));
  check("receipt reaches succeeded", receipt?.status === "succeeded", receipt?.status);
  const companies = await companiesByDomain(domain);
  check("exactly one company exists in Twenty for the domain", companies.length === 1, `found ${companies.length}`);
  check("receipt points at that Twenty company", receipt?.twenty_company_id === companies[0]?.id);
  const people = (await twenty(`/rest/people?filter=${encodeURIComponent(`emails.primaryEmail[ilike]:"asha@${domain}"`)}`)).data.people;
  check("contact created and linked to the company", people.length === 1 && people[0].companyId === companies[0]?.id);
  const intakeRow = (await rows(INTAKE_ID, TAB))[0];
  check("intake row shows synced with a Twenty link", intakeRow.sync_status === "synced" && intakeRow.twenty_company_url.endsWith(companies[0]?.id ?? "x"), intakeRow.sync_status);

  // 2. Duplicate delivery (same event) and Apps Script retry (new event id, same content).
  const r2 = await post(env1);
  const r3 = await post(envelope(recordId, data));
  check("duplicate event is answered as duplicate", r2.json.status === "duplicate", JSON.stringify(r2.json));
  check("retry with a new event id is answered as duplicate", r3.json.status === "duplicate", JSON.stringify(r3.json));
  await sleep(1500);
  check("still one company after duplicates", (await companiesByDomain(domain)).length === 1);

  // 3. Security rejections, before any side effect.
  const before = (await rows(STATE_ID, "event_receipts")).length;
  const bad = await post(envelope(randomUUID(), { company_name: "Evil", website: "evil.example" }), { secret: "wrong-secret-wrong-secret-wrong!!" });
  check("invalid HMAC is rejected with 401", bad.status === 401 && bad.json.reason === "bad_signature", `${bad.status} ${bad.json.reason}`);
  const stale = await post(envelope(randomUUID(), { company_name: "Old", website: "old.example" }), { ts: Math.floor(Date.now() / 1000) - 3600 });
  check("expired timestamp is rejected with 401", stale.status === 401 && stale.json.reason === "stale_timestamp", `${stale.status} ${stale.json.reason}`);
  const tampered = await post(envelope(randomUUID(), { company_name: "T", website: "t.example" }), { mutate: (b) => b.replace("t.example", "x.example") });
  check("tampered body is rejected", tampered.status === 401, String(tampered.status));
  const foreign = envelope(randomUUID(), { company_name: "F", website: "f.example" });
  foreign.source.spreadsheet_id = "someone-elses-sheet-01";
  foreign.idempotency_key = core.idempotencyKey({ spreadsheetId: foreign.source.spreadsheet_id, sheetId: SHEET_ID, recordId: foreign.source.record_id, contentHash: foreign.content_hash });
  const fr = await post(foreign);
  check("unknown spreadsheet is rejected with 403", fr.status === 403, String(fr.status));
  check("rejected requests left no receipts", (await rows(STATE_ID, "event_receipts")).length === before);

  // 4. Missing domain goes to review, Twenty untouched.
  const noDomain = envelope(randomUUID(), { company_name: `Mystery ${RUN}`, contact_email: "someone@gmail.com" });
  await post(noDomain);
  const review = await waitFor(async () => (await rows(STATE_ID, "review_queue")).find((r) => r.reason.includes("company_domain_missing")));
  check("row without a usable domain is routed to review", !!review);

  // 5. Existing company: safe update, trusted name kept, conflict recorded.
  const recordId2 = randomUUID();
  const env5 = envelope(recordId2, { company_name: `ACME RENAMED ${RUN}`, website: domain });
  await post(env5);
  const r5 = await waitFor(async () => (await rows(STATE_ID, "event_receipts")).find((r) => r.event_id === env5.event_id && r.status !== "processing"));
  const after = await companiesByDomain(domain);
  check("existing company matched, not duplicated", r5?.outcome === "company_matched" && after.length === 1, r5?.outcome);
  check("trusted CRM name not overwritten", after[0]?.name === `Acme ${RUN}`, after[0]?.name);
  check("name conflict stored for review", (await rows(STATE_ID, "conflicts")).some((c) => c.proposed_value === `ACME RENAMED ${RUN}`));

  // 6. Reconciliation: a ready row that never reached n8n, plus the already-synced row.
  const missedDomain = `missed-${RUN}.example`;
  const current = await rows(INTAKE_ID, TAB);
  await seedIntake([
    ...current.map(({ _row, ...r }) => r),
    { prodtus_record_id: "", company_name: `Missed ${RUN}`, website: missedDomain, ready_to_sync: "TRUE" },
  ]);
  return { missedDomain, domain };
}

const phase = process.argv[2] || "main";
if (phase === "main") {
  const ctx = await main();
  console.log(`CTX ${ctx.missedDomain} ${ctx.domain}`);
} else if (phase === "after-reconcile") {
  const [missedDomain, domain] = process.argv.slice(3);
  const missed = await companiesByDomain(missedDomain);
  check("reconciliation created the missed row's company once", missed.length === 1, `found ${missed.length}`);
  check("reconciliation did not duplicate the webhook-synced company", (await companiesByDomain(domain)).length === 1);
  const rowsNow = await rows(INTAKE_ID, TAB);
  check("missed row got a record id and is marked synced", rowsNow.some((r) => r.company_name.startsWith("Missed") && r.prodtus_record_id && r.sync_status === "synced"));
  const runs = await rows(STATE_ID, "workflow_runs");
  check("reconcile run recorded in workflow_runs", runs.some((r) => r.workflow_key === "gsheets_reconcile_v1"));
} else if (phase === "outage") {
  // Twenty is stopped by the caller before this phase.
  const env = envelope(randomUUID(), { company_name: `Outage ${RUN}`, website: `outage-${RUN}.example` });
  const r = await post(env);
  check("event is still accepted while Twenty is down (receipt stored first)", r.status === 202, String(r.status));
  const rec = await waitFor(async () => (await rows(STATE_ID, "event_receipts")).find((x) => x.event_id === env.event_id && x.status !== "processing"), 60000);
  check("receipt marked failed, not succeeded (no false success)", rec?.status === "failed", `${rec?.status} ${rec?.error_code}`);
  const runs = await rows(STATE_ID, "workflow_runs");
  check("failed run visible in workflow_runs", runs.some((x) => x.correlation_id === rec?.correlation_id && x.status === "failed"));
  console.log(`CTX outage-${RUN}.example`);
} else if (phase === "after-second-reconcile") {
  const [missedDomain] = process.argv.slice(3);
  check("second reconciliation run creates nothing new", (await companiesByDomain(missedDomain)).length === 1);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
