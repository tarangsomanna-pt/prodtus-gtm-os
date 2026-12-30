// boomerang_enrichment_v1: one small step per run (ADR 0014). Logic: packages/core/src/boomerangEnrich.ts,
// bundled below by scripts/build-workflows.mjs so the workflow can be updated without a server deploy.
const SETTINGS = {
  // Add 'LATER_MARKET' here to include US and Europe companies later.
  markets: ['CURRENT_TARGET'],
  writePerRun: 12,
  refreshDays: 7,
  // New funding news waits in Prodtus One > Signals (Keep / Dismiss). Set to false to count it at once.
  holdFundingNews: true,
};
const core = require('@prodtus/core');
/*__BUNDLE__*/
const config = { baseUrl: $env.OPENGTM_URL, username: $env.OPENGTM_USERNAME, password: $env.OPENGTM_PASSWORD, workspaceId: $env.OPENGTM_WORKSPACE_ID || undefined };
return [{ json: await lib.runBoomerangEnrichment(core.depsFrom($env), config, { ...SETTINGS, executionId: $execution.id }) }];
