#!/usr/bin/env node
// Fails if automation/n8n/workflows/*.json are out of date with automation/n8n/code/*.js.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "automation/n8n/workflows");
const before = Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(path.join(dir, f), "utf8")]));
execFileSync(process.execPath, [path.join(root, "scripts/build-workflows.mjs")], { stdio: "ignore" });
const stale = readdirSync(dir).filter((f) => before[f] !== readFileSync(path.join(dir, f), "utf8"));
if (stale.length) {
  console.error(`Workflow exports were out of date and have been regenerated: ${stale.join(", ")}. Commit them.`);
  process.exit(1);
}
console.log("Workflow exports are in sync.");
