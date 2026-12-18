# 0007 — Appsmith workbench: one branded Custom widget per page, one keyed API

Status: accepted, 2026-12-18 (Phase 4). Owner was offline; decision taken under their standing
instruction to use the Prodtus design system and to keep going. Listed in docs/plan/open-questions.md.

## Context
The spec requires Appsmith as the UI and the owner requires the Prodtus design system (brand manual
v3: Night Ink ground, one citron signal per view, Unbounded + Instrument Sans, hairlines, pill
buttons, status pills with icon and word). Appsmith CE themes only offer a primary colour, a
background, a radius, a shadow and a fixed font list (no Unbounded or Instrument Sans), and native
widgets cannot be restyled to match the manual. Appsmith must not hold secrets in client JS, and
must not reach arbitrary n8n workflows.

## Decision
- Each Appsmith page (Overview, Prospecting queue, Accounts, Signals, Workflow centre) is one
  full-width **Custom widget** rendering the page with the design system's own `tokens.css`,
  `components.css` (the manual's `pt-` components) and embedded fonts. Appsmith still provides
  login, pages, URLs, queries, the datasource and the server-side execution of every request.
  The Appsmith nav bar is hidden; the widget draws the Prodtus glass menu bar and calls
  `navigateTo()` through a widget event.
- The app theme (`appsmith/theme/appsmith-theme.json`) sets Night Ink background, citron primary and
  no shadows, so nothing native shows through in a different style.
- Data comes from one n8n workflow, `workbench_api_v1`, with two keyed webhooks: `view`
  (read-only) and `action` (allowlist: resolve review item, resolve conflict, release a failed
  record for retry, run an allowlisted workflow). The key lives on the Appsmith REST datasource as
  an API-key header, encrypted by Appsmith and absent from exports. Logic is in
  `packages/core/src/workbench.ts` with tests.
- Every action is idempotent on a `request_id` generated per click (audit_log), reports success
  only after reading the change back, and records the Appsmith user as actor. Applying a
  proposed value refuses if the CRM value changed since the conflict was logged.
- The app is source-controlled as generated code: `npm run appsmith:build` produces
  `appsmith/prodtus-workbench.json` from `appsmith/workbench/*` and `appsmith/theme/*`; CI fails if
  it is stale. `npm run appsmith:import` imports, sets the datasource key and publishes.

## Consequences
- Editing the UI means editing `appsmith/workbench/*.js|css`, not dragging widgets in Appsmith.
  Changes made in the Appsmith editor are overwritten by the next import.
- Actor identity is Appsmith's logged-in user as sent by the page; Appsmith CE has no per-page
  roles, so anyone with app access can use every action. Restrict app sharing accordingly.
- The widget iframe grows with its content; dialogs and toasts are placed beside the last click.
- Appsmith CE shows a small "Built on Appsmith" badge; removing it needs a paid plan.
