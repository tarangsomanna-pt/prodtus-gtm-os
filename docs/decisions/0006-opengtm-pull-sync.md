# 0006 — OpenGTM → Twenty: n8n pulls approved rows

Status: accepted, 2026-12-18 (Phase 3)

## Context
OpenGTM v4.1.0 replaces Bricks for discovery and enrichment (owner decision, 2026-12-18). It has no
Twenty connector, its automation webhooks refuse private hosts (so it cannot call n8n on the
private network), and it has no REST route for editing a single cell (the UI uses a websocket).

## Decision
- n8n **pulls**: `opengtm_prospect_sync_v1` runs every 10 minutes (plus a keyed "sync now" webhook)
  and reads the workbooks listed in `OPENGTM_SYNC_WORKBOOKS` through `GET /api/workbooks/{id}`,
  logged in as a dedicated OpenGTM user.
- **Approval** is explicit: either a truthy approval column (`workbookId:approved`) or a dedicated
  "Approved for CRM" workbook where every row counts as approved. Unapproved rows are never read
  into Twenty.
- Each row becomes the same `SyncRecord` the Sheets intake uses, so matching (domain/email, never
  name alone), field policy (fill-if-empty, conflicts recorded), review queue and receipts are
  shared code in `packages/core`.
- Idempotency key: `opengtm:{workbook}:{row_id}:{content_hash16}`. An unchanged row is skipped;
  changed enrichment produces a new key and fills only empty fields.
- Enriched values carry provenance (`field_provenance` tab, plus `prodtusSource`,
  `prodtusSourceRef`, `prodtusLastEnrichedAt` on the company when the custom fields exist).
- Nothing is written back to OpenGTM: State sheet receipts are the record of what was synced.

## Consequences
- Up to 10 minutes of latency; acceptable for prospecting. "Sync now" covers the urgent case.
- OpenGTM's login is rate limited (5/min): one login per run.
- Custom fields in Twenty are created by `scripts/setup-twenty.mjs` (metadata API, admin key, once);
  until `TWENTY_CUSTOM_FIELDS_READY=true` only standard fields are written.
