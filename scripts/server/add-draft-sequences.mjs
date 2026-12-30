#!/usr/bin/env node
// Adds the six 4-mail draft sequences to Boomerang (ADR 0015). Only a workspace admin can create sequences there,
// and Hive's account is an editor on purpose, so this runs by hand with a short-lived admin token.
//   BOOMERANG_ADMIN_TOKEN=... OPENGTM_WORKSPACE_ID=... [OPENGTM_URL=http://127.0.0.1:...] node scripts/server/add-draft-sequences.mjs
// Safe to repeat: sequences that exist are left alone. It never starts one and never sends an email.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const core = createRequire(import.meta.url)(path.join(root, "packages/core/dist/index.cjs")); // npm run build first
const { BOOMERANG_ADMIN_TOKEN: token, OPENGTM_WORKSPACE_ID: workspace, OPENGTM_URL = "https://boomerang.prodtus.com" } = process.env;
if (!token) throw new Error("BOOMERANG_ADMIN_TOKEN is not set");

const call = async (method, body) => {
  const r = await fetch(`${OPENGTM_URL.replace(/\/$/, "")}/api/outreach/sequences`, {
    method, body: body && JSON.stringify(body),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(workspace ? { "x-workspace-id": workspace } : {}) },
  });
  if (!r.ok) throw new Error(`Boomerang ${method} sequences answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
};
const list = async () => { const j = await call("GET"); return Array.isArray(j) ? j : j.sequences ?? []; };
const mark = (c) => `[prodtus:${c.category}]`;
const has = (all, c) => all.filter((q) => String(q.description ?? "").includes(mark(c)));

const before = await list();
for (const c of core.CAMPAIGN_SEEDS) if (!has(before, c).length) await call("POST", core.draftSequence(c));
const after = await list();
let bad = 0;
for (const c of core.CAMPAIGN_SEEDS) {
  const mine = has(after, c);
  const ok = mine.length === 1 && (mine[0].status === "draft" || has(before, c).length > 0);
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${c.name}: ${mine.map((q) => q.status).join(", ") || "missing"}${has(before, c).length ? " (was there)" : " (added)"}`);
}
process.exit(bad ? 1 : 0);
