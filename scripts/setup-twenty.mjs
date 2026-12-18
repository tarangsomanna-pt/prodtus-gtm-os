#!/usr/bin/env node
// Creates the Prodtus custom fields in Twenty (industry, prodtusSource, ...) through the metadata API.
// Idempotent: existing fields are left alone. Needs an API key whose role may edit the data model
// (run it once with an admin key, then keep the n8n key on its narrower role).
// Usage: TWENTY_ADMIN_API_KEY=... node scripts/setup-twenty.mjs   (TWENTY_SETUP_URL defaults to TWENTY_SERVER_URL)
import { createRequire } from "node:module";
import { loadEnv } from "./lib/env.mjs";

const require = createRequire(import.meta.url);
const core = require("../packages/core/dist/index.cjs");
const env = { ...loadEnv(), ...process.env };
const baseUrl = env.TWENTY_SETUP_URL || env.TWENTY_SERVER_URL || "http://localhost:3020";
const apiKey = env.TWENTY_ADMIN_API_KEY || env.TWENTY_API_KEY;
if (!apiKey) {
  console.error("Set TWENTY_ADMIN_API_KEY (or TWENTY_API_KEY).");
  process.exit(1);
}
const report = await core.setupTwentyFields({ baseUrl, apiKey });
console.log(JSON.stringify(report, null, 2));
console.log("\nNow set TWENTY_CUSTOM_FIELDS_READY=true in .env and restart n8n.");
