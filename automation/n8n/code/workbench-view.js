// workbench_api_v1 (view): read-only data for the Appsmith workbench. Body: {view, params}.
const core = require('@prodtus/core');
const body = $('View (webhook)').first().json.body || {};
const deps = core.depsFrom($env);
const ctx = { openGtmConfigured: core.openGtmConfigured($env), intakeSheetsConfigured: core.intakeSheetsFrom($env).length > 0, outbound: core.outboundFrom($env) };
try {
  return [{ json: await core.workbenchView(deps, body, ctx) }];
} catch (e) {
  // Shown in the workbench as an error state; details stay in n8n.
  return [{ json: { ok: false, error: 'unavailable', message: 'Could not load this view: ' + String(e.message).slice(0, 200) } }];
}
