// opengtm_prospect_sync_v1: pull approved rows from the configured OpenGTM workbooks and upsert them
// into Twenty. Keys are per row content, so re-runs never duplicate; logic lives in @prodtus/core.
const core = require('@prodtus/core');
const { randomUUID } = require('crypto');

const deps = core.depsFrom($env);
const { client, workbooks } = core.openGtmFrom($env);
if (!workbooks.length) return [{ json: { note: 'No workbooks configured in OPENGTM_SYNC_WORKBOOKS' } }];

const started = new Date();
const results = await core.syncOpenGtm(deps, client, workbooks, { executionId: $execution.id, maxRows: 40 });
const failed = results.filter((r) => r.status === 'failed').length;
const finished = new Date();
await deps.store.append('workflow_runs', {
  run_id: randomUUID(), workflow_key: core.OPENGTM_WORKFLOW_KEY, workflow_version: '1.0.0', trigger_source: 'schedule',
  entity_ref: workbooks.map((w) => w.workbookId).join(','), status: failed ? 'failed' : 'succeeded',
  started_at: started.toISOString(), finished_at: finished.toISOString(), duration_ms: finished - started,
  correlation_id: '', n8n_execution_id: $execution.id,
  error_summary: failed ? `${failed} row(s) failed; see event_receipts` : '',
});
const count = (action) => results.filter((r) => r.action === action).length;
return [{
  json: {
    processed: count('processed'), already_synced: count('already_synced'), not_approved: count('skipped_not_approved'),
    duplicate: count('duplicate'), dead_letter: count('dead_letter'), failed,
    results: results.map((r) => ({ workbook: r.workbookId, row: r.rowId, action: r.action, status: r.status || null })),
  },
}];
