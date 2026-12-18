#!/usr/bin/env node
// Restores a State backup into a fresh spreadsheet prepared with setup-sheets.
// Usage: PRODTUS_STATE_SPREADSHEET_ID=<new id> node scripts/state-restore.mjs backup.json [--allow-non-empty]
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadEnv } from "./lib/env.mjs";

const core = createRequire(import.meta.url)("../packages/core/dist/index.cjs");
const env = { ...loadEnv(), ...process.env };
const file = process.argv[2];
if (!file) { console.error("Usage: node scripts/state-restore.mjs backup.json [--allow-non-empty]"); process.exit(1); }
const r = await core.restoreState(core.sheetsFrom(env), env.PRODTUS_STATE_SPREADSHEET_ID, JSON.parse(readFileSync(file, "utf8")), { allowNonEmpty: process.argv.includes("--allow-non-empty") });
console.log(`restored: ${Object.entries(r.restored).map(([t, n]) => `${t}=${n}`).join(" ")}`);
