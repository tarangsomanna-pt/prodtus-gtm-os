# Working rules for this repository

Read `docs/plan/poc-plan.md` and `docs/decisions/` before changing architecture.

- Foundations: OpenGTM (enrichment/signals), Twenty (CRM, system of record), Appsmith (UI, Prodtus
  design system), n8n (workflows), Apps Script (thin Sheets relay), MCP. Google Sheets "Prodtus
  State" spreadsheet is the integration database (integration state only, never CRM data).
- Never patch or fork upstream apps. Talk to them through their APIs.
- Business logic goes in `packages/core` with tests. Code nodes in `automation/n8n/code` stay thin.
  After editing them run `npm run workflows:build` and commit the regenerated JSON.
- Every mutating path needs an idempotency key and must not report success before it is verified.
  A 202 from n8n means accepted, not done.
- Never overwrite a non-empty CRM value with an empty or different one; record a conflict.
  Never match on name alone.
- No secrets, real contact data or spreadsheet IDs in Git. Use synthetic data in tests.
- The Sheets emulator and Twenty fake are test doubles: never wire them into a real deployment.
- Check `npm test`, `npm run typecheck`, `npm run workflows:check` before pushing.
