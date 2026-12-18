# Data flow: Sheets → Apps Script → n8n → Twenty

```text
Operator      Intake sheet + Apps Script          n8n gsheets_intake_v1              State sheet          Twenty
  │ tick ready_to_sync / menu
  │──────────────▶ assign prodtus_record_id (UUID) if empty
  │               canonical data → content_hash
  │               key = spreadsheet:sheet:record:hash16
  │               append to Integration_Log (queued)
  │               POST + X-Prodtus-Timestamp/Signature ─▶ verify size, ts ±300s, HMAC,
  │                                                       schema, allowlist, hash, key
  │                                                       append receipt (processing) ──────▶│
  │                                                       read receipts for key ◀────────────│
  │                                                       earliest live receipt? 
  │               ◀── 202 accepted | 200 duplicate ────── reply
  │               log delivered; delivery_status
  │                                                       (owner only) normalise
  │                                                       identity_map lookup ◀─────────────▶│
  │                                                       find company by domain ─────────────────────────▶│
  │                                                       create or field-policy update ──────────────────▶│
  │                                                       find/create person by email ────────────────────▶│
  │                                                       identity_map, conflicts, review ─▶│
  │                                                       receipt → succeeded/failed/review ▶│
  │                                                       workflow_runs, audit_log ────────▶│
  │◀───────────── sync_status, twenty_company_url written to the row (API write: no trigger)

gsheets_reconcile_v1 (every 15 min, or keyed POST /webhook/prodtus/gsheets-reconcile-v1/run):
  rows with ready_to_sync = TRUE whose current content hash ≠ synced_hash
  → same key → same claim + process. Earlier success: row repaired only. 5 failures: dead_letter.
```

Retries: Apps Script retries 408/429/5xx/network with backoff (max 6 attempts) and shows failures
in `delivery_status`. After n8n has accepted an event, a processing failure marks the receipt
`failed`; the next reconciliation retries it (a failed receipt does not hold the key).
