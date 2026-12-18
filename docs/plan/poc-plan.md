# Prodtus GTM OS — POC implementation plan (for review)

Status: draft for Tarang's review, 2026-12-18. Companion: [repository-audit.md](../architecture/repository-audit.md).

Two changes from the master spec, at your request:
1. **Google Sheets is the database** for now (light data volume).
2. **The Prodtus design system** is used for all UI.

## 0. Decisions I need from you

| # | Question | My working assumption |
|---|---|---|
| D1 | Does Sheets replace only the integration database, or Twenty too? | **Only the integration database.** Twenty stays the CRM system of record; a "Prodtus State" spreadsheet replaces the auxiliary Postgres (receipts, idempotency, identity map, approvals, run log, audit, signals queue, ICP rules). |
| D2 | Where is the Prodtus design system? | Not found in project files or Drive. Needed before Phase 4 (UI). Phases 1–3 don't depend on it. |
| D3 | Bricks or OpenGTM? | **Decided 2026-12-18: OpenGTM replaces Bricks** for discovery, enrichment and signals (see §1a). |
| D4 | Where to host the code? | A new private repo `prodtus-gtm-os` in your GitHub account. I'll create it only once you say so. |
| D5 | Where does it run? | Local Docker Compose first; a single small VM later. |
| D6 | First email provider (Phase 6)? | Defer; Brevo is a good free-tier default. |

## 1. Architecture

```text
        Operators (browser)
              │  Appsmith login (CE: email/password or Google OAuth)
              ▼
     ┌──────────────────┐   allowlisted webhooks + per-action key   ┌──────────────────┐
     │ Appsmith CE      │──────────────────────────────────────────▶│ n8n              │
     │ Prodtus-themed   │◀── reads: Sheets datasource, n8n exec API │ workflows        │
     └───────┬──────────┘                                           └──┬─────┬─────┬───┘
             │ REST (read-mostly)                                      │     │     │
             ▼                                                         │     │     │
     ┌──────────────────┐◀──────── REST/GraphQL upserts ───────────────┘     │     │
     │ Twenty CRM       │  (system of record: companies, people, deals)      │     │
     └──────────────────┘                                                    │     │
                                                                             ▼     │
┌──────────────────────┐  signed POST  ┌───────────┐   ┌──────────────────────────┐│
│ Intake spreadsheet   │──────────────▶│ n8n       │──▶│ Prodtus State spreadsheet││
│ (Manual intake tab)  │ Apps Script   │ webhook   │   │ (the "database")         ││
└──────────────────────┘ relay         └───────────┘   └──────────────────────────┘│
                                                                                   ▼
                                       ┌───────────────────────────────────────────────┐
                                       │ OpenGTM (own Postgres/Redis): workbooks,      │
                                       │ enrichment, signals; REST + ingest + MCP      │
                                       └───────────────────────────────────────────────┘
MCP: Twenty's native MCP with a restricted-role key, for assistant lookups only.
```

Two spreadsheets, deliberately separate:
- **Intake spreadsheet** — operators type here; Apps Script relay is bound to it. Operator-editable.
- **Prodtus State spreadsheet** — written only by n8n's service account; Appsmith reads it. Operators get view-only access. This is the integration database.

## 1a. OpenGTM in place of Bricks
OpenGTM (AGPL-3.0, run unmodified, v4.1.0 at `d65322e`) owns discovery, enrichment, scoring inputs and signals. What we use:
- **REST API** (`/api/workbooks`, `/api/signals`, `/api/leads`) with a dedicated n8n service user (bearer + refresh token, `X-Workspace-Id`).
- **Ingest API** (`POST /api/v2/workbooks/{id}/rows/ingest`, per-workbook `wbi_` token, `Idempotency-Key`, up to 500 rows, domain dedupe; needs `INGEST_API_ENABLED=1`). n8n can push Sheets intake rows into an OpenGTM workbook for enrichment, passing our idempotency key.
- **Automations** (`AUTOMATIONS_ENABLED=1`): a rule with a `webhook` action and secret header tells n8n when a row is approved or a signal fires. Its built-in `push_crm` supports HubSpot/Salesforce/Attio but **not Twenty**, so n8n does the Twenty write (`opengtm_prospect_sync_v1`) with our field policy.
- **MCP server** with a `leads:read`-only token for assistants.
- Not used in the POC: OpenGTM's own outreach/sequencer (outbound stays on the n8n approval path in Phase 6), its CRM push, and the native desktop app.
- Its Postgres/Redis are OpenGTM's internal stores, not ours; we never read them directly.
- Endpoint and flag names come from the repo docs at that commit; Phase 1 verifies them against the running pinned image.

## 2. Sequence: Sheets → Apps Script → n8n → Twenty

```text
Operator      Intake Sheet/GAS           n8n gsheets_intake_v1          State Sheet          Twenty
   │ fills row, ticks ready_to_sync / menu "Send selected rows"
   │──────────────▶│ assign prodtus_record_id if empty (UUID)
   │               │ build envelope, idempotency_key = sheetId:recordId:rowVersion
   │               │ sign HMAC(ts + "." + body), POST ───────────▶│
   │               │                         │ verify size, ts ±5m, HMAC, allowlist, schema
   │               │                         │ append receipt(event_id, key, exec_id) ─▶│
   │               │                         │ read receipts for key ◀──────────────────│
   │               │                         │ first row wins? else return "duplicate"
   │               │◀──── 202 {event_id, correlation_id, status:"accepted"}
   │               │ log "accepted" in Integration_Log tab
   │               │                         │ normalise domain/email
   │               │                         │ identity map lookup ◀───────────────────▶│
   │               │                         │ search company by domain ───────────────────────────▶│
   │               │                         │ create or safe-update (field policy) ───────────────▶│
   │               │                         │ write identity map + outcome + provenance ▶│
   │               │                         │ update receipt status = succeeded ───────▶│
   │               │ (Appsmith / sheet status column read outcome from State sheet)
Reconcile (every 15 min): rows with ready_to_sync=TRUE and no succeeded receipt → same key, same pipeline.
```

## 3. Google Sheets as the database

### 3.1 Tabs in the Prodtus State spreadsheet

| Tab | Purpose | Key columns |
|---|---|---|
| `event_receipts` | Idempotency + inbound event log | event_id, idempotency_key, source, received_at, payload_hash, status, correlation_id, n8n_execution_id, error_code, attempts |
| `identity_map` | External ↔ canonical IDs | source_system, source_object_type, source_record_id, canonical_object_type, canonical_record_id (Twenty id), match_rule, created_at, last_seen_at |
| `workflow_runs` | Workflow Centre data | run_id, workflow_key, trigger_source, actor, entity_ref, status, started_at, finished_at, correlation_id, n8n_execution_id, error_summary |
| `workflow_catalogue` | Server-side allowlist | workflow_key, description, owner, enabled, webhook_path, input_schema_json, version |
| `approvals` | Approval state machine | approval_id, action_type, entity_ref, payload_ref, requested_by, reviewer, status, decided_at, reason |
| `field_provenance` | Field-level source/confidence | entity_ref, field, value_hash, source, source_url, confidence, observed_at, verified_at |
| `conflicts` / `duplicate_candidates` | Review queues | entity refs, field, current vs proposed, reason, status |
| `signals` | Signals inbox (until/unless moved to a Twenty custom object) | signal_id, company_ref, category, summary, source_url, observed_at, ingested_at, confidence, evidence, status, expires_at, dedupe_key |
| `icp_rules` | Versioned scoring rules | rule_version, dimension, rule_json, weight, active |
| `icp_scores` | Score history and reasons | company_ref, rule_version, components_json, total, band, disqualified, reasons, scored_at |
| `connector_health` | Integrations page | connector, status, last_success, last_failure, error_count, mapping_version |
| `audit_log` | Append-only audit | ts, actor, action, entity_ref, outcome, correlation_id |
| `config` | Non-secret settings | key, value |

Rules: append-only where possible; one header row; no formulas in state tabs; column order frozen and versioned (`schema_version` in `config`); every writer goes through one n8n sub-workflow (`state_store_v1`) so the sheet layout lives in one place.

### 3.2 Idempotency without transactions
Sheets has no unique constraints or locks across API calls. Design:
1. **Claim by append, first writer wins.** Append the receipt row, then read all rows with that `idempotency_key`; the lowest row number is the owner. Any other execution marks itself `duplicate` and stops before side effects.
2. **Twenty is the second guard.** Every create is preceded by a search on normalised domain/email and the identity map, so even a lost race updates rather than duplicates.
3. Apps Script uses `LockService` for its own delivery queue.

### 3.3 Limits and when to move off Sheets
- Quota: 60 reads + 60 writes/min per user per project. Each intake event costs ~4–6 Sheets calls, so roughly 10 events/min sustained. Batch bulk submissions.
- Move `event_receipts`/`workflow_runs`/`audit_log` to Postgres when any of: >50k rows in a tab, >5 events/min sustained, or you need real transactional guarantees. Because all access goes through `state_store_v1`, that swap changes one sub-workflow.
- Backups: daily Drive copy of the State spreadsheet by n8n (Phase 7), plus Drive version history.

## 4. Canonical data model (Twenty)
Use standard objects (Company, Person, Opportunity, Task, Note) plus custom fields via the Metadata API, created by a versioned script:
- Company: `domainNormalised`, `icpScore`, `icpBand`, `icpRuleVersion`, `icpReasons`, `lifecycle`, `nextAction`, `nextActionDue`, `lastEnrichedAt`, `prodtusRecordId`, `bricksSourceRef`.
- Person: `emailVerificationStatus`, `suppressionStatus`, `lawfulBasis`, `sourceProvenance`, `prodtusRecordId`.
- Opportunity: standard stage/amount/closeDate/owner + `nextStep`, `lostReason`.
Signals stay in the State sheet for the POC; promote to a Twenty custom object if you want them in CRM views.

## 5. Webhook schemas
Inbound from Apps Script: the spec's envelope v1.0 (`schema_version`, `event_id`, `event_type`, `source{system, spreadsheet_id, sheet_id, sheet_name, row_number}`, `occurred_at`, `actor`, `data{company_name, website, contact_name, contact_email, source_note}`, `idempotency_key`). Headers: `X-Prodtus-Timestamp`, `X-Prodtus-Signature: sha256=<hex>` over `timestamp + "." + rawBody`, `X-Prodtus-Event-Id`. Max body 64 KB. Bulk: `event_type = google_sheets.rows_submitted` with `rows[]` (max 50), per-row outcomes in the response.

Response: `202 {event_id, correlation_id, status: "accepted" | "duplicate" | "rejected", reason?}`. 202 means accepted, not done.

Appsmith → n8n action: `{request_id, actor_id, workflow_key, entity_ref, payload, requested_at}` with header `X-Prodtus-Action-Key`; n8n checks `workflow_key` against `workflow_catalogue`. Schemas live in `packages/contracts` as JSON Schema + Zod, with fixtures.

## 6. Threat model (summary)

| Threat | Control |
|---|---|
| Forged or replayed Sheets events | HMAC-SHA256, ±5 min timestamp, event_id receipt, spreadsheet/sheet allowlist, size limit |
| Secret leakage | Secret in Script Properties and n8n credentials only; never in cells, Git or Appsmith client JS; script editor access restricted |
| OpenGTM exposed or over-privileged | Run behind HTTPS on the private network; complete `/setup` before any public access; dedicated n8n service user (editor role); MCP token with read-only capabilities; per-workbook ingest tokens; verify the automation webhook's secret header in n8n |
| Arbitrary workflow execution from Appsmith | Allowlisted `workflow_key` → webhook path; per-action key held in Appsmith datasource (server-side) |
| Over-privileged service accounts | Sheets service account shared on the two spreadsheets only; Twenty API key with a limited role; separate MCP key without destroy/merge |
| Operators editing the State sheet by hand | View-only for operators; edits only via n8n |
| Bad data overwrites CRM | Field ownership policy; never blank a verified value; conflicts tab for review |
| Outbound without approval / to suppressed contacts | Approval state machine + suppression check in the send workflow itself, not only the UI |
| PII in logs | Log hashes/ids, not payloads; redact emails in error summaries |
| AGPL/SUL drift | No upstream source changes; no n8n editor exposure to non-Prodtus users |

## 7. Prodtus design system in Appsmith
Appsmith can't load an arbitrary CSS framework across the whole app. Plan once you share the design system:
1. Map tokens (primary/secondary colours, neutrals, font, radius, shadow) to an Appsmith **custom app theme**.
2. Build the few components native widgets can't match (KPI tile, status pill, provenance badge, score breakdown) as **Custom widgets** using the design system's CSS/tokens.
3. Keep a `appsmith/theme/` folder with the token mapping so changes are one place.
4. Check contrast and focus states against the design system's accessibility rules.

## 8. Phases and estimates (S ≤ 1 day, M 2–4 days, L 1–2 weeks)

| Phase | Scope | Size | Exit criteria |
|---|---|---|---|
| 1 Foundation | Repo, ADRs, Docker Compose (Twenty, Appsmith, n8n, OpenGTM; ~4 GB RAM for OpenGTM alone), `.env.example`, health checks, pinned versions, State spreadsheet template + service account setup | M | All services start; health script green; no secrets committed |
| 2 Backbone (vertical slice) | Apps Script relay (menu + ready flag, queue, retries, log), `gsheets_intake_v1`, `state_store_v1`, `global_error_handler_v1`, `gsheets_reconcile_v1`, HMAC test vectors | L | One row processed once; duplicate/retry/reconcile cause no duplicate Twenty record |
| 3 CRM + prospect sync | Twenty custom fields script, safe upsert + field policy, `opengtm_prospect_sync_v1` (approved OpenGTM rows → Twenty), duplicate candidates | M | OpenGTM export lands in Twenty with provenance; re-import is safe. **Done 2026-12-18** (ADR 0006); ambiguous matches go to `review_queue` (the duplicate-candidate UI is Phase 4) |
| 4 Appsmith workbench | Prodtus theme, Overview, Prospecting queue, Accounts, Signals, Workflow Centre | L | Daily review + intake journey works without touching sheets by hand. **Done 2026-12-18** (ADR 0007) |
| 5 ICP + signals | Scoring sub-workflow + fixtures, signal ingestion/dedupe, review actions | M | Fixtures pass; disqualifiers work. **Done 2026-12-18** (ADR 0008) |
| 6 Outbound + approvals | Brief, approval state machine, one provider, suppression, event ingestion | L | No send without approval; suppression blocks. **Done 2026-12-18** (ADR 0009) |
| 7 Hardening | Retry/dead-letter tests, backup/restore, runbooks, secret scan | M | Another engineer can deploy and recover. **Done 2026-12-18** (runbooks, backup/restore tested) |

The first demo is the spec's acceptance anchor: a row in the intake sheet becomes one Twenty record, Appsmith shows the outcome and record link, and retry/reconcile do not duplicate it.

## 9. Test plan
- **Unit (Vitest):** HMAC sign/verify with fixed vectors (Apps Script and n8n implementations must agree), domain/email normalisation, identity matching, field update policy, ICP scoring fixtures (high, low, missing, conflicting, disqualified).
- **Integration:** replay fixture events against a local n8n + Twenty: valid, bad signature, stale timestamp, duplicate event_id, same row via webhook and reconcile, missing domain, existing company, blank enrichment value, Twenty 429, OpenGTM down.
- **Apps Script:** pure functions tested locally with clasp + Jest; trigger behaviour on a test spreadsheet with synthetic data.
- **Manual acceptance:** the spec's §13 matrix, recorded in `docs/testing/acceptance.md`.
- **Secret scan:** gitleaks in CI.

## 10. What I will not do without your go-ahead
Create the repository, push code, or set up Google Cloud service accounts and Twenty API keys in your accounts.
