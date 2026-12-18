// gsheets_intake_v1 · step 1+2: verify the signed request, then claim the idempotency key.
// Nothing outside n8n is touched until the signature, timestamp, schema and allowlist pass.
const core = require('@prodtus/core');

const item = $input.first();
const headers = core.lowerHeaders(item.json.headers);
let rawBody;
try {
  rawBody = item.binary && item.binary.data
    ? (await this.helpers.getBinaryDataBuffer(0, 'data')).toString('utf8')
    : undefined;
} catch (e) {
  rawBody = undefined;
}
if (rawBody === undefined) {
  return [{ json: { proceed: false, reply: { status: 400, body: { status: 'rejected', reason: 'raw_body_unavailable' } } } }];
}

const v = core.verifyRequest({
  headers,
  rawBody,
  env: core.intakeEnvFrom($env),
  nowSeconds: Math.floor(Date.now() / 1000),
});
if (!v.ok) return [{ json: { proceed: false, reply: v.reply } }];

try {
  const deps = core.depsFrom($env);
  const claim = await core.claimEvent(deps.store, v.envelope, { correlationId: v.correlationId, executionId: $execution.id });
  return [{
    json: {
      proceed: claim.kind === 'owner',
      reply: claim.reply,
      envelope: v.envelope,
      correlationId: v.correlationId,
      receiptRow: claim.receiptRow,
    },
  }];
} catch (e) {
  // The receipt could not be stored, so nothing may happen. 503 tells Apps Script to retry.
  return [{
    json: {
      proceed: false,
      reply: { status: 503, body: { status: 'rejected', reason: 'state_store_unavailable', correlation_id: v.correlationId } },
      error: String(e && e.message || e).slice(0, 300),
    },
  }];
}
