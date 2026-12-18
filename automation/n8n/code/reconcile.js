// gsheets_reconcile_v1: re-deliver ready rows that the Apps Script path missed. Uses the same
// idempotency keys as the webhook, so it never duplicates a webhook outcome.
const core = require('@prodtus/core');
const { randomUUID } = require('crypto');

const deps = core.depsFrom($env);
const started = new Date();
const out = [];
let failed = 0;
for (const ref of core.intakeSheetsFrom($env)) {
  const results = await core.reconcileIntakeSheet(deps, ref, { executionId: $execution.id, maxRows: 40 });
  const count = (action) => results.filter((r) => r.action === action).length;
  failed += results.filter((r) => r.status === 'failed').length;
  out.push({
    json: {
      sheet: ref.sheetName,
      processed: count('processed'),
      skipped_synced: count('skipped_synced'),
      repaired_or_duplicate: count('duplicate'),
      dead_letter: count('dead_letter'),
      invalid: count('invalid'),
      results: results.map((r) => ({ row: r.row, action: r.action, status: r.status || null })),
    },
  });
}
const finished = new Date();
await deps.store.append('workflow_runs', {
  run_id: randomUUID(), workflow_key: core.RECONCILE_WORKFLOW_KEY, workflow_version: '1.0.0', trigger_source: 'schedule',
  entity_ref: '', status: failed ? 'failed' : 'succeeded', started_at: started.toISOString(), finished_at: finished.toISOString(),
  duration_ms: finished - started, correlation_id: '', n8n_execution_id: $execution.id,
  error_summary: failed ? `${failed} row(s) failed; see event_receipts` : '',
});
return out.length ? out : [{ json: { note: 'No intake sheets configured in PRODTUS_INTAKE_SHEETS' } }];
