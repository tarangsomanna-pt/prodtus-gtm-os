import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ICP_RULES_V1, STATE_TABS, SheetsClient, StateStore, TwentyClient, backupState, restoreState, scoreCompanies, type ProcessDeps } from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";

const seed = (emu: any, id: string) => { for (const [tab, cols] of Object.entries(STATE_TABS)) emu.seed(id, tab, [...cols]); };

describe("State backup and restore", () => {
  it("round-trips every tab into a fresh spreadsheet and verifies counts", async () => {
    const emu = createSheetsEmulator();
    seed(emu, "A");
    seed(emu, "B");
    const sheets = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http });
    const a = new StateStore(sheets, "A");
    await a.append("config", { key: "schema_version", value: "5" });
    for (let i = 0; i < 7; i++) await a.append("event_receipts", { event_id: `e${i}`, idempotency_key: `k${i}`, status: "succeeded", subject: `Co ${i} · co${i}.example` });
    await a.append("suppression", { suppression_id: "s1", kind: "email", value: "x@y.example", reason: "Unsubscribed", status: "active" });
    const b = await backupState(sheets, "A", new Date("2026-12-18T00:00:00Z"));
    expect(b.tabs.event_receipts).toHaveLength(7);
    expect(b.schemaVersion).toBe("5");
    const r = await restoreState(sheets, "B", JSON.parse(JSON.stringify(b)));
    expect(r.restored).toMatchObject({ event_receipts: 7, suppression: 1, config: 1 });
    const again = await backupState(sheets, "B");
    expect(again.checksums.event_receipts).toBe(b.checksums.event_receipts);
    expect(again.checksums.suppression).toBe(b.checksums.suppression);
  });

  it("refuses a corrupt backup, a non-empty target and a newer schema", async () => {
    const emu = createSheetsEmulator();
    seed(emu, "A");
    const sheets = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http });
    await new StateStore(sheets, "A").append("audit_log", { ts: "now", actor: "x", action: "y" });
    const b = await backupState(sheets, "A");
    await expect(restoreState(sheets, "A", b)).rejects.toThrow(/Target is not empty: audit_log/);
    const bad = JSON.parse(JSON.stringify(b));
    bad.tabs.audit_log[0].actor = "tampered";
    await expect(restoreState(sheets, "A", bad, { allowNonEmpty: true })).rejects.toThrow(/corrupt/);
    await expect(restoreState(sheets, "A", { ...b, schemaVersion: "99" })).rejects.toThrow(/newer than this code/);
  });
});

describe("pagination and rate limits", () => {
  function deps(tw: any): ProcessDeps {
    const emu = createSheetsEmulator();
    seed(emu, "S");
    return {
      store: new StateStore(new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http }), "S"),
      twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http }),
      twentyPublicUrl: "https://crm.test",
      twentyCustomFields: true,
    };
  }

  it("reads every company and person across pages (Twenty returns at most 60 per call)", async () => {
    const tw = createTwentyFake();
    for (let i = 0; i < 130; i++) {
      const id = randomUUID();
      tw.companies.set(id, { id, name: `Co ${i}`, domainName: { primaryLinkUrl: `https://co${i}.example` }, deletedAt: null });
      const pid = randomUUID();
      tw.people.set(pid, { id: pid, companyId: id, emails: { primaryEmail: `a@co${i}.example` }, deletedAt: null });
    }
    const t = new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http });
    expect(await t.listAllCompanies()).toHaveLength(130);
    expect(await t.listAllPeople()).toHaveLength(130);
    expect(tw.calls.filter((c: any) => c.path === "/rest/companies").length).toBe(3);
    const res = await scoreCompanies(deps(tw), ICP_RULES_V1, { now: new Date("2026-12-18T00:00:00Z") });
    expect(res).toHaveLength(130);
    expect(res.every((r) => r.action === "scored")).toBe(true);
  });

  it("rides out Twenty 429s with bounded retries, and fails visibly when they persist", async () => {
    const ok = createTwentyFake({ failNext: [{ method: "GET", path: "/rest/companies", status: 429 }, { method: "GET", path: "/rest/companies", status: 429 }] });
    const id = randomUUID();
    ok.companies.set(id, { id, name: "Co", domainName: { primaryLinkUrl: "https://co.example" }, deletedAt: null });
    expect(await scoreCompanies(deps(ok), ICP_RULES_V1, {})).toHaveLength(1);
    const down = createTwentyFake({ failNext: Array.from({ length: 10 }, () => ({ method: "GET", path: "/rest/companies", status: 429 })) });
    await expect(scoreCompanies(deps(down), ICP_RULES_V1, {})).rejects.toThrow(/429/);
  }, 20000);
});

describe("Sheets auth from the VM's service account (GOOGLE_AUTH=gce)", () => {
  it("uses the metadata server token, caches it, and never needs a key file", async () => {
    const calls: string[] = [];
    let now = 1_000_000;
    const http = async (req: any) => {
      calls.push(`${req.method} ${req.url} ${req.headers?.["metadata-flavor"] ?? ""} ${req.headers?.authorization ?? ""}`);
      if (req.url.includes("/computeMetadata/")) return { status: 200, text: JSON.stringify({ access_token: "vm-token", expires_in: 300 }), headers: {} };
      return { status: 200, text: JSON.stringify({ sheets: [{ properties: { title: "audit_log", sheetId: 1 } }] }), headers: {} };
    };
    const s = new SheetsClient({ gceMetadata: true, metadataUrl: "http://md.test", baseUrl: "http://sheets.test", http, now: () => now });
    await s.getSheets("sheet1");
    await s.getSheets("sheet1");
    expect(calls.filter((c) => c.includes("/computeMetadata/"))).toEqual(["GET http://md.test/computeMetadata/v1/instance/service-accounts/default/token Google "]);
    expect(calls.filter((c) => c.includes("sheets.test")).every((c) => c.endsWith("Bearer vm-token"))).toBe(true);
    now += 400_000; // past expiry: fetch a new token
    await s.getSheets("sheet1");
    expect(calls.filter((c) => c.includes("/computeMetadata/"))).toHaveLength(2);
  });

  it("is chosen by GOOGLE_AUTH=gce", async () => {
    const { sheetsFrom } = await import("../src/runtime");
    expect((sheetsFrom({ GOOGLE_AUTH: "gce" }) as any).cfg.gceMetadata).toBe(true);
    expect((sheetsFrom({}) as any).cfg.gceMetadata).toBe(false);
  });
});
