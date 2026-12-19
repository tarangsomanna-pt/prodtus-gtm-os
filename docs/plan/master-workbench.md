# Master workbench: one tool for CRM and GTM

Owner decision (2026-12-19): make the Prodtus workbench the single tool operators use. It brings
CRM work, prospecting and enrichment, scoring, signals and outbound together under one login, in the
Prodtus design system. Twenty, OpenGTM and n8n keep running as engines behind it. The scope agreed
with the owner is the everyday 80% of the work. Deep CRM administration stays in Twenty.

## What stays the same
- **Systems of record.** Twenty remains the system of record for CRM data; the workbench does not
  store CRM data. Sheets holds integration state only.
- **One write path.** Every write goes through n8n's keyed `workbench_api_v1` into `packages/core`,
  with an idempotency key, an audit-log entry, and success reported only after a read-back.
- **No silent overwrites.** A change is never saved over a value someone else changed since the
  screen loaded. Instead the save shows "changed by someone else" with both values. This is
  compare-and-set on the value that was displayed, which is how CLAUDE.md's no-overwrite rule
  applies to a human edit.
- **No upstream changes.** No upstream app is patched or forked. Everything goes through their
  APIs.

## Pages after the change
| Page | New or changed | What it does |
|---|---|---|
| Overview | changed | KPIs plus "My next steps" (due and overdue tasks) and the open pipeline value |
| Search | new | Global search box in the sidebar across companies, contacts and deals |
| Companies | changed (was Accounts) | List with filters (ICP band, owner, source, country). Detail: edit fields, contacts, deals, notes, tasks, timeline, ICP reasons, signals, field provenance, conflicts. "New company" with domain dedupe |
| Contacts | new | List and detail: edit name, title, email, phone and LinkedIn, change company, do-not-contact, notes, tasks, draft email |
| Deals | new | Pipeline board by stage (drag or a stage menu) and a list. Detail: amount, close date, stage, company, contact, notes and tasks. New deal from a company |
| Tasks | new | Everyone's or my tasks; create, complete, reassign; links to the company, contact or deal |
| Prospecting | changed (was Prospecting queue) | **Find:** run an OpenGTM discovery from the ICP (UAE and India, 10-30 staff, SaaS) or a free query. **Enrich:** enrich selected rows. **Review:** approve into the CRM, which uses today's sync with its dedupe and conflicts. The intake-sheet queue stays as a tab |
| Signals | same | Plus "Create task" from a signal |
| Outbound | same | Plus "log reply as note" and "create deal from a reply" |
| Workflow centre | same | |

Notes and tasks use Twenty's own objects (`notes` and `tasks`, linked through `noteTargets` and
`taskTargets`), so they show up in Twenty too.

## Stays in Twenty (opened rarely, by the owner)
- Data model and custom fields, and roles and permissions.
- Workspace settings, imports and exports, and API keys.
- Email and calendar sync, Twenty workflows, and saved custom views and layouts.

## One login
- **Operators** get an Appsmith account only, by invitation; self sign-up is already off. The
  workbench talks to Twenty and OpenGTM through n8n with service keys, so operators need no
  Twenty or OpenGTM accounts.
- **Who did it.** Every write records which workbench user made it (`actor` in the audit log).
  Twenty shows the API key as the author, so the workbench timeline shows the person.
- **Hiding the engines.** When milestones 1 to 3 are live, `crm.` and `opengtm.` stop being
  public: Caddy will answer them only for the owner's IP, or behind basic auth. The admin can still
  reach them over an SSH tunnel.

## Milestones (each one shipped, tested and deployed before the next)
1. **Companies and contacts:** edit with compare-and-set; create with dedupe by domain or email,
   never by name alone; notes; global search. **Done 2026-12-19** (ADR 0010).
2. **Deals and tasks:** pipeline board, deal detail, tasks page, plus "My next steps" and the
   pipeline KPIs on the Overview (replacing two "Not tracked yet" tiles).
3. **Prospecting from OpenGTM:** start a discovery (`POST /api/collect`), enrich rows
   (`/api/lead/{id}/enrich`, workbook runs), show progress, approve into the CRM.
4. **One login:** lock down the public `x3.` and `boomerang.` hostnames, write a runbook for inviting
   an operator, and run a final end-to-end check on the server.

Every milestone adds unit tests in `packages/core`, an e2e run against the real Twenty and OpenGTM
locally, and screenshots for review.

## Risks
- **Rate limits.** Twenty allows 100 requests a minute. The lists page through results and are
  cached briefly in n8n, and edits are single requests.
- **Discovery limits.** OpenGTM discovery depends on its configured data providers. With none
  configured, Find returns little; that's a provider setup task, not a workbench one.
- **Appsmith CE has no per-page roles.** Every operator can do everything (D2), which is
  acceptable for the pilot.
