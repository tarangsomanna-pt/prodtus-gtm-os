import { describe, expect, it } from "vitest";
import { OpenGtmClient, STATE_TABS, SheetsClient, StateStore, TwentyClient, mapOpenGtmRow, parseSyncWorkbooks, syncOpenGtm, type ProcessDeps } from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";
// @ts-expect-error plain JS test support
import { createOpenGtmFake } from "./support/opengtm-fake.mjs";

const STATE_ID = "state-1";
const WB = "wb-approved";

function world(rows: any[], opts: { customFields?: boolean; pageSize?: number } = {}) {
  const emu = createSheetsEmulator();
  for (const [tab, cols] of Object.entries(STATE_TABS)) emu.seed(STATE_ID, tab, [...cols]);
  const tw = createTwentyFake();
  const og = createOpenGtmFake({ workbooks: { [WB]: { name: "Approved for CRM", rows } }, pageSize: opts.pageSize });
  const sheets = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http });
  const deps: ProcessDeps = {
    store: new StateStore(sheets, STATE_ID),
    twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http }),
    twentyPublicUrl: "https://crm.prodtus.test",
    twentyCustomFields: opts.customFields ?? true,
  };
  const client = new OpenGtmClient({ baseUrl: "http://opengtm.test", username: "svc", password: "pw", http: og.http });
  return { emu, tw, og, deps, client };
}

const row = (row_id: number, data: Record<string, unknown>, enrichments: Record<string, unknown> = {}) => ({ row_id, lead_id: null, data, enrichments });

describe("OpenGTM row mapping", () => {
  it("maps column aliases case-insensitively, including enrichment cells", () => {
    const m = mapOpenGtmRow(
      row(1, { company: "Orbit Labs", Website: "orbitlabs.example", "Work Email": "maya@orbitlabs.example", "First Name": "Maya", "Last Name": "Iyer", "Job Title": "VP Sales" }, { Industry: { value: "SaaS", confidence: 0.9 }, "Employee Count": "1,200", company_linkedin: "https://linkedin.com/company/orbit" }),
    );
    expect(m.data).toMatchObject({ company_name: "Orbit Labs", website: "orbitlabs.example", contact_email: "maya@orbitlabs.example", contact_name: "Maya Iyer", contact_title: "VP Sales" });
    expect(m.enrichment).toMatchObject({ industry: "SaaS", employees: 1200, linkedinUrl: "https://linkedin.com/company/orbit" });
    expect(m.approved).toBe(true);
  });
  it("requires a truthy approval column when one is configured", () => {
    expect(mapOpenGtmRow(row(1, { company: "A", approved: "yes" }), "approved").approved).toBe(true);
    expect(mapOpenGtmRow(row(1, { company: "A", Approved: "TRUE" }), "Approved").approved).toBe(true);
    expect(mapOpenGtmRow(row(1, { company: "A", approved: "" }), "approved").approved).toBe(false);
    expect(mapOpenGtmRow(row(1, { company: "A", approved: "no" }), "approved").approved).toBe(false);
    expect(mapOpenGtmRow(row(1, { company: "A" }), "approved").approved).toBe(false);
  });
  it("parses the workbook list", () => {
    expect(parseSyncWorkbooks("a, b:Approved ,c:")).toEqual([{ workbookId: "a" }, { workbookId: "b", approvalColumn: "Approved" }, { workbookId: "c" }]);
  });
});

describe("OpenGTM → Twenty sync", () => {
  it("syncs approved rows with enrichment and provenance, skips unapproved ones, logs in once, follows pages", async () => {
    const w = world(
      [
        row(1, { company: "Orbit Labs", website: "https://orbitlabs.example", work_email: "maya@orbitlabs.example", full_name: "Maya Iyer", approved: "yes" }, { industry: "SaaS", employees: "120" }),
        row(2, { company: "Draft Co", website: "draft.example", approved: "" }),
        row(3, { company: "Nimbus Freight", website: "nimbusfreight.example", approved: "approved" }),
      ],
      { pageSize: 2 },
    );
    const res = await syncOpenGtm(w.deps, w.client, [{ workbookId: WB, approvalColumn: "approved" }], {});
    expect(res.map((r) => [r.rowId, r.action, r.status ?? null])).toEqual([
      [1, "processed", "succeeded"],
      [2, "skipped_not_approved", null],
      [3, "processed", "succeeded"],
    ]);
    expect(w.og.logins).toBe(1);
    const orbit = [...w.tw.companies.values()].find((c: any) => c.name === "Orbit Labs");
    expect(orbit).toMatchObject({ employees: 120, industry: "SaaS", prodtusSource: "opengtm", prodtusSourceRef: "Approved for CRM#1" });
    expect(w.tw.people.size).toBe(1);
    const idm = w.emu.rows(STATE_ID, "identity_map");
    expect(idm.find((r: any) => r.source_record_id === `${WB}:1`)).toMatchObject({ source_system: "opengtm", source_object_type: "workbook_row" });
    expect(w.emu.rows(STATE_ID, "field_provenance").map((r: any) => r.field).sort()).toEqual(["employees", "industry"]);
    expect(w.emu.rows(STATE_ID, "workflow_runs").every((r: any) => r.workflow_key === "opengtm_prospect_sync_v1")).toBe(true);
  });

  it("a second run is a no-op, and changed enrichment fills only empty fields", async () => {
    const rows = [row(1, { company: "Orbit Labs", website: "orbitlabs.example" }, { industry: "SaaS" })];
    const w = world(rows);
    await syncOpenGtm(w.deps, w.client, [{ workbookId: WB }], {});
    const writes = () => w.tw.calls.filter((c: any) => c.method !== "GET").length;
    const before = writes();
    const again = await syncOpenGtm(w.deps, w.client, [{ workbookId: WB }], {});
    expect(again[0]).toMatchObject({ action: "already_synced", status: "succeeded" });
    expect(writes()).toBe(before);

    // Someone fixes the industry by hand in Twenty; enrichment later adds headcount and a different industry.
    const company: any = [...w.tw.companies.values()][0];
    company.industry = "Logistics software";
    rows[0] = row(1, { company: "Orbit Labs", website: "orbitlabs.example" }, { industry: "Software", employees: "300" });
    const third = await syncOpenGtm(w.deps, w.client, [{ workbookId: WB }], {});
    expect(third[0]).toMatchObject({ action: "processed", status: "succeeded" });
    expect(company.employees).toBe(300);
    expect(company.industry).toBe("Logistics software");
    expect(w.emu.rows(STATE_ID, "conflicts")[0]).toMatchObject({ field: "industry", current_value: "Logistics software", proposed_value: "Software", proposed_source: "opengtm" });
    expect(w.tw.companies.size).toBe(1);
  });

  it("matches a company that came in through Sheets intake by domain instead of duplicating it", async () => {
    const w = world([row(7, { company: "Acme", website: "www.acme.com" })]);
    w.tw.companies.set("c-1", { id: "c-1", name: "Acme Inc", domainName: { primaryLinkUrl: "https://acme.com" }, deletedAt: null });
    const res = await syncOpenGtm(w.deps, w.client, [{ workbookId: WB }], {});
    expect(res[0]).toMatchObject({ status: "succeeded", companyId: "c-1" });
    expect(w.tw.companies.size).toBe(1);
  });

  it("without the custom fields, writes only standard Twenty fields", async () => {
    const w = world([row(1, { company: "Plain", website: "plain.example", employees: "50", industry: "Retail" })], { customFields: false });
    await syncOpenGtm(w.deps, w.client, [{ workbookId: WB }], {});
    const c: any = [...w.tw.companies.values()][0];
    expect(c.employees).toBe(50);
    expect(c.industry).toBeUndefined();
    expect(c.prodtusSource).toBeUndefined();
  });

  it("rows without a usable domain go to review", async () => {
    const w = world([row(1, { company: "Nameless", email: "x@gmail.com" })]);
    const res = await syncOpenGtm(w.deps, w.client, [{ workbookId: WB }], {});
    expect(res[0]).toMatchObject({ status: "needs_manual_review" });
    expect(w.emu.rows(STATE_ID, "review_queue")[0]).toMatchObject({ entity_type: "workbook_row", source_ref: "Approved for CRM#1" });
  });

  it("surfaces a bad OpenGTM login as an error, not an empty sync", async () => {
    const w = world([row(1, { company: "A", website: "a.example" })]);
    const bad = new OpenGtmClient({ baseUrl: "http://opengtm.test", username: "svc", password: "wrong", http: w.og.http });
    await expect(syncOpenGtm(w.deps, bad, [{ workbookId: WB }], {})).rejects.toThrow(/login failed with 401/);
  });
});
