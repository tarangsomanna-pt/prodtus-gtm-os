# 0001 — Foundations

Date: 2026-12-18 · Status: accepted

## Decision
| Function | Foundation |
|---|---|
| Discovery, enrichment, signals | **OpenGTM** (replaces Bricks, decided by Tarang on 2026-12-18 after a side-by-side comparison) |
| CRM system of record | Twenty |
| Dashboard / internal UI | Appsmith Community Edition, styled with the Prodtus design system |
| Workflow orchestration | n8n |
| Google Sheets event relay | Google Apps Script |
| Agent access | MCP (Twenty's native MCP; OpenGTM's MCP server) |
| Integration state ("auxiliary database") | Google Sheets (see 0003) |

Each runs as its own upstream app, unmodified. Prodtus code is limited to: the core library loaded by
n8n Code nodes, workflow exports, the Apps Script relay, setup scripts, and Appsmith configuration.

## Why OpenGTM instead of Bricks
Bricks keeps enrichment tables in browser storage with no server API, and its API has no
authentication (see docs/architecture/repository-audit.md §3). OpenGTM has a REST API, a
per-workbook ingest API with idempotency keys, automations with webhooks, and an MCP server.

## Consequences
- OpenGTM's built-in CRM push does not support Twenty; n8n performs Twenty writes.
- OpenGTM's own outreach sequencer stays off; outbound goes through the n8n approval path (Phase 6).
