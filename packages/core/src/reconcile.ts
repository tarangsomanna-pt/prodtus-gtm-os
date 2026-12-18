import { randomUUID } from "node:crypto";
import { type EnvelopeV1, SCHEMA_VERSION, parseEnvelope } from "./envelope";
import { INTAKE_FIELDS, contentHash, idempotencyKey } from "./identity";
import { claimEvent, processEvent, type ProcessDeps } from "./intake";
import type { SheetsClient } from "./sheets";

export const RECONCILE_WORKFLOW_KEY = "gsheets_reconcile_v1";
/** After this many failed attempts for one idempotency key, reconciliation stops and dead-letters it. */
export const MAX_ATTEMPTS = 5;

export type IntakeSheetRef = { spreadsheetId: string; sheetId: number; sheetName: string };

export type ReconcileRowResult = {
  row: number;
  recordId: string;
  action: "processed" | "skipped_synced" | "skipped_not_ready" | "duplicate" | "dead_letter" | "invalid" | "assigned_record_id";
  status?: string;
  message?: string;
};

const truthy = (v: string | undefined) => ["true", "yes", "1", "y", "✓", "x"].includes(String(v ?? "").trim().toLowerCase());

/**
 * Scheduled reconciliation (master spec §5.7). Finds rows marked ready_to_sync whose current
 * content has not been synced, and runs them through the same claim + process path as the Apps
 * Script webhook, with the same idempotency key. A row that is synced, or already owned by an
 * in-flight delivery, is left alone.
 */
export async function reconcileIntakeSheet(
  deps: ProcessDeps & { intakeSheets: SheetsClient },
  sheet: IntakeSheetRef,
  ctx: { executionId?: string; now?: () => Date; maxRows?: number },
): Promise<ReconcileRowResult[]> {
  const clock = ctx.now ?? (() => new Date());
  const rows = await deps.intakeSheets.readRows(sheet.spreadsheetId, sheet.sheetName);
  const results: ReconcileRowResult[] = [];
  let processed = 0;

  for (const row of rows) {
    const rowNum = Number(row._row);
    if (!truthy(row.ready_to_sync)) continue;

    let recordId = row.prodtus_record_id;
    if (!recordId) {
      // Writes made through the API do not fire Apps Script edit triggers, so this is safe.
      recordId = randomUUID();
      await deps.intakeSheets.updateRow(sheet.spreadsheetId, sheet.sheetName, rowNum, { prodtus_record_id: recordId });
      results.push({ row: rowNum, recordId, action: "assigned_record_id" });
    }

    const data: Record<string, string> = {};
    for (const f of INTAKE_FIELDS) if (row[f]?.trim()) data[f] = row[f]!.trim();
    const hash = contentHash(data);
    if (row.synced_hash === hash && row.sync_status === "synced") {
      results.push({ row: rowNum, recordId, action: "skipped_synced" });
      continue;
    }
    if (ctx.maxRows !== undefined && processed >= ctx.maxRows) break;

    const key = idempotencyKey({ spreadsheetId: sheet.spreadsheetId, sheetId: sheet.sheetId, recordId, contentHash: hash });
    const prior = await deps.store.find("event_receipts", "idempotency_key", key);
    const done = prior.find((r) => r.status === "succeeded" || r.status === "needs_manual_review" || r.status === "dead_letter");
    if (done) {
      // The outcome exists but the write-back to the row was lost: repair the row, nothing else.
      const status = done.status === "succeeded" ? "synced" : done.status === "needs_manual_review" ? "needs_review" : "dead_letter";
      if (row.sync_status !== status) {
        await deps.intakeSheets.updateRow(sheet.spreadsheetId, sheet.sheetName, rowNum, {
          sync_status: status,
          sync_message: `Recovered from earlier outcome (${done.outcome || done.status}).`,
          ...(done.twenty_company_id ? { twenty_company_id: done.twenty_company_id, twenty_company_url: `${deps.twentyPublicUrl.replace(/\/$/, "")}/object/company/${done.twenty_company_id}` } : {}),
          ...(done.status === "succeeded" ? { synced_hash: hash } : {}),
          last_event_id: done.event_id ?? "",
        });
      }
      results.push({ row: rowNum, recordId, action: "duplicate", status: done.status });
      continue;
    }
    const failures = prior.filter((r) => r.status === "failed").length;
    if (failures >= MAX_ATTEMPTS) {
      const last = prior.filter((r) => r.status === "failed").pop()!;
      await deps.store.update("event_receipts", Number(last._row), { status: "dead_letter" });
      await deps.intakeSheets.updateRow(sheet.spreadsheetId, sheet.sheetName, rowNum, {
        sync_status: "dead_letter",
        sync_message: `Stopped after ${failures} failed attempts. Fix the cause, then edit the row or use Prodtus > Retry.`,
      });
      results.push({ row: rowNum, recordId, action: "dead_letter" });
      continue;
    }

    const candidate = {
      schema_version: SCHEMA_VERSION,
      event_id: randomUUID(),
      event_type: "google_sheets.row_reconciled",
      source: { system: "google_sheets", spreadsheet_id: sheet.spreadsheetId, sheet_id: sheet.sheetId, sheet_name: sheet.sheetName, row_number: rowNum, record_id: recordId },
      occurred_at: clock().toISOString(),
      data,
      content_hash: hash,
      idempotency_key: key,
    };
    const parsed = parseEnvelope(candidate);
    if (!parsed.ok) {
      await deps.intakeSheets.updateRow(sheet.spreadsheetId, sheet.sheetName, rowNum, {
        sync_status: "invalid",
        sync_message: (parsed.details ?? [parsed.reason]).join("; ").slice(0, 500),
      });
      results.push({ row: rowNum, recordId, action: "invalid", message: parsed.reason });
      continue;
    }
    const envelope: EnvelopeV1 = parsed.envelope;
    const correlationId = randomUUID();
    const claim = await claimEvent(deps.store, envelope, { correlationId, executionId: ctx.executionId, now: clock() });
    if (claim.kind === "duplicate") {
      results.push({ row: rowNum, recordId, action: "duplicate" });
      continue;
    }
    const outcome = await processEvent(deps, envelope, claim, { correlationId, executionId: ctx.executionId, now: clock });
    processed++;
    results.push({ row: rowNum, recordId, action: "processed", status: outcome.status, message: outcome.message });
  }
  return results;
}
