import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { STATE_TABS, SheetsClient, StateStore, TwentyClient, workbenchAction, workbenchView, type ProcessDeps } from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";

// Synthetic data only.
const STATE_ID = "state-1";
const NOW = new Date("2026-12-19T09:00:00.000Z");

function world(custom = true) {
  const emu = createSheetsEmulator();
  for (const [tab, cols] of Object.entries(STATE_TABS)) emu.seed(STATE_ID, tab, [...cols]);
  const tw = createTwentyFake();
  const deps: ProcessDeps = {
    store: new StateStore(new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http }), STATE_ID),
    twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http }),
    twentyPublicUrl: "https://x3.example.test",
    twentyCustomFields: custom,
  };
  const act = (action: string, entity_ref: string, payload: Record<string, unknown> = {}, request_id = randomUUID()) =>
    workbenchAction(deps, { request_id, actor: "ops@example.com", action, entity_ref, payload }, { now: () => NOW });
  const view = (v: string, params: Record<string, unknown> = {}) => workbenchView(deps, { view: v, params }, { now: NOW }) as Promise<any>;
  return { emu, tw, deps, act, view };
}

async function seeded() {
  const w = world();
  const c = await w.act("company.create", "new", { form: { name: "Northwind Labs", website: "www.northwind.example/about", employees: "18", prodtusHqCountry: "AE" } });
  expect(c).toMatchObject({ ok: true, status: "done" });
  const companyId = (c.result as any).id as string;
  const p = await w.act("contact.create", "new", { form: { firstName: "Asha", lastName: "Rao", email: "Asha.Rao@Northwind.example", jobTitle: "CEO", companyId } });
  expect(p).toMatchObject({ ok: true, status: "done" });
  return { ...w, companyId, personId: (p.result as any).id as string };
}

describe("CRM creates", () => {
  it("creates a company keyed by its domain and refuses a second one with the same domain", async () => {
    const w = await seeded();
    const company = w.tw.companies.get(w.companyId);
    expect(company).toMatchObject({ name: "Northwind Labs", domainName: { primaryLinkUrl: "https://northwind.example" }, employees: 18, prodtusHqCountry: "AE", prodtusSource: "prodtus_one" });
    const again = await w.act("company.create", "new", { form: { name: "Totally Different Name", website: "https://northwind.example" } });
    expect(again).toMatchObject({ status: "rejected", result: { existingId: w.companyId } });
    expect(w.tw.companies.size).toBe(1);
  });

  it("never matches on name: same name, different domain is a new company", async () => {
    const w = await seeded();
    expect(await w.act("company.create", "new", { form: { name: "Northwind Labs", website: "northwind-labs.example" } })).toMatchObject({ status: "done" });
    expect(w.tw.companies.size).toBe(2);
  });

  it("requires a website and refuses unknown fields", async () => {
    const w = world();
    expect(await w.act("company.create", "new", { form: { name: "No Site" } })).toMatchObject({ status: "rejected", message: expect.stringContaining("Website") });
    expect(await w.act("company.create", "new", { form: { name: "X", website: "x.example", prodtusIcpScore: 99 } })).toMatchObject({ status: "rejected" });
    expect(w.tw.companies.size).toBe(0);
  });

  it("leaves out custom fields when X3 has none", async () => {
    const w = world(false);
    expect(await w.act("company.create", "new", { form: { name: "A", website: "a.example", industry: "SaaS" } })).toMatchObject({ status: "rejected" });
    expect(await w.act("company.create", "new", { form: { name: "A", website: "a.example" } })).toMatchObject({ status: "done" });
    expect([...w.tw.companies.values()][0]).not.toHaveProperty("prodtusSource");
  });

  it("creates a contact keyed by email and refuses a duplicate email in any case", async () => {
    const w = await seeded();
    expect(w.tw.people.get(w.personId)).toMatchObject({ name: { firstName: "Asha", lastName: "Rao" }, emails: { primaryEmail: "asha.rao@northwind.example" }, companyId: w.companyId });
    expect(await w.act("contact.create", "new", { form: { firstName: "Someone", email: "ASHA.RAO@northwind.example" } })).toMatchObject({ status: "rejected", result: { existingId: w.personId } });
    expect(await w.act("contact.create", "new", { form: { firstName: "Bad", email: "not-an-email" } })).toMatchObject({ status: "rejected" });
    expect(await w.act("contact.create", "new", { form: { firstName: "Orphan", email: "o@example.test", companyId: randomUUID() } })).toMatchObject({ status: "rejected", message: "That company is not in X3." });
    expect(w.tw.people.size).toBe(1);
  });

  it("records provenance and an audit row for each create, and a retried click changes nothing", async () => {
    const w = world();
    const id = randomUUID();
    const form = { name: "Retry Co", website: "retry.example" };
    expect(await w.act("company.create", "new", { form }, id)).toMatchObject({ status: "done" });
    expect(await w.act("company.create", "new", { form }, id)).toMatchObject({ status: "duplicate" });
    expect(w.tw.companies.size).toBe(1);
    expect(w.emu.rows(STATE_ID, "field_provenance").map((r: any) => r.field).sort()).toEqual(["name", "website"]);
    expect(w.emu.rows(STATE_ID, "audit_log")).toHaveLength(1);
  });
});

describe("CRM edits (compare-and-set)", () => {
  it("saves a change when X3 still holds the value the form showed, merging composite fields", async () => {
    const w = await seeded();
    w.tw.people.get(w.personId).emails.additionalEmails = ["a.rao@other.example"];
    const r = await w.act("contact.update", w.personId, { changes: { jobTitle: { from: "CEO", to: "Founder & CEO" }, email: { from: "asha.rao@northwind.example", to: "asha@northwind.example" } } });
    expect(r).toMatchObject({ ok: true, status: "done" });
    expect(w.tw.people.get(w.personId)).toMatchObject({ jobTitle: "Founder & CEO", emails: { primaryEmail: "asha@northwind.example", additionalEmails: ["a.rao@other.example"] } });
    const prov = w.emu.rows(STATE_ID, "field_provenance").filter((x: any) => x.canonical_record_id === w.personId && x.source_ref.startsWith("edit"));
    expect(prov.map((x: any) => x.field).sort()).toEqual(["email", "jobTitle"]);
  });

  it("refuses the whole edit when someone changed a field since the form loaded", async () => {
    const w = await seeded();
    w.tw.companies.get(w.companyId).employees = 25; // changed in X3 meanwhile
    const r = await w.act("company.update", w.companyId, { changes: { employees: { from: "18", to: "20" }, name: { from: "Northwind Labs", to: "Northwind" } } });
    expect(r).toMatchObject({ status: "rejected", result: { stale: { employees: "25" } } });
    expect(w.tw.companies.get(w.companyId)).toMatchObject({ employees: 25, name: "Northwind Labs" });
  });

  it("treats equivalent websites as the same and refuses a website owned by another company", async () => {
    const w = await seeded();
    expect(await w.act("company.update", w.companyId, { changes: { website: { from: "northwind.example", to: "https://www.northwind.example/" } } })).toMatchObject({ status: "rejected", message: "Nothing changed." });
    await w.act("company.create", "new", { form: { name: "Other", website: "other.example" } });
    expect(await w.act("company.update", w.companyId, { changes: { website: { from: "https://northwind.example", to: "other.example" } } })).toMatchObject({ status: "rejected", message: expect.stringContaining("already belongs") });
  });

  it("validates values and refuses fields that are not editable", async () => {
    const w = await seeded();
    expect(await w.act("company.update", w.companyId, { changes: { employees: { from: "18", to: "lots" } } })).toMatchObject({ status: "rejected" });
    expect(await w.act("company.update", w.companyId, { changes: { name: { from: "Northwind Labs", to: "" } } })).toMatchObject({ status: "rejected" });
    expect(await w.act("company.update", w.companyId, { changes: { prodtusIcpScore: { from: "", to: "100" } } })).toMatchObject({ status: "rejected" });
    expect(await w.act("company.update", w.companyId, { changes: { name: "no from" } })).toMatchObject({ status: "rejected" });
    expect(w.tw.companies.get(w.companyId).name).toBe("Northwind Labs");
  });

  it("reports failure, not success, when X3 does not keep the change", async () => {
    const w = await seeded();
    w.tw.failures.push({ method: "PATCH", path: "/rest/companies", status: 400 });
    const r = await w.act("company.update", w.companyId, { changes: { name: { from: "Northwind Labs", to: "Northwind" } } });
    expect(r.ok).toBe(false);
    expect(w.tw.companies.get(w.companyId).name).toBe("Northwind Labs");
  });
});

describe("notes", () => {
  it("adds a note to a company and shows it on the company page", async () => {
    const w = await seeded();
    const r = await w.act("note.create", `company:${w.companyId}`, { body: "Intro call booked\nThey use spreadsheets today." });
    expect(r).toMatchObject({ ok: true, status: "done", result: { title: "Intro call booked" } });
    const v = await w.view("account", { id: w.companyId });
    expect(v.notes).toHaveLength(1);
    expect(v.notes[0].body).toContain("They use spreadsheets today.");
    expect(v.fields.find((f: any) => f.key === "website").value).toBe("https://northwind.example");
  });

  it("removes the note again when it cannot be attached", async () => {
    const w = await seeded();
    w.tw.failures.push({ method: "POST", path: "/rest/noteTargets", status: 400 });
    expect(await w.act("note.create", `person:${w.personId}`, { body: "hello" })).toMatchObject({ status: "failed" });
    expect([...w.tw.notes.values()].every((n: any) => n.deletedAt)).toBe(true);
    expect((await w.view("contact", { id: w.personId })).notes).toHaveLength(0);
  });

  it("refuses empty notes and unknown targets", async () => {
    const w = await seeded();
    expect(await w.act("note.create", `company:${w.companyId}`, { body: "  " })).toMatchObject({ status: "rejected" });
    expect(await w.act("note.create", `company:${randomUUID()}`, { body: "x" })).toMatchObject({ status: "rejected" });
    expect(await w.act("note.create", "deal:1", { body: "x" })).toMatchObject({ status: "rejected" });
    expect(w.tw.notes.size).toBe(0);
  });
});

describe("contacts and search views", () => {
  it("lists contacts with their company and opens one", async () => {
    const w = await seeded();
    const list = await w.view("contacts", { search: "asha" });
    expect(list).toMatchObject({ ok: true, total: 1, items: [{ id: w.personId, name: "Asha Rao", company: "Northwind Labs", title: "CEO" }] });
    expect((await w.view("contacts", { search: "nobody" })).items).toHaveLength(0);
    const one = await w.view("contact", { id: w.personId });
    expect(one).toMatchObject({ found: true, contact: { email: "asha.rao@northwind.example" }, company: { name: "Northwind Labs" } });
    expect(one.fields.map((f: any) => f.key)).toContain("companyId");
    expect((await w.view("contact", { id: "nope" })).found).toBe(false);
  });

  it("finds companies and contacts in one search", async () => {
    const w = await seeded();
    const r = await w.view("search", { q: "north" });
    expect(r.results.map((x: any) => x.type).sort()).toEqual(["company", "contact"]);
    expect((await w.view("search", { q: "n" })).results).toHaveLength(0);
  });
});
