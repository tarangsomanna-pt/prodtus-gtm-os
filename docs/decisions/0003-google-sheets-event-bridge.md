# 0003 — Google Sheets as the integration database, and the Sheets event bridge

Date: 2026-12-18 · Status: accepted (Tarang: "use gsheets as database now as data won't be heavy";
confirmed scope "Sheets for integration state only")

## Decision
A dedicated **Prodtus State** spreadsheet replaces the auxiliary Postgres. Tabs and columns are
defined in `packages/core/src/state.ts` and created by `scripts/setup-sheets.mjs`. Only n8n's
service account writes to it; operators have view access.

Idempotency without transactions: **claim by append, first writer wins** (packages/core/src/idempotency.ts).
Each execution appends a receipt with a random claim token, reads all receipts for the key, and
proceeds only if its receipt is the earliest live one. Twenty is checked before every create as a
second guard.

## Limits and exit criteria
- Sheets API quota: 60 reads + 60 writes per minute per user; one intake event costs ~6–10 calls.
  Comfortable for tens of rows per hour; not for bulk imports of thousands.
- Reads scan whole tabs. Move `event_receipts`, `workflow_runs` and `audit_log` to Postgres when a tab
  passes ~50k rows, sustained load passes ~5 events/minute, or transactional guarantees are needed.
  Only `StateStore` (state.ts) changes.

## Event bridge
Apps Script sends a signed (HMAC-SHA256 over `timestamp.body`), schema-versioned envelope per row
when an operator ticks `ready_to_sync` or uses the Prodtus menu. Edits by scripts, the API, imports
and formulas do not fire edit triggers; `gsheets_reconcile_v1` (every 15 minutes) re-delivers ready
rows with the same idempotency key, so the two paths never double-process a row.
