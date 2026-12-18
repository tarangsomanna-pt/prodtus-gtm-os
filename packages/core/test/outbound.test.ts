import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BrevoProvider,
  DEFAULT_FOOTER,
  STATE_TABS,
  SheetsClient,
  StateStore,
  TwentyClient,
  runProviderEvents,
  workbenchAction,
  workbenchView,
  type OutboundConfig,
  type ProcessDeps,
} from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";
// @ts-expect-error plain JS test support
import { createBrevoFake } from "./support/brevo-fake.mjs";

const NOW = new Date("2026-12-18T12:00:00.000Z");

function world(cfg: Partial<OutboundConfig> = {}) {
  const emu = createSheetsEmulator();
  for (const [tab, cols] of Object.entries(STATE_TABS)) emu.seed("S", tab, [...cols]);
  const tw = createTwentyFake();
  const brevo = createBrevoFake();
  const sheets = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http });
  const deps: ProcessDeps = {
    store: new StateStore(sheets, "S"),
    twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http }),
    twentyPublicUrl: "https://crm.prodtus.test",
    twentyCustomFields: true,
  };
  const provider = new BrevoProvider({ apiKey: "test-key", baseUrl: "http://brevo.test/v3", http: brevo.http });
  const outbound: OutboundConfig = { provider, sendingEnabled: true, requireSecondApprover: false, fromEmail: "team@prodtus.example", fromName: "Prodtus", footer: DEFAULT_FOOTER, ...cfg };
  const company = { id: randomUUID(), name: "Heliogrid", domainName: { primaryLinkUrl: "https://heliogrid.example" }, employees: 120, industry: "Software", deletedAt: null };
  tw.companies.set(company.id, company);
  const person: Record<string, any> = { id: randomUUID(), name: { firstName: "Ana", lastName: "Test" }, emails: { primaryEmail: "ana@heliogrid.example" }, jobTitle: "VP Sales", companyId: company.id, deletedAt: null };
  tw.people.set(person.id, person);
  const act = (action: string, entity_ref: string, payload: Record<string, unknown> = {}, actor = "maya@prodtus.example", request_id = randomUUID()) =>
    workbenchAction(deps, { request_id, actor, action, entity_ref, payload }, { now: () => NOW, outbound });
  const row = (id: string) => emu.rows("S", "outreach").find((r: any) => r.outreach_id === id);
  return { emu, tw, brevo, deps, outbound, company, person, act, row };
}

/** Draft → fix placeholders → submit → approve, returning the outreach id. */
async function approved(w: ReturnType<typeof world>, approver = "lee@prodtus.example") {
  const d = await w.act("outreach.draft", w.company.id, { person_id: w.person.id });
  expect(d).toMatchObject({ ok: true, status: "done" });
  const id = (d.result as any).outreach_id;
  expect((await w.act("outreach.update", id, { subject: "Heliogrid and your go-to-market", body: "Hi Ana,\n\nShort note.\n\nMaya" })).ok).toBe(true);
  expect((await w.act("outreach.submit", id)).ok).toBe(true);
  expect(await w.act("outreach.approve", id, {}, approver)).toMatchObject({ ok: true });
  return id;
}

describe("brief and draft", () => {
  it("builds a grounded brief with sources and warnings, and a draft whose placeholders block submission", async () => {
    const w = world();
    await w.deps.store.append("field_provenance", { entity_type: "company", canonical_record_id: w.company.id, field: "industry", source_system: "opengtm", source_ref: "Prospects#3" });
    await w.deps.store.append("signals", { signal_id: "s1", company_id: w.company.id, domain: "heliogrid.example", category: "funding", title: "Heliogrid raises $20M Series B", source_url: "https://news.example/b", observed_at: "2026-12-10T00:00:00.000Z", confidence: "0.90", status: "new" });
    const d = await w.act("outreach.draft", w.company.id, { person_id: w.person.id });
    const id = (d.result as any).outreach_id;
    const v: any = await workbenchView(w.deps, { view: "outbound", params: { status: "drafts" } }, { now: NOW, outbound: w.outbound });
    const item = v.items[0];
    expect(item).toMatchObject({ id, status: "draft", email: "ana@heliogrid.example", contact: "Ana Test", origin: "template" });
    expect(item.body).toMatch(/I saw Heliogrid raises \$20M Series B - congratulations\./);
    expect(item.brief.facts).toContainEqual({ label: "Industry", value: "Software", source: "opengtm · Prospects#3", verified: false });
    expect(item.brief.facts).toContainEqual({ label: "Employees", value: "120", source: "Twenty (entered by a person)", verified: true });
    expect(item.brief.signals[0]).toMatchObject({ url: "https://news.example/b" });
    expect(item.brief.warnings).toContain("Not scored yet: run ICP scoring first.");
    expect(await w.act("outreach.submit", id)).toMatchObject({ status: "rejected", message: "Replace the [bracketed] placeholders first." });
  });

  it("refuses contacts from another company and people without email", async () => {
    const w = world();
    expect((await w.act("outreach.draft", w.company.id, { person_id: randomUUID() })).message).toMatch(/not linked/);
    expect((await w.act("outreach.draft", "nope")).status).toBe("rejected");
  });
});

describe("approval state machine", () => {
  it("a draft cannot be sent without explicit approval, and any edit voids the approval", async () => {
    const w = world();
    const d = await w.act("outreach.draft", w.company.id, { person_id: w.person.id });
    const id = (d.result as any).outreach_id;
    expect((await w.act("outreach.send", id)).status).toBe("rejected");
    await w.act("outreach.update", id, { subject: "S", body: "B" });
    expect((await w.act("outreach.send", id)).status).toBe("rejected");
    await w.act("outreach.submit", id);
    expect((await w.act("outreach.send", id)).message).toBe("Not approved yet.");
    expect((await w.act("outreach.reject", id, {})).message).toMatch(/Say why/);
    await w.act("outreach.approve", id);
    const edit = await w.act("outreach.update", id, { subject: "S", body: "B, changed" });
    expect(edit.message).toMatch(/went back to draft/);
    expect(w.row(id)).toMatchObject({ status: "draft" });
    expect((await w.act("outreach.send", id)).status).toBe("rejected");
    expect(w.brevo.sent).toHaveLength(0);
  });

  it("tampering with the stored text after approval is caught at send time", async () => {
    const w = world();
    const id = await approved(w);
    const r = w.row(id);
    await w.deps.store.update("outreach", Number(r._row), { body: "Something else entirely" });
    expect((await w.act("outreach.send", id)).message).toMatch(/changed after approval/);
    expect(w.brevo.sent).toHaveLength(0);
  });

  it("with a second approver required, the author cannot approve", async () => {
    const w = world({ requireSecondApprover: true });
    const d = await w.act("outreach.draft", w.company.id, { person_id: w.person.id });
    const id = (d.result as any).outreach_id;
    await w.act("outreach.update", id, { subject: "S", body: "B" });
    await w.act("outreach.submit", id);
    expect((await w.act("outreach.approve", id)).message).toMatch(/Someone other than the author/);
    expect((await w.act("outreach.approve", id, {}, "lee@prodtus.example")).ok).toBe(true);
  });
});

describe("sending", () => {
  it("sends once through the provider with the footer and reference; repeats are refused", async () => {
    const w = world();
    const id = await approved(w);
    const rid = randomUUID();
    const r = await w.act("outreach.send", id, {}, "maya@prodtus.example", rid);
    expect(r).toMatchObject({ ok: true, status: "done" });
    expect(r.message).toMatch(/Delivery is confirmed when the provider reports it/);
    expect(w.brevo.sent).toHaveLength(1);
    expect(w.brevo.sent[0]).toMatchObject({ to: [{ email: "ana@heliogrid.example", name: "Ana Test" }], sender: { email: "team@prodtus.example", name: "Prodtus" }, headers: { "X-Mailin-custom": `prodtus:${id}` } });
    expect(w.brevo.sent[0].textContent).toMatch(/reply "unsubscribe"/);
    expect(w.row(id)).toMatchObject({ status: "sent", provider: "brevo" });
    expect((await w.act("outreach.send", id, {}, "maya@prodtus.example", rid)).status).toBe("duplicate");
    expect((await w.act("outreach.send", id)).status).toBe("rejected");
    expect(w.brevo.sent).toHaveLength(1);
  });

  it("two simultaneous sends produce one email", async () => {
    const w = world();
    const id = await approved(w);
    const res = await Promise.all([w.act("outreach.send", id), w.act("outreach.send", id), w.act("outreach.send", id)]);
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    expect(w.brevo.sent).toHaveLength(1);
  });

  it("kill switch and missing provider stop sends", async () => {
    const off = world({ sendingEnabled: false });
    const id = await approved(off);
    expect((await off.act("outreach.send", id)).message).toMatch(/switched off/);
    const none = world({ provider: undefined });
    const id2 = await approved(none);
    expect((await none.act("outreach.send", id2)).message).toMatch(/No email provider/);
  });

  it("suppression (email, domain, Twenty flag) and a disqualified account block the send", async () => {
    for (const setup of [
      async (w: any) => w.act("suppression.add", "ANA@heliogrid.example", { kind: "email", reason: "Asked not to be contacted" }),
      async (w: any) => w.act("suppression.add", "https://www.heliogrid.example/", { kind: "domain", reason: "Customer of a partner" }),
      async (w: any) => { w.person.prodtusDoNotContact = "Unsubscribed by phone"; },
      async (w: any) => w.deps.store.append("icp_scores", { company_id: w.company.id, score: "80", band: "disqualified" }),
    ]) {
      const w = world();
      const id = await approved(w);
      await setup(w);
      const r = await w.act("outreach.send", id);
      expect(r).toMatchObject({ ok: false, status: "failed" });
      expect(r.message).toMatch(/^Blocked: .*Nothing was sent\.$/);
      expect(w.row(id).status).toBe("blocked");
      expect(w.brevo.sent).toHaveLength(0);
    }
  });

  it("adding an email suppression flags the Twenty person, keeping an existing reason", async () => {
    const w = world();
    const r = await w.act("suppression.add", "ana@heliogrid.example", { kind: "email", reason: "Asked not to be contacted" });
    expect(r.message).toMatch(/flagged 1 person/);
    expect(w.person).toMatchObject({ prodtusDoNotContact: "Asked not to be contacted" });
    expect((await w.act("suppression.add", "ana@heliogrid.example", { kind: "email", reason: "again" })).message).toMatch(/Already/);
    const sup = w.emu.rows("S", "suppression")[0];
    expect((await w.act("suppression.lift", sup.suppression_id, {})).message).toMatch(/Say why/);
    expect((await w.act("suppression.lift", sup.suppression_id, { reason: "Asked to be contacted again" })).ok).toBe(true);
    expect(w.person.prodtusDoNotContact).toBe("Asked not to be contacted"); // lifting never erases CRM data
  });

  it("a provider timeout is 'unknown', never retried automatically; a person resolves it", async () => {
    const w = world();
    const id = await approved(w);
    w.brevo.failNext(500);
    const r = await w.act("outreach.send", id);
    expect(r.message).toMatch(/Unknown result/);
    expect(w.row(id).status).toBe("send_unknown");
    expect((await w.act("outreach.send", id)).status).toBe("rejected");
    expect((await w.act("outreach.resolve_unknown", id, { outcome: "not_sent" })).ok).toBe(true);
    await w.act("outreach.submit", id);
    await w.act("outreach.approve", id);
    expect((await w.act("outreach.send", id)).ok).toBe(true);
    expect(w.brevo.sent).toHaveLength(1);
  });

  it("a provider refusal is send_failed; a rate limit leaves it approved to retry", async () => {
    const w = world();
    const id = await approved(w);
    w.brevo.failNext(429);
    expect((await w.act("outreach.send", id)).message).toMatch(/rate limit/);
    expect(w.row(id).status).toBe("approved");
    w.brevo.failNext(400);
    expect((await w.act("outreach.send", id)).message).toMatch(/refused/);
    expect(w.row(id).status).toBe("send_failed");
  });
});

describe("provider events", () => {
  const ev = (id: string, msgId: string, event: string, ts: number, extra = {}) => ({ event, email: "ana@heliogrid.example", "message-id": msgId, ts_event: ts, "X-Mailin-custom": `prodtus:${id}`, ...extra });

  it("records outcomes once, never moves backwards, and suppresses on unsubscribe", async () => {
    const w = world();
    const id = await approved(w);
    await w.act("outreach.send", id);
    const msgId = w.row(id).provider_message_id;
    const p = w.outbound.provider!;
    const { ingestProviderEvents } = await import("../src/index");
    let r = await ingestProviderEvents(w.deps, p.parseEvents(ev(id, msgId, "delivered", 1766059200)), { now: NOW });
    expect(r).toMatchObject({ stored: 1, updated: 1 });
    expect(w.row(id).status).toBe("delivered");
    r = await ingestProviderEvents(w.deps, p.parseEvents([ev(id, msgId, "delivered", 1766059200), ev(id, msgId, "unsubscribed", 1766062800), ev(id, msgId, "opened", 1766060000)]), { now: NOW });
    expect(r).toMatchObject({ duplicates: 1, stored: 2, suppressed: 1 });
    expect(w.row(id)).toMatchObject({ status: "unsubscribed", last_event: "unsubscribed" });
    expect(w.emu.rows("S", "suppression")[0]).toMatchObject({ kind: "email", value: "ana@heliogrid.example", source: "brevo", status: "active" });
    expect(w.person.prodtusDoNotContact).toMatch(/^Unsubscribed/);
    expect(w.emu.rows("S", "outbound_events").every((e: any) => !JSON.stringify(e).includes("ana@"))).toBe(true);
  });

  it("an event for an unknown message still suppresses a hard bounce", async () => {
    const w = world();
    const { ingestProviderEvents } = await import("../src/index");
    const r = await ingestProviderEvents(w.deps, w.outbound.provider!.parseEvents({ event: "hard_bounce", email: "gone@old.example", "message-id": "<x@y>", ts_event: 1766059200, reason: "mailbox does not exist" }), { now: NOW });
    expect(r).toMatchObject({ stored: 1, unmatched: 1, suppressed: 1 });
    expect(w.emu.rows("S", "suppression")[0].reason).toMatch(/Hard bounce \(brevo: mailbox does not exist\)/);
  });

  it("the webhook refuses missing or wrong tokens before touching anything", async () => {
    expect((await runProviderEvents({}, { headers: {}, body: {} })).status).toBe(503);
    const env = { PROVIDER_WEBHOOK_TOKEN: "t".repeat(32) };
    expect((await runProviderEvents(env, { headers: { "X-Prodtus-Webhook-Token": "x".repeat(32) }, body: {} })).status).toBe(401);
    expect((await runProviderEvents(env, { headers: { "x-prodtus-webhook-token": "t".repeat(32) }, body: {} })).body).toMatchObject({ reason: "no_provider" });
  });

  it("workbench outcome after sending, and the overview counts approvals", async () => {
    const w = world();
    const id = await approved(w);
    expect((await w.act("outreach.outcome", id, { outcome: "replied" })).message).toMatch(/after the message was sent/);
    const o: any = await workbenchView(w.deps, { view: "overview" }, { now: NOW });
    expect(o.kpis.find((k: any) => k.id === "approvals")).toMatchObject({ value: 0, note: "1 approved message ready to send" });
    await w.act("outreach.send", id);
    expect((await w.act("outreach.outcome", id, { outcome: "meeting_booked" })).ok).toBe(true);
  });
});
