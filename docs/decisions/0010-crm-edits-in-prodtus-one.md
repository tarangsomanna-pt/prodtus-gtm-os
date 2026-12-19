# 0010: Everyday CRM edits in Prodtus One

Status: accepted (2026-12-19), master workbench milestone M1.

## Context

The owner asked for one master tool that combines the CRM and the GTM stack. Prodtus One (the
Appsmith workbench) becomes that tool for the everyday 80%; X3 (Twenty) stays the system of record
and keeps deep admin (custom objects, imports, permissions). See `docs/plan/master-workbench.md`.

## Decision

Prodtus One edits X3 only through the workbench API (`workbench_api_v1` in Hive) and
`packages/core/src/crm.ts`, never with X3 credentials in the browser.

- **Compare-and-set edits.** The edit form sends, per field, the value it showed (`from`) and the
  new value (`to`). If X3 holds something else now, nothing is written: the person sees the
  current value and decides again. This is a person's explicit, informed overwrite, so it is not a
  sync conflict; automated syncs still never overwrite non-empty values (ADR 0002, `fieldPolicy`).
- **Allowlisted fields.** Companies: name, website, employees, industry, HQ country, LinkedIn,
  description. Contacts: first and last name, email, phone, job title, city, LinkedIn, company.
  Scores, sources and do-not-contact flags are written only by their workflows.
- **Identity keys stay unique.** Creates dedupe on the website domain (companies) or email
  (contacts), never on name. An edit cannot move a website or email onto a second record.
- **Verified writes.** Success is reported only after X3 is read back and holds the new values.
  Each written field gets a `field_provenance` row with `source_system = prodtus_one`, and each
  action an `audit_log` row; actions are idempotent on `request_id`.
- **Notes** are X3 notes (`notes` + `noteTargets`), so they show in both tools. A note that cannot
  be attached is deleted again rather than left orphaned.

## Consequences

- People can work a deal day to day without opening X3; X3's own UI still works and wins any race
  (the slower writer is told and nothing is overwritten).
- Clearing an optional field is allowed from the form, since a person sees the old value first.
- Deals, tasks (M2) and prospecting (M3) follow the same pattern.

## Addendum: names inside the engine tools

The owner asked for X3, Boomerang and Hive to show inside those tools too. `infra/brand` is an
nginx layer between Caddy and each app. It adds one script and, for Hive, one stylesheet to the HTML
pages; in the browser they relabel visible text, tooltips, tab titles and logos. No app code or image
is changed, so upgrades are unaffected, and Hive's webhooks bypass the layer. Licences: internal use
only (owner confirmed 2026-12-19); the notices stay credited on Prodtus One's About page. Some
labels built deep into n8n's editor (for example node names in its catalogue) may still say n8n.
