import { createHash } from "node:crypto";
import type { SheetsClient } from "./sheets";
import { STATE_SCHEMA_VERSION, STATE_TABS, type StateTab } from "./state";

/**
 * Backup and restore of the Prodtus State spreadsheet (integration state only; Twenty has its own
 * Postgres backup). A backup is one JSON file with every tab's rows and a checksum per tab.
 */

export type StateBackup = {
  format: "prodtus-state-backup/1";
  schemaVersion: string;
  createdAt: string;
  tabs: Record<string, Array<Record<string, string>>>;
  checksums: Record<string, string>;
};

const checksum = (rows: Array<Record<string, string>>) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");

export async function backupState(sheets: SheetsClient, spreadsheetId: string, now = new Date()): Promise<StateBackup> {
  const names = Object.keys(STATE_TABS) as StateTab[];
  const read = await sheets.readTabs(spreadsheetId, names);
  const tabs: StateBackup["tabs"] = {};
  const checksums: StateBackup["checksums"] = {};
  for (const t of names) {
    tabs[t] = read[t].map(({ _row, ...rest }) => rest);
    checksums[t] = checksum(tabs[t]!);
  }
  const version = tabs.config?.find((r) => r.key === "schema_version")?.value ?? STATE_SCHEMA_VERSION;
  return { format: "prodtus-state-backup/1", schemaVersion: version, createdAt: now.toISOString(), tabs, checksums };
}

export type RestoreReport = { restored: Record<string, number>; skipped: string[] };

/**
 * Restores into a State spreadsheet prepared by setup-sheets (same or newer schema). Refuses when
 * any target tab already has rows, unless `allowNonEmpty` (then rows are appended). Verifies every
 * tab's checksum before writing and the row counts after.
 */
export async function restoreState(sheets: SheetsClient, spreadsheetId: string, backup: StateBackup, opts: { allowNonEmpty?: boolean; batchSize?: number } = {}): Promise<RestoreReport> {
  if (backup.format !== "prodtus-state-backup/1") throw new Error("Not a Prodtus State backup");
  if (Number(backup.schemaVersion) > Number(STATE_SCHEMA_VERSION)) throw new Error(`Backup schema ${backup.schemaVersion} is newer than this code (${STATE_SCHEMA_VERSION})`);
  for (const [t, rows] of Object.entries(backup.tabs)) {
    if (checksum(rows) !== backup.checksums[t]) throw new Error(`Backup tab ${t} is corrupt (checksum mismatch)`);
  }
  const names = Object.keys(backup.tabs).filter((t): t is StateTab => t in STATE_TABS);
  const before = await sheets.readTabs(spreadsheetId, names);
  const occupied = names.filter((t) => t !== "config" && before[t].length > 0);
  if (occupied.length && !opts.allowNonEmpty) throw new Error(`Target is not empty: ${occupied.join(", ")}. Restore into a fresh spreadsheet.`);
  const report: RestoreReport = { restored: {}, skipped: Object.keys(backup.tabs).filter((t) => !(t in STATE_TABS)) };
  const size = opts.batchSize ?? 500;
  for (const t of names) {
    // config is rewritten by setup-sheets; only keys missing there are restored.
    const rows = t === "config" ? backup.tabs[t]!.filter((r) => !before.config.some((c) => c.key === r.key)) : backup.tabs[t]!;
    for (let i = 0; i < rows.length; i += size) await sheets.appendRows(spreadsheetId, t, rows.slice(i, i + size));
    report.restored[t] = rows.length;
  }
  const after = await sheets.readTabs(spreadsheetId, names);
  for (const t of names) {
    const expected = before[t].length + report.restored[t]!;
    if (after[t].length !== expected) throw new Error(`Restore check failed for ${t}: expected ${expected} rows, found ${after[t].length}`);
  }
  return report;
}
