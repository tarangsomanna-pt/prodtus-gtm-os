#!/usr/bin/env node
// Gives one person a login on every Prodtus tool: Prodtus One (Appsmith), X3 (Twenty),
// Boomerang (OpenGTM) and Hive (n8n, owner only on first run). Run on the server from the repo:
//   NEW_EMAIL=name@company.com NEW_PASSWORD='...' [NEW_ROLE=admin|member] node scripts/server/add-user.mjs
// Admin credentials are read from .env (APPSMITH_*, TWENTY_*), ~/opengtm/.env and
// ~/prodtus-credentials.txt. The new password is never printed or written anywhere.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";

const envOf = (f) => (existsSync(f) ? Object.fromEntries(readFileSync(f, "utf8").split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) : {});
const env = { ...envOf(".env"), ...process.env };
const email = (env.NEW_EMAIL || "").trim().toLowerCase();
const password = env.NEW_PASSWORD || "";
const admin = (env.NEW_ROLE || "admin") === "admin";
if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email) || password.length < 8) { console.error("Set NEW_EMAIL and NEW_PASSWORD (8+ characters)."); process.exit(1); }
const only = (env.ONLY || "one,x3,boomerang,hive").split(",");
const creds = existsSync(`${homedir()}/prodtus-credentials.txt`) ? readFileSync(`${homedir()}/prodtus-credentials.txt`, "utf8") : "";
const credOf = (label) => { const m = creds.match(new RegExp(`^${label}.*?(\\S+@\\S+) / (\\S+)$`, "m")); return m ? { email: m[1], password: m[2] } : undefined; };
const results = [];
const step = async (name, fn) => { if (!only.includes(name)) return; try { results.push(`${name}: ${await fn()}`); } catch (e) { results.push(`${name}: FAILED ${e.message}`); } };

// ── Prodtus One (Appsmith): invite to the workspace, then sign up with the password ──
await step("one", async () => {
  const A = (env.APPSMITH_SETUP_URL || "http://127.0.0.1:8080").replace(/\/$/, "");
  const ORIGIN = (env.APPSMITH_BASE_URL || A).replace(/\/$/, ""); // Appsmith checks Origin against its base URL
  const jar = new Map();
  const call = async (method, path, { json, form } = {}) => {
    const headers = { origin: ORIGIN, "x-requested-by": "Appsmith", cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") };
    if (jar.get("XSRF-TOKEN")) headers["x-xsrf-token"] = jar.get("XSRF-TOKEN");
    let body;
    if (json) { headers["content-type"] = "application/json"; body = JSON.stringify(json); }
    if (form) { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(form).toString(); }
    const r = await fetch(A + path, { method, headers, body, redirect: "manual" });
    for (const c of r.headers.getSetCookie?.() ?? []) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
    return { status: r.status, data: d, location: r.headers.get("location") || "" };
  };
  // Sign up first (an invited-but-not-signed-up user has no password and Appsmith can only send a
  // set-password email when SMTP is configured), then invite the account into each workspace.
  await call("GET", "/api/v1/users/me");
  const su = await call("POST", "/api/v1/users", { form: { email, password, name: email.split("@")[0] } });
  const exists = /already/i.test(decodeURIComponent(su.location));
  if (!(su.status >= 200 && su.status < 400) || (/error/i.test(su.location) && !exists)) throw new Error(`sign-up refused: ${decodeURIComponent(su.location).slice(0, 160)} (is APPSMITH_SIGNUP_DISABLED set? see docs/runbooks/users.md)`);
  jar.clear();
  await call("GET", "/api/v1/users/me");
  const login = await call("POST", "/api/v1/login", { form: { username: env.APPSMITH_EMAIL, password: env.APPSMITH_PASSWORD } });
  if (login.status !== 302 || /error/.test(login.location)) throw new Error("admin login failed");
  const ws = (await call("GET", "/api/v1/workspaces/home")).data.data;
  const out = [];
  for (const w of ws) {
    const groups = (await call("GET", `/api/v1/workspaces/${w.id}/permissionGroups`)).data.data;
    const g = groups.find((x) => x.name.startsWith(admin ? "Administrator" : "App Viewer"));
    const inv = await call("POST", "/api/v1/users/invite", { json: { usernames: [email], permissionGroupId: g.id } });
    if (!inv.data?.responseMeta?.success) {
      // Already in the workspace with another role: change the role instead.
      if (!/already been added/i.test(JSON.stringify(inv.data?.responseMeta?.error ?? ""))) throw new Error(`invite: ${JSON.stringify(inv.data?.responseMeta?.error ?? inv.data).slice(0, 200)}`);
      const ch = await call("PUT", `/api/v1/workspaces/${w.id}/permissionGroup`, { json: { username: email, newPermissionGroupId: g.id } });
      if (!ch.data?.responseMeta?.success) throw new Error(`role change: ${JSON.stringify(ch.data?.responseMeta?.error ?? ch.data).slice(0, 200)}`);
      out.push(`${g.name} (changed)`);
      continue;
    }
    out.push(g.name);
  }
  return `${exists ? "existing account, " : "account created, "}role ${out.join(", ")}`;
});

// ── X3 (Twenty): join the workspace by its invite link, then set the role as the owner ──
await step("x3", async () => {
  const T = (env.TWENTY_SETUP_URL || "http://127.0.0.1:3020").replace(/\/$/, "");
  const gq = async (query, variables = {}, token) => {
    const r = await fetch(`${T}/metadata`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ query, variables }) });
    const j = await r.json(); if (j.errors) throw new Error(j.errors.map((e) => e.message).join("; ")); return j.data;
  };
  const key = env.TWENTY_API_KEY;
  const ws = (await gq(`{ currentWorkspace { id inviteHash } }`, {}, key)).currentWorkspace;
  let created = true;
  try {
    await gq(`mutation($e:String!,$p:String!,$h:String,$w:UUID){ signUpInWorkspace(email:$e,password:$p,workspaceInviteHash:$h,workspaceId:$w){ workspace{ id } } }`, { e: email, p: password, h: ws.inviteHash, w: ws.id });
  } catch (e) { if (!/exist|already/i.test(e.message)) throw e; created = false; }
  const owner = credOf("Twenty owner");
  if (!owner) return `${created ? "account created" : "existing account"}, role Member (owner credentials not found to change it)`;
  const lt = (await gq(`mutation($e:String!,$p:String!,$o:String!){ getLoginTokenFromCredentials(email:$e,password:$p,origin:$o){ loginToken{ token } } }`, { e: owner.email, p: owner.password, o: env.TWENTY_SERVER_URL })).getLoginTokenFromCredentials.loginToken.token;
  const at = (await gq(`mutation($t:String!,$o:String!){ getAuthTokensFromLoginToken(loginToken:$t, origin:$o){ tokens{ accessOrWorkspaceAgnosticToken{ token } } } }`, { t: lt, o: env.TWENTY_SERVER_URL })).getAuthTokensFromLoginToken.tokens.accessOrWorkspaceAgnosticToken.token;
  const role = (await gq(`{ getRoles { id label } }`, {}, at)).getRoles.find((r) => r.label === (admin ? "Admin" : "Member"));
  const members = (await (await fetch(`${T}/rest/workspaceMembers?limit=200`, { headers: { authorization: `Bearer ${key}` } })).json()).data.workspaceMembers;
  const m = members.find((x) => (x.userEmail || "").toLowerCase() === email);
  if (!m) throw new Error("member not found after sign-up");
  await gq(`mutation($m:UUID!,$r:UUID!){ updateWorkspaceMemberRole(workspaceMemberId:$m, roleId:$r){ id } }`, { m: m.id, r: role.id }, at);
  return `${created ? "account created" : "existing account"}, role ${role.label}`;
});

// ── Boomerang (OpenGTM): first run creates the admin with the setup token; later, admin adds users ──
await step("boomerang", async () => {
  const O = (env.OPENGTM_SETUP_URL || "http://127.0.0.1:8001").replace(/\/$/, "");
  const st = await (await fetch(`${O}/auth/setup/status`)).json();
  if (st.setup_required ?? st.required ?? st.needs_setup) {
    const token = env.OPENGTM_SETUP_TOKEN;
    if (!token) throw new Error("first-run: set OPENGTM_SETUP_TOKEN (from the api-go log)");
    const r = await fetch(`${O}/auth/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: email, password, workspace_name: "Prodtus", setup_token: token }) });
    if (!r.ok) throw new Error(`setup ${r.status} ${(await r.text()).slice(0, 200)}`);
    return "account created as the first admin";
  }
  const a = credOf("Boomerang admin");
  if (!a) throw new Error("no Boomerang admin in ~/prodtus-credentials.txt");
  const tok = (await (await fetch(`${O}/auth/token`, { method: "POST", body: new URLSearchParams({ username: a.email, password: a.password }) })).json()).access_token;
  const h = { authorization: `Bearer ${tok}`, "content-type": "application/json" };
  const c = await fetch(`${O}/admin/users`, { method: "POST", headers: h, body: JSON.stringify({ username: email, password }) });
  if (!c.ok && c.status !== 409 && c.status !== 400) throw new Error(`create ${c.status} ${(await c.text()).slice(0, 200)}`);
  const m = await fetch(`${O}/api/governance/members`, { method: "POST", headers: h, body: JSON.stringify({ username: email, role: admin ? "admin" : "editor" }) });
  return `account ${c.ok ? "created" : "exists"}, workspace member ${m.ok ? "added" : `not added (${m.status})`}`;
});

// ── Hive (n8n): community edition has one owner; set it up on first run ──
await step("hive", async () => {
  const N = (env.N8N_SETUP_URL || "http://127.0.0.1:5678").replace(/\/$/, "");
  const s = await (await fetch(`${N}/rest/settings`)).json();
  if (s.data?.userManagement?.showSetupOnFirstLoad === false) return "owner already set up; add people in Hive → Settings → Users (needs SMTP) or share the owner login";
  const r = await fetch(`${N}/rest/owner/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, firstName: email.split("@")[0], lastName: "-", password }) });
  if (!r.ok) throw new Error(`owner setup ${r.status} ${(await r.text()).slice(0, 200)}`);
  return "owner account created";
});

console.log(results.join("\n"));
