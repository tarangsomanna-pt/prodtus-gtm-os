#!/usr/bin/env node
// Writes a JSON backup of the Prodtus State spreadsheet. Usage: node scripts/state-backup.mjs [out.json]
// Uses the same Google credentials as n8n (GOOGLE_SERVICE_ACCOUNT_JSON or the local emulator settings).
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadEnv } from "./lib/env.mjs";

const core = createRequire(import.meta.url)("../packages/core/dist/index.cjs");
const env = { ...loadEnv(), ...process.env };
const out = process.argv[2] || `backups/state-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
const b = await core.backupState(core.sheetsFrom(env), env.PRODTUS_STATE_SPREADSHEET_ID);
writeFileSync(out, JSON.stringify(b));
console.log(`wrote ${out}: ${Object.entries(b.tabs).map(([t, r]) => `${t}=${r.length}`).join(" ")}`);
