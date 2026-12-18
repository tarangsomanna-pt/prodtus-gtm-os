#!/usr/bin/env node
// Checks every connector the POC depends on and prints one line each. Exit code 1 if any fail.
// Never prints secrets. Usage: node scripts/health-check.mjs
import { createRequire } from "node:module";
import { loadEnv } from "./lib/env.mjs";

const require = createRequire(import.meta.url);
const core = require("../packages/core/dist/index.cjs");
const env = { ...loadEnv(), ...process.env };

const checks = [];
async function check(name, fn) {
  const t = Date.now();
  try {
    const detail = await fn();
    checks.push(true);
    console.log(`OK    ${name.padEnd(22)} ${Date.now() - t}ms ${detail || ""}`);
  } catch (e) {
    checks.push(false);
    console.log(`FAIL  ${name.padEnd(22)} ${String(e.message || e).slice(0, 160)}`);
  }
}
const get = async (url, headers = {}) => {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
  return r;
};

await check("twenty", async () => {
  const base = env.TWENTY_HEALTH_URL || "http://localhost:3020";
  await get(`${base}/healthz`);
  if (!env.TWENTY_API_KEY) return "server up; TWENTY_API_KEY not set";
  await new core.TwentyClient({ baseUrl: base, apiKey: env.TWENTY_API_KEY }).health();
  return "server up, API key accepted";
});
await check("n8n", async () => {
  await get(`${env.N8N_HEALTH_URL || "http://localhost:5678"}/healthz`);
  return "up";
});
await check("prodtus state sheet", async () => {
  if (!env.PRODTUS_STATE_SPREADSHEET_ID) throw new Error("PRODTUS_STATE_SPREADSHEET_ID not set");
  const s = core.sheetsFrom(env);
  const rows = await s.readRows(env.PRODTUS_STATE_SPREADSHEET_ID, "config");
  const v = rows.find((r) => r.key === "schema_version");
  if (!v) throw new Error("config tab has no schema_version: run scripts/setup-sheets.mjs");
  return `schema_version ${v.value}`;
});
await check("hmac secret", async () => {
  if (!env.PRODTUS_HMAC_SECRET || env.PRODTUS_HMAC_SECRET.length < 32) throw new Error("PRODTUS_HMAC_SECRET missing or under 32 chars");
  return "set (length ok)";
});
await check("opengtm", async () => {
  if (!env.OPENGTM_URL) return "not configured yet (Phase 3)";
  await get(`${env.OPENGTM_URL}/healthz`).catch(async () => get(env.OPENGTM_URL));
  return "reachable";
});
process.exit(checks.every(Boolean) ? 0 : 1);
