// workbench_api_v1 (action): allowlisted operator actions. Body: {request_id, actor, action, entity_ref, payload}.
// Idempotent on request_id; reports success only after reading the change back (see @prodtus/core workbench.ts).
const core = require('@prodtus/core');
const body = $('Action (webhook)').first().json.body || {};
const deps = core.depsFrom($env);
const runCtx = (r) => ({ executionId: $execution.id, trigger: 'workbench', correlationId: r.requestId });
const runners = {
  gsheets_reconcile_v1: (r) => core.runReconcile($env, runCtx(r)),
  icp_scoring_v1: (r) => core.runIcpScoring($env, runCtx(r)),
};
if (core.openGtmConfigured($env)) runners.opengtm_prospect_sync_v1 = (r) => core.runOpenGtmSync($env, runCtx(r));
return [{ json: await core.workbenchAction(deps, body, { runners, icpRules: core.icpRulesFrom($env.ICP_RULES_JSON), outbound: core.outboundFrom($env) }) }];
