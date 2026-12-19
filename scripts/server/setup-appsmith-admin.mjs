#!/usr/bin/env node
// Creates the first Appsmith admin on a fresh install, before Appsmith is reachable from the
// internet (otherwise the first visitor becomes admin). Writes APPSMITH_EMAIL/PASSWORD into .env
// and the password into ~/prodtus-credentials.txt (mode 600).
//   APPSMITH_ADMIN_EMAIL=ops@prodtus.com node scripts/server/setup-appsmith-admin.mjs
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, appendFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";

const envText = readFileSync(".env", "utf8");
if (/^APPSMITH_PASSWORD=.+$/m.test(envText)) { console.log("APPSMITH_PASSWORD is already set; nothing to do."); process.exit(0); }
const base = process.env.APPSMITH_SETUP_URL || "http://127.0.0.1:8080";
const email = process.env.APPSMITH_ADMIN_EMAIL || "ops@prodtus.com";
const password = randomBytes(15).toString("base64url") + "!9a";
const form = new URLSearchParams({ name: "Prodtus Ops", email, password, source: "FORM", state: "ACTIVATED", isEnabled: "true", role: "engineer", useCase: "work", allowCollectingAnonymousData: "false", signupForNewsletter: "false" });
const r = await fetch(`${base}/api/v1/users/super`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", origin: base, "x-requested-by": "Appsmith" }, body: form });
const loc = r.headers.get("location") || "";
if (!(r.status >= 200 && r.status < 400) || /error/i.test(loc)) throw new Error(`Admin creation failed (${r.status}) ${loc} ${(await r.text()).slice(0, 300)}`);
writeFileSync(".env", envText.replace(/^APPSMITH_EMAIL=.*$/m, `APPSMITH_EMAIL=${email}`).replace(/^APPSMITH_PASSWORD=.*$/m, `APPSMITH_PASSWORD=${password}`));
const cred = `${homedir()}/prodtus-credentials.txt`;
appendFileSync(cred, `Appsmith admin: ${email} / ${password}\n`);
chmodSync(cred, 0o600);
console.log(`Appsmith admin ${email} created; credentials in .env and ${cred}.`);
