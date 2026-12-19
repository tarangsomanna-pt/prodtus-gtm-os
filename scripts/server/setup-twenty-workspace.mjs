#!/usr/bin/env node
// First-run setup of a fresh, self-hosted Twenty: creates the owner account and workspace, then an
// Admin-role API key for n8n, and writes TWENTY_API_KEY into .env. Run once, before sign-ups are
// disabled and before Twenty is reachable from the internet.
//   TWENTY_ADMIN_EMAIL=ops@prodtus.com node scripts/server/setup-twenty-workspace.mjs
// The generated owner password is written to ~/prodtus-credentials.txt (mode 600), never printed.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, appendFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";

const env = Object.fromEntries(readFileSync(".env", "utf8").split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
if (env.TWENTY_API_KEY) { console.log("TWENTY_API_KEY is already set; nothing to do."); process.exit(0); }
const base = process.env.TWENTY_SETUP_URL || "http://127.0.0.1:3020";
const origin = env.TWENTY_SERVER_URL;
const email = process.env.TWENTY_ADMIN_EMAIL || "ops@prodtus.com";
const password = randomBytes(18).toString("base64url");

async function gq(query, variables = {}, token) {
  const r = await fetch(`${base}/metadata`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ query, variables }) });
  const j = await r.json();
  if (j.errors) throw new Error(j.errors.map((e) => e.message).join("; "));
  return j.data;
}

const up = await gq(`mutation($e:String!,$p:String!){ signUp(email:$e,password:$p){ tokens{ accessOrWorkspaceAgnosticToken{ token } } } }`, { e: email, p: password });
const agnostic = up.signUp.tokens.accessOrWorkspaceAgnosticToken.token;
const ws = await gq(`mutation{ signUpInNewWorkspace{ loginToken{ token } workspace{ id } } }`, {}, agnostic);
const auth = await gq(`mutation($t:String!,$o:String!){ getAuthTokensFromLoginToken(loginToken:$t, origin:$o){ tokens{ accessOrWorkspaceAgnosticToken{ token } } } }`, { t: ws.signUpInNewWorkspace.loginToken.token, o: origin });
const access = auth.getAuthTokensFromLoginToken.tokens.accessOrWorkspaceAgnosticToken.token;
await gq(`mutation($i:ActivateWorkspaceInput!){ activateWorkspace(data:$i){ id } }`, { i: { displayName: "Prodtus" } }, access);
const admin = (await gq(`{ getRoles { id label } }`, {}, access)).getRoles.find((r) => r.label === "Admin");
if (!admin) throw new Error("No Admin role found");
const expiresAt = new Date(Date.now() + 365 * 86400000).toISOString();
const key = (await gq(`mutation($i:CreateApiKeyInput!){ createApiKey(input:$i){ id } }`, { i: { name: "prodtus-n8n", expiresAt, roleId: admin.id } }, access)).createApiKey;
const token = (await gq(`mutation($id:UUID!,$e:String!){ generateApiKeyToken(apiKeyId:$id, expiresAt:$e){ token } }`, { id: key.id, e: expiresAt }, access)).generateApiKeyToken.token;

writeFileSync(".env", readFileSync(".env", "utf8").replace(/^TWENTY_API_KEY=.*$/m, `TWENTY_API_KEY=${token}`));
const cred = `${homedir()}/prodtus-credentials.txt`;
appendFileSync(cred, `Twenty owner (${origin}): ${email} / ${password}\n`);
chmodSync(cred, 0o600);
console.log(`Workspace ${ws.signUpInNewWorkspace.workspace.id} created; owner ${email}; API key (expires ${expiresAt.slice(0, 10)}) written to .env; password in ${cred}.`);
