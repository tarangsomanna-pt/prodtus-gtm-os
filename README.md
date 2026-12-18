# Prodtus GTM OS

Internal proof of concept of Prodtus's Boutique GTM Operating System: Google Sheets intake, n8n
workflows, Twenty as the CRM, OpenGTM for enrichment and signals, Appsmith as the operator UI
(styled with the Prodtus design system), and a Google Sheets "State" spreadsheet as the
integration database.

This repository holds only Prodtus glue code and configuration. The upstream apps run unmodified.

## Status
- **Phases 1–2 done:** local stack, signed Sheets → Apps Script → n8n → Twenty intake, idempotency,
  reconciliation, error handling. See [acceptance results](docs/testing/acceptance.md).
- **Phase 3 done:** approved OpenGTM rows sync into Twenty with enrichment, provenance and conflict
  logging, sharing the intake's matching and idempotency ([how it works](docs/integrations/opengtm-twenty.md)).
- **Phase 4 done:** Appsmith workbench in the Prodtus design system: Overview, Prospecting queue,
  Accounts, Signals, Workflow centre ([runbook](docs/runbooks/appsmith.md), ADR 0007).
- **Phase 5 done:** explainable ICP scoring (versioned rules, reasons, disqualifiers, suppression)
  and deduplicated buying signals from OpenGTM ([how it works](docs/integrations/icp-and-signals.md), ADR 0008).
- **Phase 6 done:** grounded briefs, template drafts, approval state machine, Brevo connector,
  provider events and a do-not-contact list that blocks every send ([how it works](docs/integrations/outbound.md), ADR 0009).
- **Phase 7 done:** backup/restore tested, retry/pagination/rate-limit tests, secret scan, read-only
  MCP role, [deploy](docs/runbooks/deploy.md), [backup](docs/runbooks/backup-restore.md) and
  [troubleshooting](docs/runbooks/troubleshooting.md) runbooks, [security review](docs/security/review.md),
  [known gaps and roadmap](docs/plan/roadmap.md).
- Decisions taken while the owner was away, and questions for them: [open questions](docs/plan/open-questions.md).
- Plan: [docs/plan/poc-plan.md](docs/plan/poc-plan.md).

## Layout
| Path | What |
|---|---|
| `packages/core` | TypeScript library used by n8n Code nodes: envelope schema, HMAC, identity, idempotency, field policy, Sheets + Twenty clients, intake and reconcile flows |
| `automation/n8n/code` | Code-node source; `scripts/build-workflows.mjs` generates `automation/n8n/workflows/*.json` |
| `google-apps-script` | The intake relay bound to the intake spreadsheet |
| `infra/n8n` | Official n8n image + the core library (no fork) |
| `docker-compose.yml` | Twenty, n8n, Appsmith (profile `ui`) |
| `scripts` | setup-sheets, health-check, import-workflows, e2e |
| `docs` | architecture, decisions, licensing, integrations, runbooks, testing |

## Quick start
See [docs/runbooks/local-setup.md](docs/runbooks/local-setup.md). In short:
```bash
cp .env.example .env    # fill in
npm ci && npm run build && npm test
docker compose up -d && ./scripts/import-workflows.sh
node scripts/health-check.mjs
```

## Commands
| | |
|---|---|
| `npm test` | Unit + flow tests (core) and Apps Script tests |
| `npm run typecheck` | TypeScript |
| `npm run workflows:build` / `workflows:check` | Regenerate / verify workflow exports |
| `./scripts/e2e.sh` | End-to-end against the local stack |
