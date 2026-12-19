# Appsmith workbench

## Install or update
```bash
docker compose --profile ui up -d appsmith          # http://localhost:8080
# first visit: create the admin account (keep it in your password manager)
npm run build && npm run appsmith:build
APPSMITH_EMAIL=... APPSMITH_PASSWORD=... npm run appsmith:import
#   prints APPSMITH_APP_ID; set it in .env so later imports update the same app
```
The import stores `PRODTUS_ACTION_KEY` on the "Prodtus workbench API" datasource (encrypted by
Appsmith). Rotating the key: change it in `.env`, restart n8n, run the import again.

Then share the app with operators only (Appsmith → app → Share). Anyone with access can use
every workbench action.

## Pages
| Page | What it is for |
|---|---|
| Overview | Live KPIs (Twenty + integration log), 14-day sync outcomes, review and attention queues. Numbers that aren't tracked yet are listed as such, never invented. |
| Prospecting queue | Every record from the intake sheet and OpenGTM with its state; filter, search, retry; resolve review items; keep or apply field conflicts. |
| Companies | X3 companies with source and last sync. Add a company (deduplicated by website). Detail panel: edit fields (compare-and-set), notes, contacts (add one), field provenance, conflicts, linked source records, signals and ICP score. |
| Contacts | X3 people with their company. Add a contact (deduplicated by email). Detail panel: edit fields, notes, outreach history, provenance, draft an email. |
| Sidebar search | Finds companies (name, website) and contacts (name, email, job title) from any page. |
| Signals | Buying signals with evidence and confidence (Phase 5 fills it). |
| Workflow centre | Health of Twenty, the State sheet and OpenGTM; allowlisted workflows with last run and Run now; recent runs; records needing a retry. |

## When something looks wrong
| Symptom | Cause | Fix |
|---|---|---|
| "No data yet" on every page | Datasource has no key, or n8n is down | Run the import again; check `docker compose ps n8n` |
| "Could not load this page: … Sheets …" | State sheet unreachable or quota | Wait a minute (60 reads/min); check the service account |
| Companies tile says Unavailable | Twenty is down | The rest of the page still works; check Twenty |
| A button says "Already handled" | The same click was sent twice | Nothing to do: it ran once |
| "Someone changed … in Twenty since this conflict was logged" | CRM value edited after the conflict | Decide in Twenty; the conflict stays open |

## Changing the UI
Edit `appsmith/workbench/workbench.js` / `workbench.css` (design tokens are in
`appsmith/theme/tokens.css`, copied from the brand manual), run `npm run appsmith:build`, import,
and commit both the sources and `appsmith/prodtus-workbench.json`.
