#!/usr/bin/env node
// Imports appsmith/prodtus-workbench.json into an Appsmith instance, sets the workbench API key on
// its datasource (server-side, encrypted by Appsmith) and publishes the app.
// Usage: APPSMITH_URL=http://localhost:8080 APPSMITH_EMAIL=... APPSMITH_PASSWORD=... node scripts/appsmith-import.mjs
//   Reads PRODTUS_ACTION_KEY and WORKBENCH_API_URL (default http://n8n:5678/webhook/prodtus/workbench-v1) from .env.
//   Set APPSMITH_APP_ID to update an existing import in place instead of creating a new app.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "./lib/env.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...loadEnv(), ...process.env };
const base = (env.APPSMITH_URL || "http://localhost:8080").replace(/\/$/, "");
const apiUrl = env.WORKBENCH_API_URL || "http://n8n:5678/webhook/prodtus/workbench-v1";
for (const k of ["APPSMITH_EMAIL", "APPSMITH_PASSWORD", "PRODTUS_ACTION_KEY"]) {
  if (!env[k]) {
    console.error(`Set ${k}.`);
    process.exit(1);
  }
}

const jar = new Map();
function cookieHeader() {
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}
async function call(method, p, { json, form, body, headers = {} } = {}) {
  const h = { "X-Requested-By": "Appsmith", Origin: base, cookie: cookieHeader(), ...headers };
  if (jar.has("XSRF-TOKEN")) h["X-XSRF-TOKEN"] = jar.get("XSRF-TOKEN");
  let payload = body;
  if (json !== undefined) {
    h["content-type"] = "application/json";
    payload = JSON.stringify(json);
  } else if (form) {
    h["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(form).toString();
  }
  const res = await fetch(`${base}${p}`, { method, headers: h, body: payload, redirect: "manual" });
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(";");
    const i = kv.indexOf("=");
    jar.set(kv.slice(0, i), kv.slice(i + 1));
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, location: res.headers.get("location") };
}
const ok = (r, what) => {
  if (!(r.data?.responseMeta?.success ?? (r.status >= 200 && r.status < 400))) {
    throw new Error(`${what} failed (${r.status}): ${JSON.stringify(r.data?.responseMeta?.error ?? r.data).slice(0, 300)}`);
  }
  return r.data?.data;
};

await call("GET", "/api/v1/users/me"); // sets XSRF-TOKEN
const login = await call("POST", "/api/v1/login", { form: { username: env.APPSMITH_EMAIL, password: env.APPSMITH_PASSWORD } });
if (login.status !== 302 || /error/.test(login.location || "")) throw new Error(`Login failed: ${login.location}`);
const me = ok(await call("GET", "/api/v1/users/me"), "Session check");
if (me.email !== env.APPSMITH_EMAIL.toLowerCase()) throw new Error("Not logged in");

const workspaces = ok(await call("GET", "/api/v1/workspaces/home"), "List workspaces");
const workspaceId = env.APPSMITH_WORKSPACE_ID || workspaces[0].id;

const file = readFileSync(path.join(root, "appsmith/prodtus-workbench.json"));
const fd = new FormData();
fd.append("file", new Blob([file], { type: "application/json" }), "prodtus-workbench.json");
const target = env.APPSMITH_APP_ID ? `/api/v1/applications/import/${workspaceId}?applicationId=${env.APPSMITH_APP_ID}` : `/api/v1/applications/import/${workspaceId}`;
const imported = ok(await call("POST", target, { body: fd }), "Import");
const app = imported.application;
console.log(`Imported "${app.name}" (${app.id})`);

const datasources = ok(await call("GET", `/api/v1/datasources?workspaceId=${workspaceId}`), "List datasources");
const ds = datasources.find((d) => d.name === "Prodtus workbench API");
if (!ds) throw new Error("Datasource 'Prodtus workbench API' not found after import");
ok(
  await call("PUT", "/api/v1/datasources/datasource-storages", {
    json: {
      datasourceId: ds.id,
      environmentId: Object.keys(ds.datasourceStorages ?? {})[0] || "unused_env",
      datasourceConfiguration: { url: apiUrl, authentication: { authenticationType: "apiKey", label: "x-prodtus-action-key", value: env.PRODTUS_ACTION_KEY, addTo: "header" } },
    },
  }),
  "Configure datasource",
);
console.log(`Datasource configured: ${apiUrl} (key stored encrypted in Appsmith)`);

ok(await call("POST", `/api/v1/applications/publish/${app.id}`), "Publish");
const pages = app.pages ?? [];
console.log(`Published. Open ${base}/app/${app.slug}/${(pages[0]?.slug ?? "overview")}-${pages[0]?.id ?? ""}`);
console.log(`APPSMITH_APP_ID=${app.id}`);
