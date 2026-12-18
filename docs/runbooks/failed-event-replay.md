# Failed events and safe replay

Where to look
- Intake row: `delivery_status` (relay) and `sync_status` / `sync_message` (processing).
- `Integration_Log` tab in the intake spreadsheet: every delivery attempt.
- Prodtus State → `event_receipts` (one row per delivery), `workflow_runs`, `review_queue`, `conflicts`.
- n8n → Executions (failed executions keep their data; successful ones do not).

| Symptom | Meaning | Action |
|---|---|---|
| delivery_status "Failed after 6 attempts" | n8n unreachable or returning 5xx | Fix n8n/network, then Prodtus → Retry failed deliveries |
| delivery_status "Rejected: bad_signature" | Secrets differ | Make Script property and `.env` match, restart n8n, Retry |
| delivery_status "Rejected: sheet_not_allowlisted" | Tab not in `PRODTUS_ALLOWED_SHEETS` | Add `spreadsheetId:sheetId`, restart n8n |
| sync_status `failed` | Accepted, then Twenty/Sheets failed | Nothing: reconciliation retries every 15 minutes. Or POST the reconcile run webhook |
| sync_status `dead_letter` | 5 failed attempts for this content | Fix the cause (see `event_receipts.error_code`), then edit the row (new content → new key) or delete the dead_letter receipt row and run reconcile |
| sync_status `needs_review` | Missing domain or duplicate candidates | Resolve in `review_queue`, fix the row, re-tick `ready_to_sync` |

Replay is always safe: a key that already succeeded is answered as `duplicate` and causes no writes.

Manual reconcile run:
```bash
curl -X POST -H "x-prodtus-action-key: $PRODTUS_ACTION_KEY" https://<n8n>/webhook/prodtus/gsheets-reconcile-v1/run
```
