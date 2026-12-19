#!/usr/bin/env node
// Applies the Prodtus names inside the tools, through their own settings (no code changes):
// X3 (Twenty workspace display name). Uses the Twenty owner login in ~/prodtus-credentials.txt.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";

const env = Object.fromEntries(readFileSync(".env", "utf8").split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const creds = existsSync(`${homedir()}/prodtus-credentials.txt`) ? readFileSync(`${homedir()}/prodtus-credentials.txt`, "utf8") : "";
const m = creds.match(/^Twenty owner.*?(\S+@\S+) \/ (\S+)$/m);
if (!m) { console.error("No Twenty owner login in ~/prodtus-credentials.txt"); process.exit(1); }
const T = process.env.TWENTY_SETUP_URL || "http://127.0.0.1:3020";
const gq = async (query, variables = {}, token) => {
  const r = await fetch(`${T}/metadata`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ query, variables }) });
  const j = await r.json(); if (j.errors) throw new Error(j.errors.map((e) => e.message).join("; ")); return j.data;
};
const lt = (await gq(`mutation($e:String!,$p:String!,$o:String!){ getLoginTokenFromCredentials(email:$e,password:$p,origin:$o){ loginToken{ token } } }`, { e: m[1], p: m[2], o: env.TWENTY_SERVER_URL })).getLoginTokenFromCredentials.loginToken.token;
const at = (await gq(`mutation($t:String!,$o:String!){ getAuthTokensFromLoginToken(loginToken:$t, origin:$o){ tokens{ accessOrWorkspaceAgnosticToken{ token } } } }`, { t: lt, o: env.TWENTY_SERVER_URL })).getAuthTokensFromLoginToken.tokens.accessOrWorkspaceAgnosticToken.token;
const ws = (await gq(`mutation($d:UpdateWorkspaceInput!){ updateWorkspace(data:$d){ id displayName } }`, { d: { displayName: "X3" } }, at)).updateWorkspace;
console.log(`X3: workspace name is now "${ws.displayName}"`);
