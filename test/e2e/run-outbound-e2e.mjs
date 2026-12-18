// End-to-end check of Phase 6 (briefs, approvals, sending, provider events, suppression) against the
// local stack: n8n (real) + Twenty v2.9.0 (real) + State sheet (emulator) + Brevo send API (fake).
// Run inside the `prodtus` Docker network via scripts/e2e-outbound.sh. Synthetic data only.
import { createHash, randomUUID } from "node:crypto";

const N8N = process.env.N8N_URL || "http://n8n:5678";
const SHEETS = process.env.SHEETS_URL || "http://sheets-emulator:8099";
const TWENTY = process.env.TWENTY_API_URL || "http://twenty-server:3000";
const BREVO = process.env.BREVO_FAKE_URL || "http://brevo-fake:8098";
const STATE_ID = process.env.PRODTUS_STATE_SPREADSHEET_ID || "state-local-0001";
const { TWENTY_API_KEY, PRODTUS_ACTION_KEY, PROVIDER_WEBHOOK_TOKEN } = process.env;
const RUN = createHash("sha256").update(String(Date.now())).digest("hex").slice(0, 6);

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const rows = async (tab) => (await fetch(`${SHEETS}/_debug/rows?id=${STATE_ID}&tab=${tab}`)).json();
// Twenty allows 100 requests a minute; back-to-back suites can hit it, so the harness waits and retries.
const tw = async (path, init = {}) => {
  for (let i = 0; ; i++) {
    const r = await fetch(`${TWENTY}${path}`, { ...init, headers: { authorization: `Bearer ${TWENTY_API_KEY}`, "content-type": "application/json" } });
    if (r.status !== 429 || i >= 5) return r.json();
    await new Promise((ok) => setTimeout(ok, 15000));
  }
};
const sent = async () => (await fetch(`${BREVO}/_debug/sent`)).json();
const act = async (action, entity_ref, payload = {}, actor = "maya@example.com") =>
  (await fetch(`${N8N}/webhook/prodtus/workbench-v1/action`, {
    method: "POST", headers: { "content-type": "application/json", "x-prodtus-action-key": PRODTUS_ACTION_KEY },
    body: JSON.stringify({ request_id: randomUUID(), actor, action, entity_ref, payload }),
  })).json();
const view = async (params) => (await (await fetch(`${N8N}/webhook/prodtus/workbench-v1/view`, {
  method: "POST", headers: { "content-type": "application/json", "x-prodtus-action-key": PRODTUS_ACTION_KEY }, body: JSON.stringify({ view: "outbound", params }),
})).json());
const events = async (body, token = PROVIDER_WEBHOOK_TOKEN) => {
  const r = await fetch(`${N8N}/webhook/prodtus/provider-events-v1`, { method: "POST", headers: { "content-type": "application/json", "x-prodtus-webhook-token": token }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

// Synthetic account and contact.
const domain = `outbound-${RUN}.example`;
const email = `ana@${domain}`;
const company = (await tw("/rest/companies", { method: "POST", body: JSON.stringify({ name: `Outbound Test ${RUN}`, domainName: { primaryLinkUrl: `https://${domain}` }, employees: 80 }) })).data.createCompany;
const person = (await tw("/rest/people", { method: "POST", body: JSON.stringify({ name: { firstName: "Ana", lastName: "Test" }, emails: { primaryEmail: email }, jobTitle: "VP Sales", companyId: company.id }) })).data.createPerson;
check("seeded a synthetic company and contact in Twenty", Boolean(company?.id && person?.id));
const sentBefore = (await sent()).length;

const d = await act("outreach.draft", company.id, { person_id: person.id });
const id = d.result?.outreach_id;
check("draft created from a grounded brief", d.ok === true && Boolean(id), d.message);
check("sending an unapproved draft is refused", (await act("outreach.send", id)).status === "rejected");
await act("outreach.update", id, { subject: `Outbound Test ${RUN}`, body: "Hi Ana,\n\nA short synthetic note.\n\nMaya" });
check("submit works once placeholders are gone", (await act("outreach.submit", id)).ok === true);
check("approve records the approver", (await act("outreach.approve", id, {}, "lee@example.com")).ok === true);
const s1 = await act("outreach.send", id);
check("send goes through the provider once", s1.ok === true && (await sent()).length === sentBefore + 1, s1.message);
const mail = (await sent()).at(-1);
check("provider got the recipient, footer and reference", mail?.to?.[0]?.email === email && /unsubscribe/.test(mail?.textContent ?? "") && mail?.headers?.["X-Mailin-custom"] === `prodtus:${id}`);
check("sending again is refused and nothing more is sent", (await act("outreach.send", id)).status === "rejected" && (await sent()).length === sentBefore + 1);

check("provider webhook refuses a wrong token", (await events({ event: "delivered" }, "x".repeat(40))).status === 401);
const ts = Math.floor(Date.now() / 1000);
const delivered = { event: "delivered", email, "message-id": mail.messageId, ts_event: ts, "X-Mailin-custom": `prodtus:${id}` };
const e1 = await events(delivered);
check("delivered event stored", e1.status === 200 && e1.body?.stored === 1, JSON.stringify(e1.body));
const e2 = await events([delivered]);
check("re-delivered event is dropped (batched form)", e2.status === 200 && e2.body?.duplicates === 1 && e2.body?.stored === 0);
const item = (await view({ status: "sent" })).items?.find((x) => x.id === id);
check("message shows as delivered", item?.status === "delivered", item?.status);

const e3 = await events({ ...delivered, event: "unsubscribed", ts_event: ts + 60 });
check("unsubscribe stored and suppressed", e3.body?.suppressed === 1);
const sup = (await rows("suppression")).find((r) => r.value === email && r.status === "active");
check("do-not-contact list has the address", Boolean(sup), sup?.reason);
const p2 = (await tw(`/rest/people/${person.id}`)).data.person;
check("Twenty person flagged do-not-contact", /^Unsubscribed/.test(p2?.prodtusDoNotContact ?? ""), p2?.prodtusDoNotContact);

const d2 = await act("outreach.draft", company.id, { person_id: person.id });
const id2 = d2.result?.outreach_id;
await act("outreach.update", id2, { subject: "Second try", body: "Hi Ana,\n\nAnother note.\n\nMaya" });
await act("outreach.submit", id2);
await act("outreach.approve", id2);
const s2 = await act("outreach.send", id2);
check("a suppressed contact is blocked at send time", s2.ok === false && /^Blocked/.test(s2.message) && (await sent()).length === sentBefore + 1, s2.message);

const audit = (await rows("audit_log")).filter((r) => r.entity_ref === id || r.entity_ref === id2);
check("every step is in the audit log", ["workbench.outreach.submit", "workbench.outreach.approve", "workbench.outreach.send"].every((a) => audit.some((r) => r.action === a)));

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
