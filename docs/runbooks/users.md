# Adding people (logins on Prodtus One, X3, Boomerang and Hive)

| Tool | Address | What it is |
|---|---|---|
| Prodtus One | https://one.prodtus.com | The workbench: where the team works day to day |
| X3 | https://x3.prodtus.com | The CRM (Twenty) |
| Boomerang | https://boomerang.prodtus.com | Prospecting and enrichment (OpenGTM) |
| Hive | https://hive.prodtus.com | Automations (n8n): admin only |

Public sign-up is off on Prodtus One and X3. Hive has one owner account. Boomerang has no sign-up.

## One command (recommended)
On the server, from `~/prodtus-gtm-os` as the `prodtus` user:
```bash
NEW_EMAIL=name@company.com NEW_PASSWORD='a strong password' NEW_ROLE=member node scripts/server/add-user.mjs
```
- It creates the login on Prodtus One, X3 and Boomerang in one go. `NEW_ROLE=admin` gives admin
  rights; `member` gives everyday use.
- To limit it to some tools, add `ONLY=one,x3`.
- The password is never printed or stored. Send it to the person by a private channel and ask
  them to change it after first login.

Two caveats:
- **Prodtus One sign-up.** The script signs the person up, which works only while sign-up is open.
  Open it briefly: set `APPSMITH_SIGNUP_DISABLED=` in the Appsmith stack's `docker.env`
  (`/var/lib/docker/volumes/prodtus_appsmith-stacks/_data/configuration/docker.env`), restart
  Appsmith, run the script, then set it back to `true` and restart again. Once outgoing email is
  configured (Brevo SMTP), use the invite button instead: the person sets their own password
  from the email.
- **Boomerang admin.** Adding someone to Boomerang uses the Boomerang admin login. Put it on a
  `Boomerang admin: <email> / <password>` line in `~/prodtus-credentials.txt` (mode 600) for the
  run, then remove it.

## By hand, in each tool
- **Prodtus One:** Avatar → Admin settings → Users, or the workspace's **Share** → invite with
  the role "App Viewer" (uses the app) or "Administrator". The invitation is sent by email, which
  needs SMTP configured.
- **X3:** Settings → Members → **Invite by link**: copy the link and send it. The person picks
  their own password. Then set their role under Settings → Roles.
- **Boomerang:** Settings → Users → Add user (username and password), then add them to the
  workspace under Governance → Members.
- **Hive:** the community edition has a single owner. Share the owner login only with whoever
  maintains the automations. Others don't need Hive: Prodtus One runs the workflows.

## Removing someone
Remove them in each tool: Prodtus One → Admin settings → Users; X3 → Settings → Members; Boomerang
→ Settings → Users. Their past actions stay in the audit log.
