# 0004 — n8n Code nodes backed by a tested core library

Date: 2026-12-18 · Status: accepted

## Context
The intake path needs HMAC verification, schema validation, idempotency claims, normalisation,
field-policy merges and careful retry rules. Expressing that with dozens of visual nodes is hard to
test and easy to break.

## Decision
- Logic lives in `packages/core` (TypeScript, Zod, unit-tested), bundled to one CommonJS file.
- A thin custom image (`infra/n8n/Dockerfile`) adds that file to the official n8n image; Code nodes
  `require("@prodtus/core")` (allowed by `NODE_FUNCTION_ALLOW_EXTERNAL`). n8n is not forked or patched.
- Each workflow keeps a few named steps (verify+claim, reply, process) so runs stay readable in n8n.
- Secrets are environment variables on the n8n container (Code nodes cannot read n8n credentials).
  `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` is required for this; editor access must be restricted to
  Prodtus engineers, since anyone who can edit a Code node can read those variables.
- Successful execution data is not saved (`saveDataSuccessExecution: none`) so contact data is not
  kept in n8n; failures are kept for diagnosis.

## Trade-offs
Less visual than native Sheets/HTTP nodes; the State sheet and Twenty are the operator-facing record.
If the team prefers native nodes later, the core library still provides the tested functions.
