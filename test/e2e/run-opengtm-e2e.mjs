// End-to-end check of opengtm_prospect_sync_v1 against the real local stack:
//   OpenGTM v4.1.0 (real) -> n8n (real) -> Twenty v2.9.0 (real) + State sheet (emulator)
// Run inside the `prodtus` Docker network via scripts/e2e-opengtm.sh. Uses synthetic data only.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../../packages/core/dist/index.cjs");

const N8N = process.env.N8N_URL || "http://n8n:5678";
const SHEETS = process.env.SHEETS_URL || "http://sheets-emulator:8099";
const TWENTY = process.env.TWENTY_API_URL || "http://twenty-server:3000";
const OGTM = process.env.OPENGTM_URL || "http://opengtm";
const STATE_ID = process.env.PRODTUS_STATE_SPREADSHEET_ID || "state-local-0001";
const { TWENTY_API_KEY, OPENGTM_USERNAME, OPENGTM_PASSWORD, PRODTUS_ACTION_KEY } = process.env;
const [workbookId] = (process.env.OPENGTM_SYNC_WORKBOOKS || "").split(",")[0].split(":");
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
const companiesByDomain = async (d) =>
  ((await tw(`/rest/companies?limit=60&filter=${encodeURIComponent(`domainName.primaryLinkUrl[ilike]:"%${d}%"`)}`)).data.companies || []).filter(
    (c) => core.normaliseDomain(c.domainName.primaryLinkUrl) === d,
  );
const sync = async (key = PRODTUS_ACTION_KEY) => {
  const r = await fetch(`${N8N}/webhook/prodtus/opengtm-sync-v1/run`, { method: "POST", headers: { "x-prodtus-action-key": key } });
  let body = null;
  try { body = await r.json(); } catch {}
  return { status: r.status, body: Array.isArray(body) ? body[0] : body };
};

// 1. Put three synthetic rows into the OpenGTM workbook through its own ingest API.
const tok = (await (await fetch(`${OGTM}/auth/token`, { method: "POST", body: new URLSearchParams({ username: OPENGTM_USERNAME, password: OPENGTM_PASSWORD }) })).json()).access_token;
const auth = { authorization: `Bearer ${tok}` };
const ingestTok = (await (await fetch(`${OGTM}/api/v2/workbooks/${workbookId}/ingest-token`, { method: "POST", headers: auth })).json()).token;
const d = { a: `heliogrid-${RUN}.example`, b: `draft-${RUN}.example`, c: `prelisted-${RUN}.example` };
const ingest = await (
  await fetch(`${OGTM}/api/v2/workbooks/${workbookId}/rows/ingest`, {
    method: "POST",
    headers: { authorization: `Bearer ${ingestTok}`, "content-type": "application/json" },
    body: JSON.stringify({
      rows: [
        { company: `Helio Grid ${RUN}`, website: `https://${d.a}`, "Work Email": `ana@${d.a}`, "Full Name": "Ana Test", Title: "Head of Ops", Industry: "Energy", employees: "45", approved: "yes",
          Country: "United Kingdom", Technologies: "HubSpot, Slack", "Annual Revenue": "$8M", "Headcount Growth": "25%",
          Funding: "Series A, $12M", funding_url: `https://news.example/${RUN}/series-a`, funding_date: new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10),
          Hiring: "6 open sales roles" },
        { company: `Draft Co ${RUN}`, website: d.b, approved: "" },
        { company: `Prelisted ${RUN}`, website: d.c, Industry: "Software", employees: "300", approved: "TRUE" },
      ],
    }),
  })
).json();
check("OpenGTM accepted the three synthetic rows", ingest.added === 3, JSON.stringify({ added: ingest.added, skipped: ingest.skipped_duplicates }));

// 2. A company that already exists in Twenty, with an industry a person set by hand.
const pre = await tw("/rest/companies", { method: "POST", body: JSON.stringify({ name: `Prelisted Inc ${RUN}`, domainName: { primaryLinkUrl: `https://${d.c}` }, industry: "Logistics software" }) });
const preId = pre.data?.createCompany?.id;
check("seeded an existing Twenty company", Boolean(preId));

// 3. The sync webhook refuses callers without the action key.
check("sync webhook rejects a wrong action key", (await sync("x".repeat(48))).status === 401);

// 4. First run.
const first = await sync();
check("first sync run returns a summary", first.status === 200 && first.body && typeof first.body.processed === "number", JSON.stringify(first.body && { processed: first.body.processed, failed: first.body.failed }));
check("no row failed", first.body?.failed === 0);

const [helio] = await companiesByDomain(d.a);
check("approved row created one company with enrichment and source", Boolean(helio) && helio.employees === 45 && helio.industry === "Energy" && helio.prodtusSource === "opengtm",
  helio && JSON.stringify({ employees: helio.employees, industry: helio.industry, source: helio.prodtusSource, ref: helio.prodtusSourceRef }));
const people = (await tw(`/rest/people?filter=${encodeURIComponent(`emails.primaryEmail[eq]:"ana@${d.a}"`)}`)).data.people || [];
check("ICP inputs filled from OpenGTM columns", helio?.prodtusHqCountry === "United Kingdom" && helio?.prodtusTechnologies === "HubSpot, Slack" && helio?.prodtusAnnualRevenueUsd === 8000000 && helio?.prodtusHeadcountGrowthPct === 25,
  JSON.stringify({ c: helio?.prodtusHqCountry, t: helio?.prodtusTechnologies, r: helio?.prodtusAnnualRevenueUsd, g: helio?.prodtusHeadcountGrowthPct }));
const helioSignals = () => rows("signals").then((x) => x.filter((r) => r.company_id === helio?.id));
const sig1 = await helioSignals();
check("two signals stored with category, evidence URL and confidence", sig1.length === 2 && sig1.some((r) => r.category === "funding" && r.source_url === `https://news.example/${RUN}/series-a`) && sig1.some((r) => r.category === "hiring"),
  sig1.map((r) => `${r.category}:${r.status}`).join(","));
check("contact created and linked to the company", people.length === 1 && people[0].companyId === helio?.id);
check("unapproved row did not reach Twenty", (await companiesByDomain(d.b)).length === 0);

const preNow = await companiesByDomain(d.c);
check("row matched the existing company by domain (no duplicate)", preNow.length === 1 && preNow[0].id === preId);
check("empty field filled, hand-set name and industry kept", preNow[0]?.employees === 300 && preNow[0]?.industry === "Logistics software" && preNow[0]?.name === `Prelisted Inc ${RUN}`,
  JSON.stringify({ employees: preNow[0]?.employees, industry: preNow[0]?.industry }));
const conflicts = (await rows("conflicts")).filter((r) => r.canonical_record_id === preId);
check("conflict recorded for the differing industry", conflicts.some((r) => r.field === "industry" && r.proposed_value === "Software" && r.proposed_source === "opengtm"));
const prov = (await rows("field_provenance")).filter((r) => r.canonical_record_id === helio?.id);
check("field provenance written for enriched fields", prov.some((r) => r.field === "industry" && r.source_system === "opengtm"));
const runs = (await rows("workflow_runs")).filter((r) => r.workflow_key === "opengtm_prospect_sync_v1");
check("run visible in workflow_runs", runs.length >= 1);

// 5. Second run: nothing new to write, nothing duplicated.
const receiptsBefore = (await rows("event_receipts")).length;
const second = await sync();
check("second run processes nothing", second.body?.processed === 0 && second.body?.failed === 0, JSON.stringify(second.body && { processed: second.body.processed, already: second.body.already_synced }));
check("second run adds no receipts", (await rows("event_receipts")).length === receiptsBefore);
check("second run stores no duplicate signals", (await helioSignals()).length === 2 && second.body?.signals_added === 0);

// 4. ICP scoring through the workbench's "Run now" (same code path as the hourly schedule).
const runIcp = async () => {
  const r = await fetch(`${N8N}/webhook/prodtus/workbench-v1/action`, {
    method: "POST", headers: { "content-type": "application/json", "x-prodtus-action-key": PRODTUS_ACTION_KEY },
    body: JSON.stringify({ request_id: crypto.randomUUID(), actor: "e2e@example.com", action: "workflow.run", entity_ref: "icp_scoring_v1", payload: {} }),
  });
  return r.json();
};
const icp1 = await runIcp();
check("ICP scoring run finishes with no failures", icp1.ok === true && icp1.result?.failed === 0, JSON.stringify(icp1.result && { scored: icp1.result.scored, unchanged: icp1.result.unchanged, bands: icp1.result.bands }));
const [helioScored] = await companiesByDomain(d.a);
check("Twenty holds the score, band, rule version and reasons", typeof helioScored?.prodtusIcpScore === "number" && /^[ABCD]$/.test(helioScored?.prodtusIcpBand ?? "") && helioScored?.prodtusIcpRuleVersion === "icp-v2" && /Buying signals: Recent funding, hiring signals/.test(helioScored?.prodtusIcpReasons ?? ""),
  `${helioScored?.prodtusIcpScore} ${helioScored?.prodtusIcpBand}`);
const scoreRows = () => rows("icp_scores").then((x) => x.filter((r) => r.company_id === helio?.id));
check("one icp_scores row with the input hash", (await scoreRows()).length === 1 && (await scoreRows())[0].input_hash.length === 32);
const icp2 = await runIcp();
check("second scoring run changes nothing for this account", icp2.ok === true && (await scoreRows()).length === 1 && !icp2.result?.results?.some((r) => r.company === helio?.id));
check("still exactly one company per domain", (await companiesByDomain(d.a)).length === 1 && (await companiesByDomain(d.c)).length === 1);

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
