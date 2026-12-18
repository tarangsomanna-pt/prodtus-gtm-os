import type { SheetsClient, Row } from "./sheets";

/**
 * The Prodtus State spreadsheet: the integration database (ADR 0003).
 * Only n8n's service account writes here. Column lists are the contract; scripts/setup-sheets.mjs
 * creates tabs and header rows from this file, and readers map by header name.
 */
export const STATE_SCHEMA_VERSION = "5";

export const STATE_TABS = {
  event_receipts: [
    "event_id", "idempotency_key", "claim_token", "event_type", "source_system", "source_ref",
    "content_hash", "received_at", "status", "attempts", "correlation_id", "n8n_execution_id",
    "outcome", "twenty_company_id", "twenty_person_id", "error_code", "error_summary", "finished_at",
    // v3: company name and domain, so the workbench can list prospects without another lookup.
    "subject",
  ],
  identity_map: [
    "source_system", "source_object_type", "source_record_id", "canonical_object_type",
    "canonical_record_id", "match_rule", "created_at", "last_seen_at",
  ],
  workflow_runs: [
    "run_id", "workflow_key", "workflow_version", "trigger_source", "entity_ref", "status",
    "started_at", "finished_at", "duration_ms", "correlation_id", "n8n_execution_id", "error_summary",
  ],
  review_queue: [
    "review_id", "created_at", "reason", "entity_type", "source_ref", "details", "candidate_ids",
    "status", "resolved_by", "resolved_at", "correlation_id",
  ],
  conflicts: [
    "conflict_id", "created_at", "entity_type", "canonical_record_id", "field", "current_value",
    "proposed_value", "proposed_source", "status", "correlation_id",
  ],
  field_provenance: [
    "entity_type", "canonical_record_id", "field", "source_system", "source_ref", "observed_at", "written_at", "correlation_id",
  ],
  // v3: buying signals from OpenGTM (Phase 5), deduplicated by dedupe_key.
  signals: [
    "signal_id", "dedupe_key", "observed_at", "company_id", "company_name", "domain", "category", "title",
    "source_url", "confidence", "source_system", "source_ref", "status", "created_at", "correlation_id",
  ],
  // v3: deterministic ICP scores with their reasons and rule version (Phase 5). Latest row per company wins.
  icp_scores: [
    "company_id", "domain", "score", "band", "rule_version", "disqualified", "reasons", "input_hash", "scored_at", "correlation_id",
  ],
  // v4: do-not-contact list (Phase 5/6). Suppression overrides ICP and blocks every send.
  suppression: [
    "suppression_id", "kind", "value", "reason", "source", "status", "created_at", "created_by", "lifted_at", "lifted_by", "correlation_id",
  ],
  // v5: outbound (Phase 6). A brief is the evidence pack a draft was written from.
  briefs: ["brief_id", "created_at", "created_by", "company_id", "person_id", "content", "correlation_id"],
  // One row per message. Status machine in outbound.ts; approval is bound to content_hash.
  outreach: [
    "outreach_id", "created_at", "created_by", "company_id", "company_name", "domain", "person_id", "contact_name", "email",
    "subject", "body", "origin", "brief_id", "status", "content_hash", "approved_hash", "approved_by", "approved_at",
    "decision_note", "sent_at", "provider", "provider_message_id", "last_event", "last_event_at", "updated_at", "updated_by", "correlation_id",
  ],
  // Send claims: first writer wins, and a claim that never finished is never retried automatically.
  outbound_sends: ["idempotency_key", "claim_token", "outreach_id", "status", "claimed_at", "finished_at", "provider_message_id", "error"],
  // Provider webhook events, deduplicated by dedupe_key.
  outbound_events: ["dedupe_key", "provider", "outreach_id", "provider_message_id", "email_hash", "event", "outcome", "occurred_at", "received_at", "reason"],
  audit_log: ["ts", "actor", "action", "entity_type", "entity_ref", "outcome", "correlation_id", "details"],
  config: ["key", "value", "description"],
} as const;

export type StateTab = keyof typeof STATE_TABS;

/** Columns of the operator-facing intake tab. The Apps Script relay and reconciliation share this. */
export const INTAKE_COLUMNS = [
  "prodtus_record_id", "company_name", "website", "contact_name", "contact_email", "contact_title",
  "source_note", "ready_to_sync", "delivery_status", "sync_status", "sync_message",
  "twenty_company_id", "twenty_company_url", "last_event_id", "synced_hash", "synced_at",
] as const;

export class StateStore {
  constructor(
    private readonly sheets: SheetsClient,
    readonly spreadsheetId: string,
  ) {}

  append(tab: StateTab, obj: Record<string, unknown>): Promise<number> {
    return this.sheets.appendRow(this.spreadsheetId, tab, obj);
  }

  update(tab: StateTab, rowNumber: number, patch: Record<string, unknown>): Promise<void> {
    return this.sheets.updateRow(this.spreadsheetId, tab, rowNumber, patch);
  }

  async find(tab: StateTab, column: string, value: string): Promise<Row[]> {
    const rows = await this.sheets.readRows(this.spreadsheetId, tab);
    return rows.filter((r) => r[column] === value);
  }

  async all(tab: StateTab): Promise<Row[]> {
    return this.sheets.readRows(this.spreadsheetId, tab);
  }

  /** Several tabs in one read. */
  tabs<T extends StateTab>(tabs: readonly T[]): Promise<Record<T, Row[]>> {
    return this.sheets.readTabs(this.spreadsheetId, tabs);
  }

  /** True when the live header has the column (columns added in a newer schema may be missing). */
  async hasColumn(tab: StateTab, column: string): Promise<boolean> {
    return (await this.sheets.header(this.spreadsheetId, tab)).includes(column);
  }
}
