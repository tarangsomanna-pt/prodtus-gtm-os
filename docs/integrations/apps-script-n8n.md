# Apps Script ↔ n8n contract

Endpoint: `POST {N8N_WEBHOOK_URL}webhook/prodtus/gsheets-intake-v1`

Headers
- `Content-Type: application/json`
- `X-Prodtus-Timestamp`: Unix seconds
- `X-Prodtus-Signature`: `sha256=` + hex HMAC-SHA256(secret, `timestamp + "." + rawBody`)
- `X-Prodtus-Event-Id`: same as `event_id` in the body

Body (schema `packages/core/src/envelope.ts`, max 64 KB, unknown fields rejected)
```json
{
  "schema_version": "1.0",
  "event_id": "uuid",
  "event_type": "google_sheets.row_submitted",
  "source": { "system": "google_sheets", "spreadsheet_id": "…", "sheet_id": 0, "sheet_name": "Prospect Intake", "row_number": 2, "record_id": "uuid" },
  "occurred_at": "ISO-8601",
  "actor": { "email": "operator@example.com" },
  "data": { "company_name": "…", "website": "…", "contact_name": "…", "contact_email": "…", "contact_title": "…", "source_note": "…" },
  "content_hash": "sha256 hex of canonical data JSON",
  "idempotency_key": "spreadsheet_id:sheet_id:record_id:first-16-of-content_hash"
}
```
Canonical data JSON: the six fields in that order, trimmed, empty ones omitted.

Replies
| Status | Body `status` | Meaning | Relay action |
|---|---|---|---|
| 202 | accepted | Receipt stored; processing follows | delivered |
| 200 | duplicate | Key already owned or finished | delivered |
| 401 | rejected (`bad_signature`, `stale_timestamp`, `missing_headers`) | — | stop (retry only for `stale_timestamp`) |
| 403 | rejected (`sheet_not_allowlisted`) | — | stop |
| 400/413/422 | rejected | Malformed or invalid | stop |
| 503 | rejected (`state_store_unavailable`) | Nothing happened | retry |

202 never means "synced". The outcome is written to the State sheet and back to the row's
`sync_status` (`synced`, `needs_review`, `failed`, `dead_letter`, `changed_since_sync`).

Supported triggers: ticking `ready_to_sync` (installable on-edit), the Prodtus menu, and
reconciliation. Not detected: edits by other scripts, the Sheets API, imports, formula
recalculation, or edits to data cells of a row that is already ready (reconciliation picks those
up within 15 minutes because the content hash changes).
