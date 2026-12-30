import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  OpenGtmClient,
  STATE_TABS,
  SheetsClient,
  StateStore,
  TwentyClient,
  prospectsFromReceipts,
  syncOpenGtm,
  workbenchAction,
  workbenchView,
  type ProcessDeps,
} from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";
// @ts-expect-error plain JS test support
import { createOpenGtmFake } from "./support/opengtm-fake.mjs";

const STATE_ID = "state-1";
const NOW = new Date("2026-12-18T12:00:00.000Z");

function world(rows: any[] = [], twentyOpts = {}) {
  const emu = createSheetsEmulator();
  for (const [tab, cols] of Object.entries(STATE_TABS)) emu.seed(STATE_ID, tab, [...cols]);
  const tw = createTwentyFake(twentyOpts);
  const og = createOpenGtmFake({ workbooks: { wb: { name: "Approved", rows } } });
  const sheets = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http });
  const deps: ProcessDeps = {
    store: new StateStore(sheets, STATE_ID),
    twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http }),
    twentyPublicUrl: "https://crm.prodtus.test",
    twentyCustomFields: true,
  };
  const client = new OpenGtmClient({ baseUrl: "http://og.test", username: "svc", password: "pw", http: og.http });
  const sync = () => syncOpenGtm(deps, client, [{ workbookId: "wb" }], { now: () => NOW });
  return { emu, tw, og, deps, sync };
}
const row = (row_id: number, data: Record<string, unknown>, enrichments: Record<string, unknown> = {}) => ({ row_id, lead_id: null, data, enrichments });
const act = (deps: ProcessDeps, action: string, entity_ref: string, payload: Record<string, unknown> = {}, request_id = randomUUID()) =>
  workbenchAction(deps, { request_id, actor: "ops@example.com", action, entity_ref, payload }, { now: () => NOW });

describe("prospect states", () => {
  const r = (row: number, key: string, status: string, extra: Record<string, string> = {}) =>
    ({ _row: String(row), idempotency_key: key, status, source_ref: `S#${key}`, source_system: "google_sheets", received_at: `2026-12-18T10:0${row}:00Z`, ...extra }) as any;
  it("derives one state per key and the latest key per source record", () => {
    const list = prospectsFromReceipts(
      [
        r(2, "a", "failed"), r(3, "a", "duplicate"), r(4, "a", "succeeded", { twenty_company_id: "c1", subject: "Acme · acme.com" }),
        r(5, "b", "failed"), r(6, "b", "failed"),
        r(7, "c", "rejected"),
        r(8, "d", "processing", { received_at: "2026-12-18T11:00:00Z" }),
      ],
      "https://crm.test",
      NOW,
    );
    const by = Object.fromEntries(list.map((p) => [p.key, p]));
    expect(by.a).toMatchObject({ state: "succeeded", subject: "Acme · acme.com", companyUrl: "https://crm.test/object/company/c1", failedAttempts: 1 });
    expect(by.b).toMatchObject({ state: "retrying", canRelease: false }); // retried automatically
    expect(by.c).toBeUndefined();
    expect(by.d).toMatchObject({ state: "unknown" }); // processing for an hour = crashed run
  });
});

describe("workbench views", () => {
  it("overview counts live data and labels what is not tracked yet", async () => {
    const w = world([row(1, { company: "Acme", website: "acme.example" }, { industry: "SaaS" }), row(2, { company: "Nameless" })]);
    await w.sync();
    const o: any = await workbenchView(w.deps, { view: "overview" }, { now: NOW, openGtmConfigured: true });
    const kpi = (id: string) => o.kpis.find((k: any) => k.id === id);
    expect(kpi("accounts")).toMatchObject({ value: 1, available: true });
    expect(kpi("synced").value).toBe(1);
    expect(kpi("review").value).toBe(1);
    expect(kpi("icp")).toMatchObject({ value: null, available: false, note: "No account scored yet" });
    expect(o.queues.recent[0].subject).toMatch(/Nameless|Acme/);
    expect(o.chart).toHaveLength(14);
    expect(o.chart.at(-1)).toMatchObject({ succeeded: 1, review: 1 });
  });

  it("overview still answers when Twenty is down, with the tile marked unavailable", async () => {
    const w = world([], { failNext: [{ method: "GET", path: "/rest/companies", status: 503 }, { method: "GET", path: "/rest/companies", status: 503 }, { method: "GET", path: "/rest/companies", status: 503 }, { method: "GET", path: "/rest/companies", status: 503 }] });
    const o: any = await workbenchView(w.deps, { view: "overview" }, { now: NOW });
    expect(o.kpis[0]).toMatchObject({ id: "accounts", value: null, available: false, note: "X3 unreachable" });
  });

  it("prospects filter by state and search, accounts list with last sync, account detail with provenance", async () => {
    const w = world([row(1, { company: "Acme", website: "acme.example", work_email: "ana@acme.example", full_name: "Ana Test" }, { industry: "SaaS" }), row(2, { company: "Nameless" })]);
    await w.sync();
    const p: any = await workbenchView(w.deps, { view: "prospects", params: { state: "needs_review" } }, { now: NOW });
    expect(p.items.map((x: any) => x.subject)).toEqual(["Nameless"]);
    expect(p.review).toHaveLength(1);
    expect(p.counts).toMatchObject({ succeeded: 1, needs_review: 1 });
    const s: any = await workbenchView(w.deps, { view: "prospects", params: { search: "acme" } }, { now: NOW });
    expect(s.items).toHaveLength(1);

    const a: any = await workbenchView(w.deps, { view: "accounts", params: { search: "acme" } }, { now: NOW });
    expect(a.items[0]).toMatchObject({ name: "Acme", domain: "acme.example", industry: "SaaS", lastSyncSource: "opengtm" });
    const d: any = await workbenchView(w.deps, { view: "account", params: { id: a.items[0].id } }, { now: NOW });
    expect(d.found).toBe(true);
    expect(d.people[0]).toMatchObject({ name: "Ana Test", email: "ana@acme.example" });
    expect(d.provenance[0]).toMatchObject({ field: "industry", source: "opengtm" });
    expect(d.sources[0]).toMatchObject({ system: "opengtm", id: "wb:1" });
    expect(d.syncs[0].state).toBe("succeeded");
  });

  it("rejects unknown views and bad ids without touching anything", async () => {
    const w = world();
    expect(await workbenchView(w.deps, { view: "drop_tables" })).toMatchObject({ ok: false, error: "bad_request" });
    expect(await workbenchView(w.deps, { view: "account", params: { id: "../../etc" } })).toMatchObject({ ok: true, found: false });
  });

  it("workflow centre lists the allowlisted catalogue and health", async () => {
    const w = world();
    const v: any = await workbenchView(w.deps, { view: "workflows" }, { now: NOW, openGtmConfigured: false });
    expect(v.catalogue.map((c: any) => c.key)).toEqual(["gsheets_intake_v1", "gsheets_reconcile_v1", "opengtm_prospect_sync_v1", "icp_scoring_v1", "gtm_flow_v1", "gtm_signal_finder_v1", "boomerang_enrichment_v1", "provider_event_ingestion_v1", "global_error_handler_v1"]);
    expect(v.catalogue.find((c: any) => c.key === "opengtm_prospect_sync_v1").runnable).toBe(false);
    expect(v.health.twenty.ok).toBe(true);
  });
});

describe("workbench actions", () => {
  it("resolves a review item once; a repeated click is a duplicate; a second resolution is refused", async () => {
    const w = world([row(1, { company: "Nameless" })]);
    await w.sync();
    const [item] = w.emu.rows(STATE_ID, "review_queue");
    const id = randomUUID();
    const first = await act(w.deps, "review.resolve", item.review_id, { decision: "dismissed" }, id);
    expect(first).toMatchObject({ ok: true, status: "done" });
    expect(w.emu.rows(STATE_ID, "review_queue")[0]).toMatchObject({ status: "dismissed", resolved_by: "ops@example.com" });
    expect(await act(w.deps, "review.resolve", item.review_id, { decision: "dismissed" }, id)).toMatchObject({ status: "duplicate" });
    expect(await act(w.deps, "review.resolve", item.review_id, { decision: "resolved" })).toMatchObject({ ok: false, status: "rejected" });
    expect(w.emu.rows(STATE_ID, "audit_log").filter((r: any) => r.action === "workbench.review.resolve")).toHaveLength(1);
  });

  it("applies a proposed value only when the CRM value is unchanged, and records provenance", async () => {
    const rows = [row(1, { company: "Acme", website: "acme.example" }, { industry: "Software" })];
    const w = world(rows);
    const id = "c-1";
    w.tw.companies.set(id, { id, name: "Acme", domainName: { primaryLinkUrl: "https://acme.example" }, industry: "Logistics", deletedAt: null });
    await w.sync();
    const [conflict] = w.emu.rows(STATE_ID, "conflicts");
    expect(conflict).toMatchObject({ field: "industry", current_value: "Logistics", proposed_value: "Software" });

    // Someone edits Twenty in the meantime: applying would clobber their edit, so it is refused.
    w.tw.companies.get(id).industry = "Freight tech";
    expect(await act(w.deps, "conflict.resolve", conflict.conflict_id, { decision: "apply_proposed" })).toMatchObject({ status: "rejected" });
    expect(w.tw.companies.get(id).industry).toBe("Freight tech");

    w.tw.companies.get(id).industry = "Logistics";
    expect(await act(w.deps, "conflict.resolve", conflict.conflict_id, { decision: "apply_proposed" })).toMatchObject({ ok: true, status: "done" });
    expect(w.tw.companies.get(id).industry).toBe("Software");
    expect(w.emu.rows(STATE_ID, "conflicts")[0].status).toBe("applied");
    expect(w.emu.rows(STATE_ID, "field_provenance").some((r: any) => r.source_ref.includes("approved by ops@example.com"))).toBe(true);
  });

  it("keep_current closes the conflict without writing to Twenty", async () => {
    const w = world([row(1, { company: "Acme", website: "acme.example" }, { industry: "Software" })]);
    w.tw.companies.set("c-1", { id: "c-1", name: "Acme", domainName: { primaryLinkUrl: "https://acme.example" }, industry: "Logistics", deletedAt: null });
    await w.sync();
    const writes = w.tw.calls.filter((c: any) => c.method === "PATCH").length;
    const [conflict] = w.emu.rows(STATE_ID, "conflicts");
    expect(await act(w.deps, "conflict.resolve", conflict.conflict_id, { decision: "keep_current" })).toMatchObject({ ok: true });
    expect(w.tw.calls.filter((c: any) => c.method === "PATCH").length).toBe(writes);
  });

  it("releasing a dead-lettered record lets the next sync retry it, exactly once", async () => {
    const failNext = Array.from({ length: 20 }, () => ({ method: "GET", path: "/rest/companies", status: 400 }));
    const w = world([row(1, { company: "Acme", website: "acme.example" })], { failNext });
    for (let i = 0; i < 6; i++) await w.sync().catch(() => undefined);
    let p = prospectsFromReceipts(w.emu.rows(STATE_ID, "event_receipts"), "x", NOW)[0]!;
    expect(p.state).toBe("dead_letter");
    expect((await w.sync())[0]).toMatchObject({ action: "already_synced", status: "dead_letter" }); // stopped, not retried

    w.tw.failures.length = 0; // Twenty is back.
    expect(await act(w.deps, "event.release", p.key)).toMatchObject({ ok: true, status: "done" });
    expect((await w.sync())[0]).toMatchObject({ action: "processed", status: "succeeded" });
    p = prospectsFromReceipts(w.emu.rows(STATE_ID, "event_receipts"), "x", NOW)[0]!;
    expect(p.state).toBe("succeeded");
    expect(w.tw.companies.size).toBe(1);
    expect(await act(w.deps, "event.release", p.key)).toMatchObject({ status: "rejected" });
  }, 20000);

  it("runs only allowlisted, configured workflows", async () => {
    const w = world();
    let calls = 0;
    const runners = { gsheets_reconcile_v1: async () => { calls++; return { processed: 2, failed: 0 }; } };
    const run = (key: string) => workbenchAction(w.deps, { request_id: randomUUID(), actor: "ops@example.com", action: "workflow.run", entity_ref: key, payload: {} }, { runners });
    expect(await run("gsheets_reconcile_v1")).toMatchObject({ ok: true, status: "done", result: { processed: 2 } });
    expect(await run("global_error_handler_v1")).toMatchObject({ status: "rejected" });
    expect(await run("opengtm_prospect_sync_v1")).toMatchObject({ status: "rejected" });
    expect(await run("../../n8n/admin")).toMatchObject({ status: "rejected" });
    expect(calls).toBe(1);
  });

  it("rejects malformed requests and unknown actions", async () => {
    const w = world();
    expect(await workbenchAction(w.deps, { request_id: "not-a-uuid", actor: "x@y.z", action: "review.resolve", entity_ref: "r", payload: {} })).toMatchObject({ status: "rejected" });
    expect(await workbenchAction(w.deps, { request_id: randomUUID(), actor: "x@y.z", action: "company.delete", entity_ref: "r" })).toMatchObject({ status: "rejected" });
    expect(await workbenchAction(w.deps, { request_id: randomUUID(), actor: "x@y.z", action: "review.resolve", entity_ref: "r", payload: {}, extra: 1 })).toMatchObject({ status: "rejected" });
    expect(w.emu.rows(STATE_ID, "audit_log")).toHaveLength(0);
  });
});
