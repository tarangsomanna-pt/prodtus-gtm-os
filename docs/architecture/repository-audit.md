# Repository and licence audit (Phase 0)

> **Update 2026-12-18:** Tarang chose **OpenGTM to replace Bricks** for discovery, enrichment and signals. The Bricks findings below are kept as the reason. OpenGTM's extension points are summarised in poc-plan.md §1a.

Checked: 2026-12-18. Method: `git ls-remote` for branch/SHA/tags, raw LICENSE files, a shallow clone of Bricks, and the current official docs for Twenty, Google Sheets and Apps Script. Twenty, Appsmith and n8n were not cloned in full (large monorepos); their capabilities below come from their docs and must be re-verified against the pinned image in Phase 1.

## 1. Snapshot

| Foundation | Default branch | HEAD SHA (2026-12-18) | Latest tag seen | Stack | How we run it |
|---|---|---|---|---|---|
| Bricks | `main` | `612f028d2455` | none | React 18 + Vite UI; Next.js 15 API (`api/bricks-api`); PGlite + Drizzle; Mastra agents; Puppeteer | Node 18+ process (no official Docker image); UI self-hosted locally |
| Twenty | `main` | `90fa92607ca9` | `v2.9.0` | NestJS + React, Postgres, Redis | Official Docker Compose image, pinned |
| Appsmith | `release` | `c2f6914de3c8` | `v2.8.3` | Java/Spring + React, embedded MongoDB/Redis in the single image | Official CE Docker image, pinned |
| n8n | `master` | `fbaff53dde9a` | `n8n@2.50.16` (highest tag) | Node/TypeScript | Official Docker image, pinned; Postgres or SQLite for n8n's own data |
| OpenGTM (**selected, replaces Bricks**) | `main` | `d65322edd55e` | `v4.1.0` | Go API + FastAPI, Postgres, Redis, Docker Compose (4 GB RAM) | Official Docker Compose, pinned to v4.1.0 |

## 2. Licences

| Project | Licence | What it means for an internal Prodtus POC |
|---|---|---|
| Bricks | AGPL-3.0-only (`LICENSE`, `package.json`) | Fine to run internally unmodified. If we modify Bricks and let others use it over a network, we must offer them the modified source. Plan: no modifications. |
| Twenty | AGPLv3, plus files marked `/* @license Enterprise */` under a commercial licence, some MIT packages, and a new **"Twenty Application Exception"** (AGPL s.7): code that talks to Twenty only through its published REST/GraphQL APIs, webhooks, SDKs and app platform is not governed by AGPL. | Our n8n workflows and glue code can stay private. Do not enable or rely on Enterprise-marked features (e.g. SSO) without a licence. No source changes planned. |
| Appsmith | Apache-2.0 for Community Edition | Permissive. Some features (SAML/OIDC SSO, granular access control, audit logs, Appsmith Workflows) are Business/Enterprise only. The plan does not depend on any of them. |
| n8n | Sustainable Use License (fair-code, not OSI) for core; `.ee.` files under the n8n Enterprise License | Internal business use is allowed. We must not give customers a hosted workflow editor. Avoid enterprise-only features (e.g. source-control/environments, external secrets, log streaming) unless licensed. Unchanged from the context doc's guardrail. |
| OpenGTM | AGPL-3.0 (n8n node `n8n-nodes-opengtm` is MIT); CLA for contributions | Fine to run internally unmodified; same AGPL network clause if we ever modify it. Our n8n workflows talk to it over its REST API only. |
| Google Apps Script / Sheets | Google Workspace terms, API User Data Policy | Least-privilege OAuth scopes, quotas below. |

**No licence blocker** for the internal POC as specified. Any later client-facing or managed offering needs a fresh review (n8n in particular).

## 3. Extension points and findings

### Bricks — important finding
- Bricks is a **local-first, single-user tool**. Enrichment tables live in the browser (`zustand` `persist` → `localStorage`, key `vibe-sheet-storage`). There is **no server API to read or write enrichment tables**.
- Server-side state exists only for **Deep Research runs** (`/api/deep-research/run`, `/runs/[id]` returns run + messages + records) in local PGlite.
- Stateless backend services n8n can call: `/api/search`, `/api/reader`, `/api/fetch-page`, `/api/validate-email`, `/api/ai/v1` (OpenAI-compatible gateway), `/api/puppeteer`.
- **Security:** the API has **no authentication and sends `Access-Control-Allow-Origin: *`** (stated in its own `THREAT-MODEL.md`). The hosted UI at usebricks.xyz requires disabling Chrome's local-network protection. We must self-host the UI, bind the API to a private network, and put an authenticating reverse proxy in front of it.
- **Consequence for the "Bricks → Twenty adapter":** we cannot pull reviewed rows from Bricks over an API. Practical paths, in order of preference:
  1. Operator exports the reviewed Bricks table (CSV) into a **"Bricks Intake" tab** of the intake spreadsheet, which then flows through the same signed Apps Script → n8n pipeline as manual intake. No Bricks changes.
  2. n8n reads Deep Research run records via `/api/deep-research/runs/{id}`.
  3. n8n uses Bricks' stateless endpoints (search, reader, email validation) as enrichment services inside `company_enrichment_v1`.
- A small upstream contribution (export API + token auth) would be cleaner but is a Bricks code change; not proposed for the POC.
- OpenGTM, by contrast, has server-side persistence, auth, an MCP server and an n8n node. That is a fact for your Bricks-vs-OpenGTM decision, not a recommendation to swap a locked foundation.

### Twenty
- REST and GraphQL Core API (`/rest/`, `/graphql/`) and Metadata API for custom objects/fields. Bearer API keys scoped to a role.
- **Rate limit 100 requests/minute; batch create/update/delete up to 60 records per call**; GraphQL batch upsert.
- Webhooks (signing details to verify in Phase 1 against the pinned version).
- Native **MCP server** at `https://<host>/mcp` (Streamable HTTP; OAuth or API key; self-hosted supported with `SERVER_URL`). Includes record, metadata, merge and destroy tools, so the MCP key must use a restricted role (no destroy/merge).

### Appsmith (CE)
- Datasources: REST API, **native Google Sheets datasource**, JS objects. Credentials stay server-side in the datasource.
- Theming: app theme (primary colour, background, font, border radius, shadow) plus **Custom widget** (sandboxed HTML/CSS/JS iframe). This is how the Prodtus design system gets applied (see plan §9).
- Git-connected export of the app is available in CE.

### n8n
- Webhook node (raw body option for HMAC), Crypto node (HMAC-SHA256), Code node, Google Sheets node (append, append-or-update, lookup, read), HTTP Request, Schedule, Error Trigger, Wait/approval, sub-workflows. Public REST API for executions (used for run status in the Workflow Centre).
- Code-node use of `crypto` needs `NODE_FUNCTION_ALLOW_BUILTIN=crypto`; the Crypto node avoids that.

### Google Sheets API / Apps Script
- Sheets API quotas: **300 read + 300 write requests/min per project; 60 read + 60 write per user per project**; 180 s per request. Comfortable for light volume if we batch reads/writes and cache config.
- Apps Script: simple `onEdit` limits, installable triggers run as the installer, `UrlFetchApp` daily quotas, `LockService`, `PropertiesService`. Edits made by the API or formulas do not fire edit triggers, so the menu action + reconciliation path is required (as the spec says).

## 4. Is a thin integration API needed?
Not for Phase 1–2. n8n can be the backend: Appsmith calls allowlisted n8n webhooks with a per-action key, and reads state from the Sheets state store and n8n's executions API through server-side datasources. Revisit if Appsmith needs per-user authorisation n8n can't express.
