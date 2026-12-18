import type { SheetsClient, Row } from "./sheets";

/**
 * The Prodtus State spreadsheet: the integration database (ADR 0003).
 * Only n8n's service account writes here. Column lists are the contract; scripts/setup-sheets.mjs
 * creates tabs and header rows from this file, and readers map by header name.
 */
export const STATE_SCHEMA_VERSION = "2";

export const STATE_TABS = {
  event_receipts: [
    "event_id", "idempotency_key", "claim_token", "event_type", "source_system", "source_ref",
    "content_hash", "received_at", "status", "attempts", "correlation_id", "n8n_execution_id",
    "outcome", "twenty_company_id", "twenty_person_id", "error_code", "error_summary", "finished_at",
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
}
