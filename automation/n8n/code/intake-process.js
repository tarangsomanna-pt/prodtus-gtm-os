// gsheets_intake_v1 · step 3: match/create in Twenty with the field policy, record provenance and
// the outcome in the Prodtus State sheet, and write the result back onto the intake row.
const core = require('@prodtus/core');

const j = $input.first().json;
const deps = core.depsFrom($env);
const outcome = await core.processEvent(
  deps,
  j.envelope,
  { receiptRow: j.receiptRow },
  { correlationId: j.correlationId, executionId: $execution.id },
);
if (outcome.status === 'failed') {
  // The receipt is already marked failed; failing the execution makes it visible and lets
  // reconciliation retry it. Message carries no personal data.
  throw new Error(`${outcome.errorCode}: intake failed (correlation ${j.correlationId})`);
}
return [{
  json: {
    correlationId: j.correlationId,
    status: outcome.status,
    outcome: outcome.outcome,
    companyId: outcome.companyId || null,
    personId: outcome.personId || null,
    companyUrl: outcome.companyUrl || null,
    conflicts: outcome.conflicts.length,
  },
}];
