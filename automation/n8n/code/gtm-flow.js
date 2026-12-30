// gtm_flow_v1: signals, companies, people, enrolments and tasks (ADR 0015). It never sends an email and never
// starts a Boomerang sequence. Logic: packages/core/src/gtmFlow.ts, bundled by scripts/build-workflows.mjs.
const SETTINGS = {
  // Who gets tasks when a campaign has no "Tasks go to" (X3 workspace member id).
  defaultOwnerId: $env.PRODTUS_DEFAULT_TASK_OWNER || 'f21f2b40-f7d5-45dc-bf6e-c1cdc673097d',
  sender: '',
  // Days a signal stays useful. Its weight falls to half by the last day, then to zero.
  shelfLife: { HIRING: 45, FUNDING: 180, YC_BATCH: 180, LAUNCH: 60, EXPANSION: 90, NEW_LEADER: 90, OTHER: 30 },
  minFit: 6, // fit score out of 10; companies without one need minIcp
  minIcp: 50,
  peoplePerCompany: 2,
  contactChecksPerRun: 6,
  restDays: 90, // before the same person can be enrolled again
  maxWrites: 120,
  paceMs: 650, // X3 allows 100 requests a minute for all workflows together
  budgetMs: 220000,
};
const core = require('@prodtus/core');
/*__BUNDLE__*/
const boomerang = $env.OPENGTM_URL ? { baseUrl: $env.OPENGTM_URL, username: $env.OPENGTM_USERNAME, password: $env.OPENGTM_PASSWORD, workspaceId: $env.OPENGTM_WORKSPACE_ID || undefined } : undefined;
return [{ json: await lib.runGtmFlow(core.depsFrom($env), boomerang, { ...SETTINGS, executionId: $execution.id }) }];
