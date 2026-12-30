#!/usr/bin/env node
// Generates the n8n workflow exports in automation/n8n/workflows/ from automation/n8n/code/*.js.
// Edit the code files, run `npm run workflows:build`, commit both. CI checks they are in sync.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { buildSync } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const code = (name) => readFileSync(path.join(root, "automation/n8n/code", name), "utf8");
const out = path.join(root, "automation/n8n/workflows");
mkdirSync(out, { recursive: true });

// Stable ids so re-imports update the same workflow instead of creating copies.
const IDS = {
  gsheets_intake_v1: "PrdtsIntakeV1a01",
  gsheets_reconcile_v1: "PrdtsReconcV1a01",
  global_error_handler_v1: "PrdtsErrorV1a001",
  opengtm_prospect_sync_v1: "PrdtsOgtmSyncV1a",
  workbench_api_v1: "PrdtsWorkbenchV1",
  icp_scoring_v1: "PrdtsIcpScoreV1a",
  provider_event_ingestion_v1: "PrdtsProvEvtV1a1",
  boomerang_enrichment_v1: "3H3EVMUsNV84cKym",
  gtm_flow_v1: "PrdtsGtmFlowV1a1",
  gtm_signal_finder_v1: "PrdtsGtmFindV1a1",
};

/** One core module as `lib`, small enough to live in a Code node; what it imports comes from the deployed @prodtus/core. */
const bundleModule = (name, fn) => {
  const js = buildSync({
    stdin: { contents: `export { ${fn} } from "./${name}";`, resolveDir: path.join(root, "packages/core/src"), loader: "ts" },
    bundle: true, write: false, minify: true, format: "cjs", platform: "node", target: "node20",
    external: ["./http", "./identity", "./opengtm", "./webEnrich", "./icpScoring", "node:crypto"],
  }).outputFiles[0].text.trim()
    .replace(/require\("\.\/\w+"\)/g, 'require("@prodtus/core")').replace('require("node:crypto")', 'require("crypto")');
  return `const lib = ((module) => {\n${js}\nreturn module.exports;\n})({ exports: {} });`;
};

const settings = (extra = {}) => ({
  executionOrder: "v1",
  saveManualExecutions: true,
  saveDataSuccessExecution: "none",
  saveDataErrorExecution: "all",
  callerPolicy: "workflowsFromSameOwner",
  errorWorkflow: IDS.global_error_handler_v1,
  ...extra,
});

const codeNode = (id, name, file, position, extra = {}) => ({
  id,
  name,
  type: "n8n-nodes-base.code",
  typeVersion: 2,
  position,
  parameters: { mode: "runOnceForAllItems", language: "javaScript", jsCode: code(file) },
  ...extra,
});

const intake = {
  id: IDS.gsheets_intake_v1,
  name: "gsheets_intake_v1",
  active: false,
  nodes: [
    {
      id: "a1b2c3d4-0001-4000-8000-000000000001",
      name: "Signed intake webhook",
      type: "n8n-nodes-base.webhook",
      typeVersion: 2.3,
      position: [0, 0],
      webhookId: "6a0f8a52-3d0b-4c39-9c1e-0d7a1b2c3e01",
      parameters: {
        httpMethod: "POST",
        path: "prodtus/gsheets-intake-v1",
        responseMode: "responseNode",
        options: { rawBody: true },
      },
    },
    codeNode("a1b2c3d4-0001-4000-8000-000000000002", "Verify signature and claim event", "intake-verify-claim.js", [260, 0]),
    {
      id: "a1b2c3d4-0001-4000-8000-000000000003",
      name: "Reply to Apps Script",
      type: "n8n-nodes-base.respondToWebhook",
      typeVersion: 1.5,
      position: [520, 0],
      parameters: {
        respondWith: "json",
        responseBody: "={{ JSON.stringify($json.reply.body) }}",
        options: { responseCode: "={{ $json.reply.status }}" },
      },
    },
    {
      id: "a1b2c3d4-0001-4000-8000-000000000004",
      name: "Owner of this event?",
      type: "n8n-nodes-base.if",
      typeVersion: 2.2,
      position: [780, 0],
      parameters: {
        conditions: {
          options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
          conditions: [
            {
              id: "c0nd-0001",
              leftValue: "={{ $json.proceed }}",
              rightValue: true,
              operator: { type: "boolean", operation: "true", singleValue: true },
            },
          ],
          combinator: "and",
        },
        options: {},
      },
    },
    codeNode("a1b2c3d4-0001-4000-8000-000000000005", "Match and upsert in Twenty", "intake-process.js", [1040, -100]),
    {
      id: "a1b2c3d4-0001-4000-8000-000000000006",
      name: "Rejected or duplicate (nothing to do)",
      type: "n8n-nodes-base.noOp",
      typeVersion: 1,
      position: [1040, 100],
      parameters: {},
    },
  ],
  connections: {
    "Signed intake webhook": { main: [[{ node: "Verify signature and claim event", type: "main", index: 0 }]] },
    "Verify signature and claim event": { main: [[{ node: "Reply to Apps Script", type: "main", index: 0 }]] },
    "Reply to Apps Script": { main: [[{ node: "Owner of this event?", type: "main", index: 0 }]] },
    "Owner of this event?": {
      main: [
        [{ node: "Match and upsert in Twenty", type: "main", index: 0 }],
        [{ node: "Rejected or duplicate (nothing to do)", type: "main", index: 0 }],
      ],
    },
  },
  settings: settings(),
  meta: { prodtus: { workflow_key: "gsheets_intake_v1", version: "1.0.0" } },
  tags: [],
  pinData: {},
};

const reconcile = {
  id: IDS.gsheets_reconcile_v1,
  name: "gsheets_reconcile_v1",
  active: false,
  nodes: [
    {
      id: "a1b2c3d4-0002-4000-8000-000000000001",
      name: "Every 15 minutes",
      type: "n8n-nodes-base.scheduleTrigger",
      typeVersion: 1.2,
      position: [0, 0],
      parameters: { rule: { interval: [{ field: "minutes", minutesInterval: 15 }] } },
    },
    {
      id: "a1b2c3d4-0002-4000-8000-000000000002",
      name: "Run now (manual)",
      type: "n8n-nodes-base.manualTrigger",
      typeVersion: 1,
      position: [0, 200],
      parameters: {},
    },
    {
      id: "a1b2c3d4-0002-4000-8000-000000000004",
      name: "Run now (webhook)",
      type: "n8n-nodes-base.webhook",
      typeVersion: 2.3,
      position: [0, 400],
      webhookId: "6a0f8a52-3d0b-4c39-9c1e-0d7a1b2c3e02",
      parameters: { httpMethod: "POST", path: "prodtus/gsheets-reconcile-v1/run", responseMode: "responseNode", options: {} },
    },
    codeNode("a1b2c3d4-0002-4000-8000-000000000005", "Check action key", "check-action-key.js", [260, 400]),
    {
      id: "a1b2c3d4-0002-4000-8000-000000000006",
      name: "Authorised?",
      type: "n8n-nodes-base.if",
      typeVersion: 2.2,
      position: [520, 400],
      parameters: {
        conditions: {
          options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
          conditions: [{ id: "c0nd-0002", leftValue: "={{ $json.authorised }}", rightValue: true, operator: { type: "boolean", operation: "true", singleValue: true } }],
          combinator: "and",
        },
        options: {},
      },
    },
    {
      id: "a1b2c3d4-0002-4000-8000-000000000007",
      name: "Reply 401",
      type: "n8n-nodes-base.respondToWebhook",
      typeVersion: 1.5,
      position: [780, 500],
      parameters: { respondWith: "json", responseBody: '={{ JSON.stringify({ status: "rejected", reason: "bad_action_key" }) }}', options: { responseCode: 401 } },
    },
    codeNode("a1b2c3d4-0002-4000-8000-000000000003", "Reconcile intake sheets", "reconcile.js", [280, 100]),
    codeNode("a1b2c3d4-0002-4000-8000-000000000009", "Reconcile intake sheets (on request)", "reconcile.js", [780, 300]),
    {
      id: "a1b2c3d4-0002-4000-8000-000000000008",
      name: "Reply with summary",
      type: "n8n-nodes-base.respondToWebhook",
      typeVersion: 1.5,
      position: [1040, 300],
      parameters: { respondWith: "allIncomingItems", options: { responseCode: 200 } },
    },
  ],
  connections: {
    "Every 15 minutes": { main: [[{ node: "Reconcile intake sheets", type: "main", index: 0 }]] },
    "Run now (manual)": { main: [[{ node: "Reconcile intake sheets", type: "main", index: 0 }]] },
    "Run now (webhook)": { main: [[{ node: "Check action key", type: "main", index: 0 }]] },
    "Check action key": { main: [[{ node: "Authorised?", type: "main", index: 0 }]] },
    "Authorised?": {
      main: [
        [{ node: "Reconcile intake sheets (on request)", type: "main", index: 0 }],
        [{ node: "Reply 401", type: "main", index: 0 }],
      ],
    },
    "Reconcile intake sheets (on request)": { main: [[{ node: "Reply with summary", type: "main", index: 0 }]] },
  },
  settings: settings(),
  meta: { prodtus: { workflow_key: "gsheets_reconcile_v1", version: "1.0.0" } },
  tags: [],
  pinData: {},
};

const errorHandler = {
  id: IDS.global_error_handler_v1,
  name: "global_error_handler_v1",
  active: false,
  nodes: [
    {
      id: "a1b2c3d4-0003-4000-8000-000000000001",
      name: "On workflow error",
      type: "n8n-nodes-base.errorTrigger",
      typeVersion: 1,
      position: [0, 0],
      parameters: {},
    },
    codeNode("a1b2c3d4-0003-4000-8000-000000000002", "Record failure in State sheet", "error-handler.js", [280, 0]),
  ],
  connections: {
    "On workflow error": { main: [[{ node: "Record failure in State sheet", type: "main", index: 0 }]] },
  },
  settings: settings({ errorWorkflow: undefined }),
  meta: { prodtus: { workflow_key: "global_error_handler_v1", version: "1.0.0" } },
  tags: [],
  pinData: {},
};

const ifTrue = (id, name, field, position) => ({
  id,
  name,
  type: "n8n-nodes-base.if",
  typeVersion: 2.2,
  position,
  parameters: {
    conditions: {
      options: { caseSensitive: true, leftValue: "", typeValidation: "strict", version: 2 },
      conditions: [{ id: `${id}-c`, leftValue: `={{ $json.${field} }}`, rightValue: true, operator: { type: "boolean", operation: "true", singleValue: true } }],
      combinator: "and",
    },
    options: {},
  },
});

const opengtmSync = {
  id: IDS.opengtm_prospect_sync_v1,
  name: "opengtm_prospect_sync_v1",
  active: false,
  nodes: [
    {
      id: "a1b2c3d4-0004-4000-8000-000000000001",
      name: "Every 10 minutes",
      type: "n8n-nodes-base.scheduleTrigger",
      typeVersion: 1.2,
      position: [0, 0],
      parameters: { rule: { interval: [{ field: "minutes", minutesInterval: 10 }] } },
    },
    {
      id: "a1b2c3d4-0004-4000-8000-000000000002",
      name: "Run now (manual)",
      type: "n8n-nodes-base.manualTrigger",
      typeVersion: 1,
      position: [0, 200],
      parameters: {},
    },
    codeNode("a1b2c3d4-0004-4000-8000-000000000003", "Sync approved OpenGTM rows", "opengtm-sync.js", [280, 100]),
    {
      id: "a1b2c3d4-0004-4000-8000-000000000004",
      name: "Sync now (webhook)",
      type: "n8n-nodes-base.webhook",
      typeVersion: 2.3,
      position: [0, 400],
      webhookId: "6a0f8a52-3d0b-4c39-9c1e-0d7a1b2c3e03",
      parameters: { httpMethod: "POST", path: "prodtus/opengtm-sync-v1/run", responseMode: "responseNode", options: {} },
    },
    codeNode("a1b2c3d4-0004-4000-8000-000000000005", "Check action key", "check-action-key.js", [260, 400]),
    ifTrue("a1b2c3d4-0004-4000-8000-000000000006", "Authorised?", "authorised", [520, 400]),
    codeNode("a1b2c3d4-0004-4000-8000-000000000007", "Sync approved OpenGTM rows (on request)", "opengtm-sync.js", [780, 300]),
    {
      id: "a1b2c3d4-0004-4000-8000-000000000008",
      name: "Reply with summary",
      type: "n8n-nodes-base.respondToWebhook",
      typeVersion: 1.5,
      position: [1040, 300],
      parameters: { respondWith: "allIncomingItems", options: { responseCode: 200 } },
    },
    {
      id: "a1b2c3d4-0004-4000-8000-000000000009",
      name: "Reply 401",
      type: "n8n-nodes-base.respondToWebhook",
      typeVersion: 1.5,
      position: [780, 500],
      parameters: { respondWith: "json", responseBody: '={{ JSON.stringify({ status: "rejected", reason: "bad_action_key" }) }}', options: { responseCode: 401 } },
    },
  ],
  connections: {
    "Every 10 minutes": { main: [[{ node: "Sync approved OpenGTM rows", type: "main", index: 0 }]] },
    "Run now (manual)": { main: [[{ node: "Sync approved OpenGTM rows", type: "main", index: 0 }]] },
    "Sync now (webhook)": { main: [[{ node: "Check action key", type: "main", index: 0 }]] },
    "Check action key": { main: [[{ node: "Authorised?", type: "main", index: 0 }]] },
    "Authorised?": {
      main: [
        [{ node: "Sync approved OpenGTM rows (on request)", type: "main", index: 0 }],
        [{ node: "Reply 401", type: "main", index: 0 }],
      ],
    },
    "Sync approved OpenGTM rows (on request)": { main: [[{ node: "Reply with summary", type: "main", index: 0 }]] },
  },
  settings: settings(),
  meta: { prodtus: { workflow_key: "opengtm_prospect_sync_v1", version: "1.0.0" } },
  tags: [],
  pinData: {},
};

// Keyed webhook → action-key check → code → JSON reply. Used by the Appsmith workbench API.
function keyedEndpoint(prefix, y, { name, path, webhookId, codeName, codeFile }) {
  const n = (i) => `${prefix}-4000-8000-${String(i).padStart(12, "0")}`;
  const nodes = [
    { id: n(1), name: `${name} (webhook)`, type: "n8n-nodes-base.webhook", typeVersion: 2.3, position: [0, y], webhookId, parameters: { httpMethod: "POST", path, responseMode: "responseNode", options: {} } },
    codeNode(n(2), `Check action key (${name})`, "check-action-key.js", [260, y]),
    ifTrue(n(3), `Authorised? (${name})`, "authorised", [520, y]),
    codeNode(n(4), codeName, codeFile, [780, y - 80]),
    { id: n(5), name: `Reply (${name})`, type: "n8n-nodes-base.respondToWebhook", typeVersion: 1.5, position: [1040, y - 80], parameters: { respondWith: "json", responseBody: "={{ JSON.stringify($json) }}", options: { responseCode: 200 } } },
    { id: n(6), name: `Reply 401 (${name})`, type: "n8n-nodes-base.respondToWebhook", typeVersion: 1.5, position: [780, y + 100], parameters: { respondWith: "json", responseBody: '={{ JSON.stringify({ ok: false, status: "rejected", message: "Bad action key" }) }}', options: { responseCode: 401 } } },
  ];
  const connections = {
    [`${name} (webhook)`]: { main: [[{ node: `Check action key (${name})`, type: "main", index: 0 }]] },
    [`Check action key (${name})`]: { main: [[{ node: `Authorised? (${name})`, type: "main", index: 0 }]] },
    [`Authorised? (${name})`]: { main: [[{ node: codeName, type: "main", index: 0 }], [{ node: `Reply 401 (${name})`, type: "main", index: 0 }]] },
    [codeName]: { main: [[{ node: `Reply (${name})`, type: "main", index: 0 }]] },
  };
  return { nodes, connections };
}

const wbView = keyedEndpoint("a1b2c3d4-0005", 0, { name: "View", path: "prodtus/workbench-v1/view", webhookId: "6a0f8a52-3d0b-4c39-9c1e-0d7a1b2c3e04", codeName: "Load view", codeFile: "workbench-view.js" });
const wbAction = keyedEndpoint("a1b2c3d4-0006", 400, { name: "Action", path: "prodtus/workbench-v1/action", webhookId: "6a0f8a52-3d0b-4c39-9c1e-0d7a1b2c3e05", codeName: "Run action", codeFile: "workbench-action.js" });
const workbench = {
  id: IDS.workbench_api_v1,
  name: "workbench_api_v1",
  active: false,
  nodes: [...wbView.nodes, ...wbAction.nodes],
  connections: { ...wbView.connections, ...wbAction.connections },
  settings: settings(),
  meta: { prodtus: { workflow_key: "workbench_api_v1", version: "1.0.0" } },
  tags: [],
  pinData: {},
};

const icpScoring = {
  id: IDS.icp_scoring_v1,
  name: "icp_scoring_v1",
  active: false,
  nodes: [
    { id: "a1b2c3d4-0007-4000-8000-000000000001", name: "Every hour", type: "n8n-nodes-base.scheduleTrigger", typeVersion: 1.2, position: [0, 0], parameters: { rule: { interval: [{ field: "hours", hoursInterval: 1 }] } } },
    { id: "a1b2c3d4-0007-4000-8000-000000000002", name: "Run now (manual)", type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: [0, 200], parameters: {} },
    codeNode("a1b2c3d4-0007-4000-8000-000000000003", "Score accounts", "icp-scoring.js", [280, 100]),
  ],
  connections: {
    "Every hour": { main: [[{ node: "Score accounts", type: "main", index: 0 }]] },
    "Run now (manual)": { main: [[{ node: "Score accounts", type: "main", index: 0 }]] },
  },
  settings: settings(),
  meta: { prodtus: { workflow_key: "icp_scoring_v1", version: "1.0.0" } },
  tags: [],
  pinData: {},
};

const providerEvents = {
  id: IDS.provider_event_ingestion_v1,
  name: "provider_event_ingestion_v1",
  active: false,
  nodes: [
    { id: "a1b2c3d4-0008-4000-8000-000000000001", name: "Provider events (webhook)", type: "n8n-nodes-base.webhook", typeVersion: 2.3, position: [0, 0], webhookId: "6a0f8a52-3d0b-4c39-9c1e-0d7a1b2c3e06", parameters: { httpMethod: "POST", path: "prodtus/provider-events-v1", responseMode: "responseNode", options: {} } },
    codeNode("a1b2c3d4-0008-4000-8000-000000000002", "Store provider events", "provider-events.js", [260, 0]),
    { id: "a1b2c3d4-0008-4000-8000-000000000003", name: "Reply to provider", type: "n8n-nodes-base.respondToWebhook", typeVersion: 1.5, position: [520, 0], parameters: { respondWith: "json", responseBody: "={{ JSON.stringify($json.body) }}", options: { responseCode: "={{ $json.status }}" } } },
  ],
  connections: {
    "Provider events (webhook)": { main: [[{ node: "Store provider events", type: "main", index: 0 }]] },
    "Store provider events": { main: [[{ node: "Reply to provider", type: "main", index: 0 }]] },
  },
  settings: settings(),
  meta: { prodtus: { workflow_key: "provider_event_ingestion_v1", version: "1.0.0" } },
  tags: [],
  pinData: {},
};

const boomerangEnrich = {
  id: IDS.boomerang_enrichment_v1,
  name: "boomerang_enrichment_v1",
  active: false,
  nodes: [
    { id: "a1b2c3d4-0009-4000-8000-000000000001", name: "Every 5 minutes", type: "n8n-nodes-base.scheduleTrigger", typeVersion: 1.2, position: [0, 0], parameters: { rule: { interval: [{ field: "minutes", minutesInterval: 5 }] } } },
    { id: "a1b2c3d4-0009-4000-8000-000000000002", name: "Run now (manual)", type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: [0, 200], parameters: {} },
    {
      id: "a1b2c3d4-0009-4000-8000-000000000003", name: "Enrich X3 companies through Boomerang", type: "n8n-nodes-base.code", typeVersion: 2, position: [280, 100],
      parameters: { mode: "runOnceForAllItems", language: "javaScript", jsCode: code("boomerang-enrich.js").replace("/*__BUNDLE__*/", () => bundleModule("boomerangEnrich", "runBoomerangEnrichment")) },
    },
  ],
  connections: {
    "Every 5 minutes": { main: [[{ node: "Enrich X3 companies through Boomerang", type: "main", index: 0 }]] },
    "Run now (manual)": { main: [[{ node: "Enrich X3 companies through Boomerang", type: "main", index: 0 }]] },
  },
  settings: settings({ executionTimeout: 280 }),
  meta: { prodtus: { workflow_key: "boomerang_enrichment_v1", version: "1.0.0" } },
  tags: [],
  pinData: {},
};

/** A schedule plus a manual start into one bundled Code node. */
const bundledJob = ({ key, prefix, every, interval, title, file, module, fn }) => {
  const id = (i) => `${prefix}-4000-8000-${String(i).padStart(12, "0")}`;
  return {
    id: IDS[key], name: key, active: false,
    nodes: [
      { id: id(1), name: every, type: "n8n-nodes-base.scheduleTrigger", typeVersion: 1.2, position: [0, 0], parameters: { rule: { interval: [interval] } } },
      { id: id(2), name: "Run now (manual)", type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: [0, 200], parameters: {} },
      { id: id(3), name: title, type: "n8n-nodes-base.code", typeVersion: 2, position: [280, 100], parameters: { mode: "runOnceForAllItems", language: "javaScript", jsCode: code(file).replace("/*__BUNDLE__*/", () => bundleModule(module, fn)) } },
    ],
    connections: Object.fromEntries([every, "Run now (manual)"].map((n) => [n, { main: [[{ node: title, type: "main", index: 0 }]] }])),
    settings: settings({ executionTimeout: 280 }),
    meta: { prodtus: { workflow_key: key, version: "1.0.0" } },
    tags: [], pinData: {},
  };
};
const gtmFlow = bundledJob({ key: "gtm_flow_v1", prefix: "a1b2c3d4-0010", every: "Every 10 minutes", interval: { field: "minutes", minutesInterval: 10 }, title: "Move companies and people through the flow", file: "gtm-flow.js", module: "gtmFlow", fn: "runGtmFlow" });
const gtmFinder = bundledJob({ key: "gtm_signal_finder_v1", prefix: "a1b2c3d4-0011", every: "Every 6 hours", interval: { field: "hours", hoursInterval: 6 }, title: "Find new signals in free news feeds", file: "gtm-signal-finder.js", module: "gtmSignalFinder", fn: "runGtmSignalFinder" });

for (const wf of [intake, reconcile, errorHandler, opengtmSync, workbench, icpScoring, providerEvents, boomerangEnrich, gtmFlow, gtmFinder]) {
  const file = path.join(out, `${wf.name}.json`);
  writeFileSync(file, JSON.stringify(wf, null, 2) + "\n");
  console.log("wrote", path.relative(root, file));
}
