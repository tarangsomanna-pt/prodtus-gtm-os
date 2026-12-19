// icp_scoring_v1: score every account against the versioned ICP rules (ICP_RULES_JSON or built-in default, icp-v2),
// append changed scores to the State sheet and write them to Twenty. Logic lives in @prodtus/core.
const core = require('@prodtus/core');
return [{ json: await core.runIcpScoring($env, { executionId: $execution.id, trigger: 'schedule' }) }];
