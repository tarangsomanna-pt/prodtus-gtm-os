import type { SheetsClient } from "./sheets";
import { INTAKE_COLUMNS, STATE_SCHEMA_VERSION, STATE_TABS } from "./state";

export type SetupReport = { created: string[]; headersWritten: string[]; headerMismatches: string[]; intakeSheetId?: number };

/**
 * Creates any missing State tabs and header rows, and prepares the intake tab (header, frozen row,
 * checkbox on ready_to_sync). Idempotent: existing tabs with the right header are left alone, and
 * a tab whose header differs is reported, never rewritten.
 */
export async function setupSheets(
  sheets: SheetsClient,
  opts: { stateSpreadsheetId: string; intakeSpreadsheetId?: string; intakeTab?: string; migrate?: boolean },
): Promise<SetupReport> {
  const report: SetupReport = { created: [], headersWritten: [], headerMismatches: [] };

  async function ensureTab(spreadsheetId: string, title: string, header: readonly string[], label: string) {
    let tabs = await sheets.getSheets(spreadsheetId);
    if (!tabs.some((t) => t.title === title)) {
      await sheets.batchUpdate(spreadsheetId, [{ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } }]);
      report.created.push(label);
      tabs = await sheets.getSheets(spreadsheetId);
    }
    const values = await sheets.readValues(spreadsheetId, title);
    const current = (values[0] ?? []).map((x) => String(x).trim());
    if (current.length === 0) {
      await sheets.writeHeader(spreadsheetId, title, header);
      report.headersWritten.push(label);
    } else {
      const missing = header.filter((h) => !current.includes(h));
      if (missing.length && opts.migrate !== false) {
        // Newer schema: add the missing columns after the existing ones. Readers map by header
        // name, so existing rows keep working and the new cells start empty.
        await sheets.writeHeader(spreadsheetId, title, [...current, ...missing]);
        report.headersWritten.push(`${label} (+${missing.join(", ")})`);
      } else if (missing.length) {
        report.headerMismatches.push(`${label}: missing ${missing.join(", ")}`);
      }
    }
    return tabs.find((t) => t.title === title)!;
  }

  for (const [tab, cols] of Object.entries(STATE_TABS)) {
    await ensureTab(opts.stateSpreadsheetId, tab, cols, `state/${tab}`);
  }
  const config = await sheets.readRows(opts.stateSpreadsheetId, "config");
  const version = config.find((r) => r.key === "schema_version");
  if (!version) {
    await sheets.appendRow(opts.stateSpreadsheetId, "config", { key: "schema_version", value: STATE_SCHEMA_VERSION, description: "State sheet layout version (packages/core/src/state.ts)" });
  } else if (version.value !== STATE_SCHEMA_VERSION && report.headerMismatches.length === 0) {
    await sheets.updateRow(opts.stateSpreadsheetId, "config", Number(version._row), { value: STATE_SCHEMA_VERSION });
  }

  if (opts.intakeSpreadsheetId && opts.intakeTab) {
    const t = await ensureTab(opts.intakeSpreadsheetId, opts.intakeTab, INTAKE_COLUMNS, `intake/${opts.intakeTab}`);
    report.intakeSheetId = t.sheetId;
    const readyIdx = INTAKE_COLUMNS.indexOf("ready_to_sync");
    await sheets.batchUpdate(opts.intakeSpreadsheetId, [
      { updateSheetProperties: { properties: { sheetId: t.sheetId, gridProperties: { frozenRowCount: 1 } }, fields: "gridProperties.frozenRowCount" } },
      {
        setDataValidation: {
          range: { sheetId: t.sheetId, startRowIndex: 1, startColumnIndex: readyIdx, endColumnIndex: readyIdx + 1 },
          rule: { condition: { type: "BOOLEAN" }, strict: true },
        },
      },
    ]);
  }
  return report;
}
