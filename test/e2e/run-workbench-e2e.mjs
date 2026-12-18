// End-to-end check of workbench_api_v1 (the Appsmith workbench's backend) against the local stack.
// Run inside the `prodtus` Docker network via scripts/e2e-workbench.sh. Synthetic data only.
import { randomUUID } from "node:crypto";

const N8N = process.env.N8N_URL || "http://n8n:5678";
const KEY = process.env.PRODTUS_ACTION_KEY;
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const post = async (path, body, key = KEY) => {
  const r = await fetch(`${N8N}/webhook/prodtus/workbench-v1/${path}`, { method: "POST", headers: { "content-type": "application/json", "x-prodtus-action-key": key }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

check("view endpoint refuses a wrong key", (await post("view", { view: "overview" }, "y".repeat(48))).status === 401);
check("action endpoint refuses a wrong key", (await post("action", {}, "y".repeat(48))).status === 401);

const o = (await post("view", { view: "overview" })).body;
check("overview returns live KPIs", o?.ok === true && Array.isArray(o.kpis) && o.kpis.length === 7, o && o.kpis?.map((k) => `${k.id}=${k.value}`).join(" "));
check("overview labels untracked numbers instead of inventing them", o?.unavailable?.some((u) => u.label === "Contacts with verified email") && o.kpis.some((k) => k.id === "icp"));

const p = (await post("view", { view: "prospects", params: { limit: 5 } })).body;
check("prospects view lists records with states", p?.ok === true && p.items.length > 0 && p.items.every((x) => x.state && x.key), `total ${p?.total}`);

const a = (await post("view", { view: "accounts", params: { limit: 5 } })).body;
check("accounts view reads Twenty", a?.ok === true && a.items.length > 0, `total ${a?.total}`);
const d = (await post("view", { view: "account", params: { id: a.items[0].id } })).body;
check("account detail has provenance and sources", d?.found === true && Array.isArray(d.provenance) && Array.isArray(d.sources));

const w = (await post("view", { view: "workflows" })).body;
check("workflow centre shows health and the allowlisted catalogue", w?.health?.twenty?.ok === true && w.catalogue.length === 5 && w.catalogue.some((c) => c.key === "icp_scoring_v1" && c.runnable));

check("unknown view is rejected", (await post("view", { view: "users" })).body?.error === "bad_request");
check("unknown action is rejected", (await post("action", { request_id: randomUUID(), actor: "ops@example.com", action: "company.delete", entity_ref: "x", payload: {} })).body?.status === "rejected");
check("non-allowlisted workflow is refused", (await post("action", { request_id: randomUUID(), actor: "ops@example.com", action: "workflow.run", entity_ref: "global_error_handler_v1", payload: {} })).body?.status === "rejected");

const id = randomUUID();
const run = (await post("action", { request_id: id, actor: "ops@example.com", action: "workflow.run", entity_ref: "gsheets_reconcile_v1", payload: {} })).body;
check("Run now starts reconciliation and reports its summary", run?.status === "done" && typeof run.result?.processed === "number", run?.message);
const again = (await post("action", { request_id: id, actor: "ops@example.com", action: "workflow.run", entity_ref: "gsheets_reconcile_v1", payload: {} })).body;
check("repeating the same request is answered as duplicate, not run twice", again?.status === "duplicate");
const runs = (await post("view", { view: "workflows", params: { workflow: "gsheets_reconcile_v1" } })).body;
check("the run is visible with trigger 'workbench'", runs.runs.filter((r) => r.trigger === "workbench").length >= 1);

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
