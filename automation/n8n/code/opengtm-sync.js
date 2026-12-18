// opengtm_prospect_sync_v1: pull approved rows from the configured OpenGTM workbooks and upsert them
// into Twenty. Keys are per row content, so re-runs never duplicate; logic lives in @prodtus/core.
const core = require('@prodtus/core');
return [{ json: await core.runOpenGtmSync($env, { executionId: $execution.id, trigger: 'schedule' }) }];
