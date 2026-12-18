#!/usr/bin/env node
// Creates a read-only role and an API key for assistants using Twenty's built-in MCP server
// (POST <twenty>/mcp). Idempotent for the role; prints a NEW key token each run (shown once, never
// stored). Needs an admin API key. Usage: TWENTY_ADMIN_API_KEY=... node scripts/setup-twenty-mcp.mjs
import { loadEnv } from "./lib/env.mjs";

const env = { ...loadEnv(), ...process.env };
const base = (env.TWENTY_SETUP_URL || env.TWENTY_SERVER_URL || "http://localhost:3020").replace(/\/$/, "");
const key = env.TWENTY_ADMIN_API_KEY || env.TWENTY_API_KEY;
if (!key) { console.error("Set TWENTY_ADMIN_API_KEY."); process.exit(1); }
const days = Number(env.MCP_KEY_DAYS || 90);
const LABEL = "Assistant (read-only)";

async function gq(query, variables = {}) {
  const r = await fetch(`${base}/metadata`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ query, variables }) });
  const j = await r.json();
  if (j.errors) throw new Error(j.errors.map((e) => e.message).join("; "));
  return j.data;
}

let role = (await gq("{ getRoles { id label } }")).getRoles.find((r) => r.label === LABEL);
if (!role) {
  role = (await gq(`mutation($i: CreateRoleInput!) { createOneRole(createRoleInput: $i) { id label } }`, { i: {
    label: LABEL, description: "Read CRM records through MCP. No edits, deletes or settings.",
    canReadAllObjectRecords: true, canUpdateAllObjectRecords: false, canSoftDeleteAllObjectRecords: false, canDestroyAllObjectRecords: false,
    canUpdateAllSettings: false, canAccessAllTools: false, canBeAssignedToUsers: false, canBeAssignedToAgents: false, canBeAssignedToApiKeys: true,
  } })).createOneRole;
  console.log(`Created role "${LABEL}"`);
} else console.log(`Role "${LABEL}" exists`);

const expiresAt = new Date(Date.now() + days * 86400000).toISOString();
try {
  const apiKey = (await gq(`mutation($i: CreateApiKeyInput!) { createApiKey(input: $i) { id name } }`, { i: { name: `prodtus-mcp-readonly-${new Date().toISOString().slice(0, 10)}`, expiresAt, roleId: role.id } })).createApiKey;
  const token = (await gq(`mutation($id: UUID!, $e: String!) { generateApiKeyToken(apiKeyId: $id, expiresAt: $e) { token } }`, { id: apiKey.id, e: expiresAt })).generateApiKeyToken.token;
  console.log(`\nMCP endpoint: ${base}/mcp\nRead-only key (expires ${expiresAt.slice(0, 10)}; shown once, store it in the assistant's secret settings):\n${token}`);
} catch (e) {
  // Twenty v2.9 only lets a signed-in person create API keys (an API key can't mint another).
  console.log(`\nCould not create the key here (${e.message}).`);
  console.log(`Create it in Twenty: Settings → APIs & Webhooks → Create API key → role "${LABEL}", expiry ${days} days.`);
  console.log(`Then point the assistant at ${base}/mcp with header "Authorization: Bearer <key>".`);
}
