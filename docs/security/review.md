# Auth and secret review (Phase 7, 2026-12-18)

## Entry points
| Entry point | Who calls it | Protection | Checked by |
|---|---|---|---|
| `POST /webhook/prodtus/gsheets-intake-v1` | Apps Script relay | HMAC-SHA256 over timestamp + body, 5-minute window, sheet allowlist, rejected before any write | unit + e2e (bad signature, stale, tampered, unknown sheet) |
| `POST /webhook/prodtus/provider-events-v1` | Brevo | Shared token in `x-prodtus-webhook-token`, constant-time compare, ≥ 24 chars or the endpoint refuses (503) | unit + e2e (wrong token → 401) |
| `POST /webhook/prodtus/workbench-v1/{view,action}`, `…/opengtm-sync-v1/run` | Appsmith server, operators' scripts | `x-prodtus-action-key` (≥ 32 chars, constant-time). Actions are an allowlist with strict schemas; arbitrary workflow ids can't be named | unit + e2e (wrong key → 401, unknown action/view rejected) |
| n8n editor | Engineers | Not exposed publicly (deploy runbook: SSH tunnel); n8n owner account | runbook |
| Appsmith | Operators | Appsmith login; the action key sits encrypted in the datasource, not in the page JS or the export | export grep, gitleaks |
| Twenty MCP | Assistants | API key with the read-only "Assistant" role, 90-day expiry | role created live; key creation needs an admin session |

## Secrets
- All secrets are n8n container environment variables from `.env` (git-ignored, `chmod 600`). None
  are in workflow JSON, the Appsmith export, client JavaScript or Git history: gitleaks over the
  full history and over `appsmith/`, `automation/`, `packages/`, `docs/`, `scripts/`, `test/` found
  nothing; CI runs gitleaks on every push.
- Execution data: n8n keeps no data for successful runs and keeps failed runs (for debugging) for
  14 days (`EXECUTIONS_DATA_MAX_AGE=336`). Failed runs can contain contact fields; restrict n8n
  access accordingly.
- Contact emails are stored in the State sheet only where needed (`outreach`, `suppression`);
  provider events keep a hash. Backups contain contact data: store them encrypted.

## Least privilege
- Google service account: shared on the two spreadsheets only (Sheets scope only).
- Twenty: the n8n key uses an Admin-capable role because Twenty v2.9 doesn't let API keys take the
  Member role; a narrower custom role (read/update companies and people, no delete) is the next
  step. Custom field setup uses a separate admin key, run once.
- Brevo: API key for transactional sends; no marketing/list scope is needed.
- OpenGTM: dedicated n8n user; per-workbook ingest tokens.

## Known weaknesses (accepted for the POC)
1. **The actor in the audit log comes from the Appsmith client** (`appsmith.user.email` is
   evaluated in the browser). Any signed-in Appsmith user could forge it with developer tools, and
   the second-approver rule relies on it. Fix: Appsmith Business (server-side user context) or an
   auth proxy that adds a signed user header. Until then treat every workbench user as trusted.
2. Appsmith CE has no per-page roles: every workbench user can approve and send.
3. One action key serves views and actions; rotate it if a workbench user leaves.
4. The n8n Twenty key is admin-capable (see above).
5. No rate limiting on public webhooks beyond the reverse proxy; add Caddy rate limits if abused.
