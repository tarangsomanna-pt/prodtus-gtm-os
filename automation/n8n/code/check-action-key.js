// Manual-run webhook guard: only callers holding PRODTUS_ACTION_KEY (Appsmith's server-side
// datasource, an operator's script) may start this workflow. Constant-time comparison.
const { timingSafeEqual } = require('crypto');
const core = require('@prodtus/core');

const expected = String($env.PRODTUS_ACTION_KEY || '');
const given = String(core.lowerHeaders($input.first().json.headers)['x-prodtus-action-key'] || '');
const ok = expected.length >= 32 && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
return [{ json: { authorised: ok } }];
