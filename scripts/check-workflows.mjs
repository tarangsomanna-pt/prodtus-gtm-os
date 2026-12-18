#!/usr/bin/env node
// Fails if generated files are out of date with their sources:
//   automation/n8n/workflows/*.json  ← automation/n8n/code/*.js   (npm run workflows:build)
//   appsmith/prodtus-workbench.json  ← appsmith/workbench, appsmith/theme   (npm run appsmith:build)
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wfDir = path.join(root, "automation/n8n/workflows");
const files = [...readdirSync(wfDir).map((f) => path.join(wfDir, f)), path.join(root, "appsmith/prodtus-workbench.json")];
const before = Object.fromEntries(files.map((f) => [f, readFileSync(f, "utf8")]));
execFileSync(process.execPath, [path.join(root, "scripts/build-workflows.mjs")], { stdio: "ignore" });
execFileSync(process.execPath, [path.join(root, "scripts/build-appsmith.mjs")], { stdio: "ignore" });
const stale = files.filter((f) => before[f] !== readFileSync(f, "utf8")).map((f) => path.relative(root, f));
if (stale.length) {
  console.error(`Generated files were out of date and have been regenerated: ${stale.join(", ")}. Commit them.`);
  process.exit(1);
}
console.log("Workflow exports and the Appsmith export are in sync.");
