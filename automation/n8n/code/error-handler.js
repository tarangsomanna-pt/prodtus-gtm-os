// global_error_handler_v1: records any failed Prodtus workflow execution in the State sheet so
// the Workflow Centre shows it. Messages are truncated; payloads are not copied.
const core = require('@prodtus/core');
const { randomUUID } = require('crypto');

const e = $input.first().json;
const now = new Date().toISOString();
const summary = String((e.execution && e.execution.error && e.execution.error.message) || 'unknown error').slice(0, 300);
const row = {
  run_id: randomUUID(),
  workflow_key: (e.workflow && e.workflow.name) || 'unknown',
  workflow_version: '',
  trigger_source: (e.execution && e.execution.mode) || '',
  entity_ref: (e.execution && e.execution.lastNodeExecuted) || '',
  status: 'failed',
  started_at: '',
  finished_at: now,
  duration_ms: '',
  correlation_id: (summary.match(/correlation ([0-9a-f-]{36})/) || [])[1] || '',
  n8n_execution_id: (e.execution && e.execution.id) || '',
  error_summary: summary,
};
if (/intake failed \(correlation /.test(summary)) {
  // Already recorded by the intake workflow itself, with full detail.
  return [{ json: { recorded: false, reason: 'already_recorded', ...row } }];
}
try {
  const deps = core.depsFrom($env);
  await deps.store.append('workflow_runs', row);
  await deps.store.append('audit_log', {
    ts: now, actor: 'n8n', action: 'workflow.failed', entity_type: 'workflow', entity_ref: row.workflow_key,
    outcome: 'failed', correlation_id: row.correlation_id, details: `execution=${row.n8n_execution_id}`,
  });
  return [{ json: { recorded: true, ...row } }];
} catch (err) {
  return [{ json: { recorded: false, reason: String(err && err.message || err).slice(0, 200), ...row } }];
}
