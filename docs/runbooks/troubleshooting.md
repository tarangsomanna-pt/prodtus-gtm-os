# Troubleshooting

Start with `node scripts/health-check.mjs` and the workbench **Workflow centre** (health, last runs,
records that need a retry). Every run has an n8n execution number; open it in the n8n editor.

| Symptom | Likely cause | Fix |
|---|---|---|
| Intake row stays "queued" in the sheet | Apps Script trigger not installed, or n8n webhook not public | Apps Script → Triggers; `curl -i https://hooks…/webhook/prodtus/gsheets-intake-v1` must answer 401, not 404. Reconciliation picks the row up within 15 minutes anyway |
| Intake rejected `bad_signature` | `PRODTUS_HMAC_SECRET` differs between Apps Script and n8n | Set the same value in both ([credential-rotation.md](credential-rotation.md)) |
| Records "Retrying" or "Stopped" | Twenty down, rate-limited (100 req/min) or a bad API key | Fix the cause, then Workflow centre → Retry; or wait for the next run. Stopped records need the Retry button ([failed-event-replay.md](failed-event-replay.md)) |
| A record "Needs review" | No website, or several Twenty companies share the domain | Fix the data or merge the duplicates in Twenty, then resolve the review item |
| Field conflicts pile up | Enrichment disagrees with what a person typed in Twenty | Keep or apply each from the account page or the queue. By design nothing overwrites CRM values silently |
| OpenGTM sync fails at login | Wrong credentials, or more than 5 logins a minute | Check `OPENGTM_*`; don't run the sync more often than every few minutes |
| ICP band "Not enough data" everywhere | Accounts came only from the intake sheet, or Twenty custom fields missing | Enrich through OpenGTM; run `node scripts/setup-twenty.mjs` and set `TWENTY_CUSTOM_FIELDS_READY=true` |
| ICP run fails "ICP_RULES_JSON is invalid" | A typo in the rules JSON | The error names the field; fix it or clear the variable to use icp-v1 |
| Send button disabled / "Sending is switched off" | `OUTBOUND_SENDING_ENABLED` is not `true`, or no provider | Set the variables in [outbound.md](../integrations/outbound.md), restart n8n |
| Message "Check provider" (`send_unknown`) | Brevo timed out or answered 5xx | Look the recipient up in Brevo's transactional log; press "It was sent" or "It was not sent". Never resend blindly |
| Message "Blocked" | Do-not-contact list, Twenty flag, or the account is disqualified | The note says which. Lift the suppression only if they asked to hear from you |
| No "Delivered" after sending | Brevo webhook missing, wrong URL, or wrong token header | Brevo webhook settings; n8n executions of `provider_event_ingestion_v1` show 401 for a bad token |
| Workbench says "Could not load this view" | n8n down, or the datasource key doesn't match `PRODTUS_ACTION_KEY` | `docker compose ps`; re-enter the key ([appsmith.md](appsmith.md)) |
| n8n execution error mentioning `Error.prototype` or `Cannot assign to read only property` | A library assigning to a frozen error in n8n's sandbox | Use `issuesOf()` and the node:http transport in `packages/core` (see ADR 0004 notes) |
