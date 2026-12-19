#!/usr/bin/env node
// Free web enrichment pass (ADR 0011). Runs inside the n8n container, which has the core library and env:
//   docker compose exec -T n8n node /opt/prodtus/scripts/web-enrich.mjs [ranges.json] [--skip-news] [--recheck-funding] [--no-enrich] [--score]
// ranges.json (optional, never committed): {"example.com": "10-30", ...} headcount bands from the prospect list.
// Then re-score: the ICP workflow, or this script with --score.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require(process.env.PRODTUS_CORE_PATH || "@prodtus/core");
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const ranges = file ? JSON.parse(readFileSync(file, "utf8")) : undefined;

if (args.includes("--recheck-funding")) console.log(JSON.stringify(await core.recheckWebFundingSignals(core.depsFrom(process.env))));
if (!args.includes("--no-enrich")) {
  const summary = await core.runWebEnrichment(process.env, { trigger: "manual", ranges, skipNews: args.includes("--skip-news") });
  console.log(JSON.stringify(summary, null, 2));
}
if (args.includes("--score")) {
  const s = await core.runIcpScoring(process.env, { trigger: "manual" });
  console.log(JSON.stringify({ rule_version: s.rule_version, scored: s.scored, unchanged: s.unchanged, failed: s.failed, bands: s.bands }, null, 2));
}
