#!/usr/bin/env node
// Prepares the Prodtus State spreadsheet and the intake tab. Idempotent.
// Usage: node scripts/setup-sheets.mjs   (reads .env; see docs/runbooks/google-setup.md)
//   needs GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_ACCESS_TOKEN), PRODTUS_STATE_SPREADSHEET_ID,
//   and optionally PRODTUS_INTAKE_SPREADSHEET_ID + PRODTUS_INTAKE_TAB.
import { createRequire } from "node:module";
import { loadEnv } from "./lib/env.mjs";

const require = createRequire(import.meta.url);
const core = require("../packages/core/dist/index.cjs");
const env = { ...loadEnv(), ...process.env };

const sheets = core.sheetsFrom(env);
const report = await core.setupSheets(sheets, {
  stateSpreadsheetId: env.PRODTUS_STATE_SPREADSHEET_ID,
  intakeSpreadsheetId: env.PRODTUS_INTAKE_SPREADSHEET_ID,
  intakeTab: env.PRODTUS_INTAKE_TAB || "Prospect Intake",
});
console.log(JSON.stringify(report, null, 2));
if (report.intakeSheetId !== undefined) {
  const tab = env.PRODTUS_INTAKE_TAB || "Prospect Intake";
  console.log("\nSet these in .env:");
  console.log(`PRODTUS_ALLOWED_SHEETS=${env.PRODTUS_INTAKE_SPREADSHEET_ID}:${report.intakeSheetId}`);
  console.log(`PRODTUS_INTAKE_SHEETS="${env.PRODTUS_INTAKE_SPREADSHEET_ID}:${report.intakeSheetId}:${tab}"`);
}
if (report.headerMismatches.length) process.exitCode = 2;
