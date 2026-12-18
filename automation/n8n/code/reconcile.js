// gsheets_reconcile_v1: re-deliver ready rows that the Apps Script path missed. Uses the same
// idempotency keys as the webhook, so it never duplicates a webhook outcome.
const core = require('@prodtus/core');
return [{ json: await core.runReconcile($env, { executionId: $execution.id, trigger: 'schedule' }) }];
