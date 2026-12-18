import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  STATE_SCHEMA_VERSION,
  INTAKE_COLUMNS,
  STATE_TABS,
  SheetsClient,
  StateStore,
  TwentyClient,
  claimEvent,
  contentHash,
  idempotencyKey,
  processEvent,
  reconcileIntakeSheet,
  sign,
  verifyRequest,
  type ProcessDeps,
} from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";

const STATE_ID = "state-spreadsheet-0001";
const INTAKE_ID = "intake-spreadsheet-0001";
const SHEET_ID = 101;
const TAB = "Prospect Intake";
const SECRET = "unit-test-secret";

type World = ReturnType<typeof makeWorld>;
function makeWorld(twentyOpts = {}) {
  const sheetsEmu = createSheetsEmulator();
  for (const [tab, cols] of Object.entries(STATE_TABS)) sheetsEmu.seed(STATE_ID, tab, [...cols]);
  sheetsEmu.seed(INTAKE_ID, TAB, [...INTAKE_COLUMNS]);
  const twentyFake = createTwentyFake(twentyOpts);
  const sheets = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: sheetsEmu.http });
  const deps: ProcessDeps & { intakeSheets: SheetsClient } = {
    store: new StateStore(sheets, STATE_ID),
    twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: twentyFake.http }),
    twentyPublicUrl: "https://crm.prodtus.test",
    intakeSheets: sheets,
  };
  return { sheetsEmu, twentyFake, deps };
}

function envelopeFor(recordId: string, data: Record<string, string>, eventId = randomUUID()) {
  const hash = contentHash(data);
  return {
    schema_version: "1.0",
    event_id: eventId,
    event_type: "google_sheets.row_submitted",
    source: { system: "google_sheets", spreadsheet_id: INTAKE_ID, sheet_id: SHEET_ID, sheet_name: TAB, row_number: 2, record_id: recordId },
    occurred_at: "2026-12-18T10:00:00.000Z",
    actor: { email: "operator@example.com" },
    data,
    content_hash: hash,
    idempotency_key: idempotencyKey({ spreadsheetId: INTAKE_ID, sheetId: SHEET_ID, recordId, contentHash: hash }),
  };
}

function signed(env: object, now = 1797630000) {
  const rawBody = JSON.stringify(env);
  const ts = String(now);
  return { rawBody, headers: { "x-prodtus-timestamp": ts, "x-prodtus-signature": sign(SECRET, ts, rawBody), "x-prodtus-event-id": (env as any).event_id } };
}

const intakeEnv = { hmacSecret: SECRET, allowedSheets: [`${INTAKE_ID}:${SHEET_ID}`] };

/** Runs the same three steps the n8n workflow runs. */
async function deliver(w: World, env: object) {
  const req = signed(env);
  const v = verifyRequest({ ...req, env: intakeEnv, nowSeconds: 1797630010 });
  if (!v.ok) return { reply: v.reply };
  const claim = await claimEvent(w.deps.store, v.envelope, { correlationId: v.correlationId });
  if (claim.kind === "duplicate") return { reply: claim.reply };
  const outcome = await processEvent(w.deps, v.envelope, claim, { correlationId: v.correlationId });
  return { reply: claim.reply, outcome };
}

function seedIntakeRow(w: World, row: Record<string, string>) {
  const existing = w.sheetsEmu.rows(INTAKE_ID, TAB);
  w.sheetsEmu.seed(INTAKE_ID, TAB, [...INTAKE_COLUMNS], [...existing, row]);
}

describe("verifyRequest", () => {
  it("rejects before touching any system", () => {
    const env = envelopeFor(randomUUID(), { company_name: "Acme", website: "acme.com" });
    const req = signed(env);
    const bad = verifyRequest({ ...req, headers: { ...req.headers, "x-prodtus-signature": "sha256=" + "1".repeat(64) }, env: intakeEnv, nowSeconds: 1797630010 });
    expect(bad).toMatchObject({ ok: false, reply: { status: 401, body: { reason: "bad_signature" } } });
    const stale = verifyRequest({ ...req, env: intakeEnv, nowSeconds: 1797630000 + 301 });
    expect(stale).toMatchObject({ ok: false, reply: { status: 401, body: { reason: "stale_timestamp" } } });
  });
  it("rejects unknown sheets, malformed JSON, schema errors and tampered keys", () => {
    const env = envelopeFor(randomUUID(), { company_name: "Acme", website: "acme.com" });
    expect(verifyRequest({ ...signed(env), env: { ...intakeEnv, allowedSheets: [] }, nowSeconds: 1797630010 })).toMatchObject({ ok: false, reply: { status: 403 } });
    const junk = "{not json";
    expect(verifyRequest({ rawBody: junk, headers: { "x-prodtus-timestamp": "1797630000", "x-prodtus-signature": sign(SECRET, "1797630000", junk) }, env: intakeEnv, nowSeconds: 1797630010 })).toMatchObject({ ok: false, reply: { status: 400, body: { reason: "malformed_json" } } });
    expect(verifyRequest({ ...signed({ ...env, extra: 1 }), env: intakeEnv, nowSeconds: 1797630010 })).toMatchObject({ ok: false, reply: { status: 422 } });
    expect(verifyRequest({ ...signed({ ...env, idempotency_key: env.idempotency_key + "x" }), env: intakeEnv, nowSeconds: 1797630010 })).toMatchObject({ ok: false, reply: { body: { reason: "idempotency_key_mismatch" } } });
    expect(verifyRequest({ ...signed({ ...env, data: { ...env.data, website: "evil.com" } }), env: intakeEnv, nowSeconds: 1797630010 })).toMatchObject({ ok: false, reply: { body: { reason: "content_hash_mismatch" } } });
  });
});

describe("intake flow (Sheets emulator + Twenty fake)", () => {
  let w: World;
  beforeEach(() => {
    w = makeWorld();
  });

  it("creates a company and contact once, records provenance, and writes the outcome back", async () => {
    const recordId = randomUUID();
    const data = { company_name: "Acme Analytics", website: "https://www.acme-analytics.io/", contact_name: "Asha Rao", contact_email: "asha@acme-analytics.io", contact_title: "COO" };
    seedIntakeRow(w, { prodtus_record_id: recordId, ...data, ready_to_sync: "TRUE" });
    const r = await deliver(w, envelopeFor(recordId, data));
    expect(r.reply.status).toBe(202);
    expect(r.outcome).toMatchObject({ status: "succeeded", outcome: "company_created" });
    expect(w.twentyFake.companies.size).toBe(1);
    expect(w.twentyFake.people.size).toBe(1);
    const company = [...w.twentyFake.companies.values()][0];
    expect(company.domainName.primaryLinkUrl).toBe("https://acme-analytics.io");

    const receipts = w.sheetsEmu.rows(STATE_ID, "event_receipts");
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ status: "succeeded", twenty_company_id: company.id });
    expect(w.sheetsEmu.rows(STATE_ID, "identity_map").map((r: any) => r.canonical_object_type).sort()).toEqual(["company", "person"]);
    expect(w.sheetsEmu.rows(STATE_ID, "workflow_runs")[0]).toMatchObject({ workflow_key: "gsheets_intake_v1", status: "succeeded" });
    expect(w.sheetsEmu.rows(INTAKE_ID, TAB)[0]).toMatchObject({ sync_status: "synced", twenty_company_id: company.id, twenty_company_url: `https://crm.prodtus.test/object/company/${company.id}` });
  });

  it("a duplicate delivery of the same event, or a new event for the same content, writes nothing to Twenty", async () => {
    const recordId = randomUUID();
    const data = { company_name: "Acme", website: "acme.com" };
    const env = envelopeFor(recordId, data);
    await deliver(w, env);
    const writesBefore = w.twentyFake.calls.filter((c: any) => c.method !== "GET").length;
    const again = await deliver(w, env);
    const retried = await deliver(w, envelopeFor(recordId, data)); // Apps Script retry with a new event id
    expect(again.reply).toMatchObject({ status: 200, body: { status: "duplicate", original_status: "succeeded" } });
    expect(retried.reply.body.status).toBe("duplicate");
    expect(w.twentyFake.calls.filter((c: any) => c.method !== "GET").length).toBe(writesBefore);
    expect(w.twentyFake.companies.size).toBe(1);
  });

  it("two concurrent deliveries of the same row produce one business outcome", async () => {
    const recordId = randomUUID();
    const data = { company_name: "Race Co", website: "race.co" };
    const [a, b] = await Promise.all([deliver(w, envelopeFor(recordId, data)), deliver(w, envelopeFor(recordId, data))]);
    const statuses = [a.reply.body.status, b.reply.body.status].sort();
    expect(statuses).toEqual(["accepted", "duplicate"]);
    expect(w.twentyFake.companies.size).toBe(1);
  });

  it("matches an existing company by domain and never overwrites its name", async () => {
    const existing = { id: "c-1", name: "Acme Incorporated", domainName: { primaryLinkUrl: "https://acme.com" }, deletedAt: null };
    w.twentyFake.companies.set("c-1", existing);
    w.twentyFake.companies.set("c-2", { id: "c-2", name: "Not Acme", domainName: { primaryLinkUrl: "https://notacme.com" }, deletedAt: null });
    const r = await deliver(w, envelopeFor(randomUUID(), { company_name: "ACME Ltd", website: "www.acme.com" }));
    expect(r.outcome).toMatchObject({ status: "succeeded", outcome: "company_matched", companyId: "c-1" });
    expect(existing.name).toBe("Acme Incorporated");
    expect(w.sheetsEmu.rows(STATE_ID, "conflicts")[0]).toMatchObject({ field: "name", current_value: "Acme Incorporated", proposed_value: "ACME Ltd", entity_type: "company" });
  });

  it("does not blank a verified contact field with an empty sheet value", async () => {
    w.twentyFake.companies.set("c-1", { id: "c-1", name: "Acme", domainName: { primaryLinkUrl: "https://acme.com" }, deletedAt: null });
    const person = { id: "p-1", name: { firstName: "Asha", lastName: "Rao" }, emails: { primaryEmail: "asha@acme.com" }, jobTitle: "CTO", companyId: "c-1", deletedAt: null };
    w.twentyFake.people.set("p-1", person);
    await deliver(w, envelopeFor(randomUUID(), { website: "acme.com", contact_name: "Asha Rao", contact_email: "ASHA@acme.com" }));
    expect(person.jobTitle).toBe("CTO");
    expect(w.twentyFake.people.size).toBe(1);
  });

  it("routes a row with no usable domain to review without calling Twenty", async () => {
    const r = await deliver(w, envelopeFor(randomUUID(), { company_name: "Mystery Ltd", contact_email: "x@gmail.com" }));
    expect(r.outcome).toMatchObject({ status: "needs_manual_review" });
    expect(w.twentyFake.calls).toHaveLength(0);
    expect(w.sheetsEmu.rows(STATE_ID, "review_queue")[0]).toMatchObject({ reason: "company_domain_missing", status: "open" });
  });

  it("sends ambiguous domain matches to review instead of picking one", async () => {
    w.twentyFake.companies.set("a", { id: "a", name: "Dup A", domainName: { primaryLinkUrl: "https://dup.io" }, deletedAt: null });
    w.twentyFake.companies.set("b", { id: "b", name: "Dup B", domainName: { primaryLinkUrl: "http://www.dup.io/" }, deletedAt: null });
    const r = await deliver(w, envelopeFor(randomUUID(), { company_name: "Dup", website: "dup.io" }));
    expect(r.outcome).toMatchObject({ status: "needs_manual_review", outcome: "duplicate_candidates" });
    expect(w.sheetsEmu.rows(STATE_ID, "review_queue")[0].candidate_ids.split(",").sort()).toEqual(["a", "b"]);
  });

  it("a Twenty outage marks the event failed (no false success) and a later delivery retries it", async () => {
    w = makeWorld({ failNext: [{ method: "POST", path: "/rest/companies", status: 503 }] });
    const recordId = randomUUID();
    const data = { company_name: "Flaky", website: "flaky.dev" };
    const first = await deliver(w, envelopeFor(recordId, data));
    expect(first.outcome).toMatchObject({ status: "failed", errorCode: "twenty_503", retryable: true });
    expect(w.twentyFake.companies.size).toBe(0);
    const second = await deliver(w, envelopeFor(recordId, data));
    expect(second.outcome).toMatchObject({ status: "succeeded" });
    expect(w.twentyFake.companies.size).toBe(1);
  });
});

describe("reconciliation", () => {
  it("processes ready rows missed by Apps Script, skips synced ones, and never duplicates a webhook outcome", async () => {
    const w = makeWorld();
    const syncedId = randomUUID();
    const syncedData = { company_name: "Done Co", website: "done.co" };
    seedIntakeRow(w, { prodtus_record_id: syncedId, ...syncedData, ready_to_sync: "TRUE" });
    await deliver(w, envelopeFor(syncedId, syncedData)); // webhook path, marks row synced
    seedIntakeRow(w, { prodtus_record_id: "", company_name: "Missed Co", website: "missed.co", ready_to_sync: "TRUE" });
    seedIntakeRow(w, { prodtus_record_id: randomUUID(), company_name: "Draft Co", website: "draft.co", ready_to_sync: "" });

    const results = await reconcileIntakeSheet(w.deps, { spreadsheetId: INTAKE_ID, sheetId: SHEET_ID, sheetName: TAB }, {});
    const byAction = results.map((r) => r.action);
    expect(byAction).toContain("skipped_synced");
    expect(byAction).toContain("assigned_record_id");
    expect(results.find((r) => r.action === "processed")).toMatchObject({ status: "succeeded" });
    expect([...w.twentyFake.companies.values()].map((c: any) => c.name).sort()).toEqual(["Done Co", "Missed Co"]);

    // Running again changes nothing.
    const again = await reconcileIntakeSheet(w.deps, { spreadsheetId: INTAKE_ID, sheetId: SHEET_ID, sheetName: TAB }, {});
    expect(again.filter((r) => r.action === "processed")).toHaveLength(0);
    expect(w.twentyFake.companies.size).toBe(2);
  });

  it("repairs a row whose write-back was lost, without reprocessing", async () => {
    const w = makeWorld();
    const id = randomUUID();
    const data = { company_name: "Lost Writeback", website: "lost.example" };
    seedIntakeRow(w, { prodtus_record_id: id, ...data, ready_to_sync: "TRUE" });
    const v = verifyRequest({ ...signed(envelopeFor(id, data)), env: intakeEnv, nowSeconds: 1797630010 });
    if (!v.ok) throw new Error("setup");
    const claim = await claimEvent(w.deps.store, v.envelope, { correlationId: "c" });
    if (claim.kind !== "owner") throw new Error("setup");
    await processEvent({ ...w.deps, intakeSheets: undefined }, v.envelope, claim, { correlationId: "c" }); // no write-back
    expect(w.sheetsEmu.rows(INTAKE_ID, TAB)[0].sync_status).toBe("");
    const res = await reconcileIntakeSheet(w.deps, { spreadsheetId: INTAKE_ID, sheetId: SHEET_ID, sheetName: TAB }, {});
    expect(res[0]).toMatchObject({ action: "duplicate", status: "succeeded" });
    expect(w.sheetsEmu.rows(INTAKE_ID, TAB)[0].sync_status).toBe("synced");
    expect(w.twentyFake.companies.size).toBe(1);
  });

  it("dead-letters a row after repeated failures", async () => {
    const w = makeWorld({ failNext: Array.from({ length: 5 }, () => ({ method: "POST", path: "/rest/companies", status: 500 })) });
    seedIntakeRow(w, { prodtus_record_id: randomUUID(), company_name: "Broken", website: "broken.example", ready_to_sync: "TRUE" });
    const ref = { spreadsheetId: INTAKE_ID, sheetId: SHEET_ID, sheetName: TAB };
    for (let i = 0; i < 5; i++) await reconcileIntakeSheet(w.deps, ref, {});
    const last = await reconcileIntakeSheet(w.deps, ref, {});
    expect(last[0]).toMatchObject({ action: "dead_letter" });
    expect(w.sheetsEmu.rows(INTAKE_ID, TAB)[0].sync_status).toBe("dead_letter");
    expect(w.twentyFake.companies.size).toBe(0);
  });
});

describe("sheet setup", () => {
  it("creates missing tabs and headers once, and reports the intake sheet id", async () => {
    const emu = createSheetsEmulator();
    const sheets = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http });
    const { setupSheets } = await import("../src/setup");
    const first = await setupSheets(sheets, { stateSpreadsheetId: "S", intakeSpreadsheetId: "I", intakeTab: "Prospect Intake" });
    expect(first.created).toHaveLength(Object.keys(STATE_TABS).length + 1);
    expect(typeof first.intakeSheetId).toBe("number");
    expect(emu.rows("S", "config")[0]).toMatchObject({ key: "schema_version", value: STATE_SCHEMA_VERSION });
    expect(emu.structural.some((r: any) => r.setDataValidation)).toBe(true);
    const second = await setupSheets(sheets, { stateSpreadsheetId: "S", intakeSpreadsheetId: "I", intakeTab: "Prospect Intake" });
    expect(second.created).toEqual([]);
    expect(second.headersWritten).toEqual([]);
    expect(emu.rows("S", "config")).toHaveLength(1);
  });

  it("migrates an older State sheet by adding new columns after the existing ones", async () => {
    const emu = createSheetsEmulator();
    const sheets = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http });
    const { setupSheets } = await import("../src/setup");
    await setupSheets(sheets, { stateSpreadsheetId: "S" });
    // Pretend this sheet was made by schema v2: no subject column, one existing receipt.
    const v2 = STATE_TABS.event_receipts.filter((c) => c !== "subject");
    emu.seed("S", "event_receipts", [...v2], [{ event_id: "e1", status: "succeeded" }]);
    const cfg = emu.rows("S", "config")[0];
    await sheets.updateRow("S", "config", Number(cfg._row), { value: "2" });
    const fresh = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http });
    const report = await setupSheets(fresh, { stateSpreadsheetId: "S" });
    expect(report.headersWritten).toEqual(["state/event_receipts (+subject)"]);
    expect(emu.rows("S", "event_receipts")[0]).toMatchObject({ event_id: "e1", status: "succeeded", subject: "" });
    expect(emu.rows("S", "config")[0]).toMatchObject({ value: STATE_SCHEMA_VERSION });
  });
});
