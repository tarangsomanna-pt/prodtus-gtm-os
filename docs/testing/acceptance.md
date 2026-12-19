# Acceptance results — Phases 1 to 4

Run on 2026-12-18 in a local Docker stack: Twenty v2.9.0, n8n 2.50.16 (+ @prodtus/core), Sheets emulator.

| Test (master spec §13) | How | Result |
|---|---|---|
| Valid Apps Script event | e2e | ✅ 202 accepted → succeeded, company + contact in Twenty |
| Invalid HMAC | e2e + unit | ✅ 401, no receipt |
| Expired timestamp | e2e + unit | ✅ 401, no receipt |
| Duplicate event ID | e2e + unit | ✅ 200 duplicate, no Twenty writes |
| Same row via reconciliation + webhook | e2e + unit | ✅ one company; reconcile skips synced row |
| Concurrent duplicate deliveries | unit | ✅ one accepted, one duplicate |
| Missing company domain | e2e + unit | ✅ review_queue, Twenty untouched |
| Existing company | e2e + unit | ✅ matched by domain, no duplicate |
| Blank enrichment value | unit | ✅ verified value kept |
| Conflicting value | e2e + unit | ✅ CRM value kept, conflict recorded |
| Twenty API rate limit / 5xx | unit | ✅ bounded retry; creates not retried after 5xx/timeout |
| Twenty unavailable | e2e + unit | ✅ receipt `failed`, run visible, later delivery succeeds |
| Safe replay | e2e + unit | ✅ duplicate answer, no side effects |
| Repeated failure | unit | ✅ dead_letter after 5 attempts, row shows it |
| Lost write-back | unit | ✅ reconcile repairs the row without reprocessing |
| Apps Script signature ≡ n8n verification | node test | ✅ incl. non-ASCII text and openssl vector |
| Secret scan | CI (gitleaks) | runs on every push |

Totals: 57 unit/flow tests, 4 Apps Script tests, 26 + 16 end-to-end checks — all passing.

## Phase 3: OpenGTM → Twenty sync

Run on 2026-12-18 against a real OpenGTM v4.1.0 (unmodified), n8n 2.50.16 and Twenty v2.9.0
(`./scripts/e2e-opengtm.sh`, 16/16), plus unit tests with an OpenGTM fake.

| Test | How | Result |
|---|---|---|
| Approved row lands in Twenty with enrichment and source | e2e + unit | ✅ company (employees, industry, prodtusSource/Ref) + linked contact |
| Unapproved row | e2e + unit | ✅ not written |
| Row for a company already in Twenty | e2e + unit | ✅ matched by domain, no duplicate, name kept |
| Enrichment disagrees with a hand-set value | e2e + unit | ✅ CRM value kept, conflict recorded; empty field filled |
| Provenance | e2e + unit | ✅ field_provenance rows for enriched fields |
| Re-run | e2e + unit | ✅ processes nothing, no new receipts, no Twenty writes |
| Changed enrichment later | unit | ✅ new key, fills only empty fields |
| No usable domain | unit | ✅ review_queue |
| Paged workbook, one login per run | unit | ✅ |
| Bad OpenGTM credentials | unit | ✅ run fails loudly, not an empty "success" |
| Sync webhook without the action key | e2e | ✅ 401 |
| Twenty custom fields script re-run | manual | ✅ creates 8 fields once, then reports them existing |
| Sheets intake regression after the refactor | e2e | ✅ 26/26 |

## Not yet verified (needs your Google account)
- Real Google Sheets API (auth, quotas) — the emulator implements the same subset of v4.
- The Apps Script relay running inside Google (triggers, LockService, UrlFetchApp) — its pure
  functions are tested; the trigger/queue code needs one live run (docs/runbooks/google-setup.md §4).
- HTTPS exposure of the webhook.

## Phase 4: Appsmith workbench

Run on 2026-12-18 against Appsmith CE v2.8.3, n8n 2.50.16, Twenty v2.9.0, OpenGTM v4.1.0 and the
Sheets emulator. `./scripts/e2e-workbench.sh` 14/14; unit tests 72; pages checked in headless
Chrome after `npm run appsmith:import` (screenshots of all five pages, one action and one run).

| Exit criterion / spec item | How | Result |
|---|---|---|
| Overview, Prospecting queue, Accounts, Signals, Workflow centre | browser | ✅ all five render live data in the Prodtus design system |
| Live data sources | e2e + browser | ✅ Twenty, State sheet, OpenGTM health; no sample data |
| Manual trigger and run status | e2e + browser | ✅ Run now (with confirmation) runs reconciliation, run appears with trigger "workbench" |
| Error, empty and loading states | unit + browser | ✅ Twenty down → tile "Unavailable", page still loads; empty states explain what fills them |
| Daily review without editing the sheet | e2e + unit + browser | ✅ resolve/dismiss review items, keep/apply conflicts, retry stopped records |
| Idempotent actions, verified before success | unit + e2e | ✅ same request_id → duplicate; read-back before "done" |
| Apply conflict never clobbers a newer CRM edit | unit | ✅ refused when Twenty changed since logging |
| Allowlisted actions only | unit + e2e | ✅ unknown actions, unknown views, non-runnable workflows rejected |
| No secrets in client JS | review | ✅ key on the Appsmith datasource (encrypted), not in the export |
| Works in n8n's hardened runner | unit | ✅ bad input with Error.prototype frozen; transport no longer uses undici |

Fixed while testing: n8n's runner froze `Error.prototype`, so zod's error object and undici's
socket errors could crash an execution. Validation errors are now read defensively and the HTTP
transport uses node:http with keep-alive off.

## Phase 5: ICP scoring and signals

Run on 2026-12-18 against the same local stack. `./scripts/e2e-opengtm.sh` 23/23 (adds ICP inputs,
signals and scoring through n8n), `./scripts/e2e-workbench.sh` 14/14, Sheets e2e 26/26, unit tests 87.

| Exit criterion / spec item | How | Result |
|---|---|---|
| Fixtures: high fit, low fit, missing, conflicting, disqualified | unit | ✅ A, D, insufficient_data, mixed with both sides explained, disqualified with score kept |
| Missing data is unknown, not zero | unit | ✅ unknown components excluded from coverage; < 60% → "Not enough data" |
| Suppression overrides | unit | ✅ domain suppression → band "suppressed" |
| Versioned rules, every score explained | unit + e2e | ✅ rule version and reasons stored in the State sheet and in Twenty |
| Idempotent scoring, verified writes | unit + e2e | ✅ unchanged inputs write nothing; a CRM write that doesn't stick is a failure; edited scores are repaired |
| Signals stored with evidence, deduplicated | unit + e2e | ✅ second sync stores no duplicate; near duplicates go to review |
| Review actions | unit + browser | ✅ Keep / Dismiss possible duplicates, Rescore ICP from the account page |

## Phase 6: Outbound and approvals

Run on 2026-12-18. `./scripts/e2e-outbound.sh` 17/17 against real n8n and Twenty with the Brevo
fake; unit tests 103; Outbound page checked in headless Chrome.

| Exit criterion / spec item | How | Result |
|---|---|---|
| Outbound without approval is blocked | unit + e2e | ✅ draft and pending messages refused; edits after approval void it; tampered text caught at send |
| Unsubscribed contact blocked from all sends | unit + e2e | ✅ email, domain, Twenty flag and disqualified/suppressed ICP band all block; nothing reaches the provider |
| Provider webhook duplicate handled idempotently | unit + e2e | ✅ re-delivered event dropped; events never move a message backwards |
| Outcomes recorded | unit + e2e | ✅ delivered/bounced/complained/unsubscribed from events; replied/meeting/not interested by hand; audit log |
| One send per approval | unit | ✅ three simultaneous sends → one email; unknown results wait for a person |
| Grounded brief, AI facts marked | unit + browser | ✅ every fact has a source; enrichment values marked unverified; no generated facts |
| Kill switch | unit | ✅ sending off → approvals work, sends refused |

## Phase 7: Hardening and handover

| Exit criterion / spec item | How | Result |
|---|---|---|
| Retry and dead-letter | unit (existing + new) | ✅ bounded retries on 429/5xx; no retry of unsafe writes; dead letter after 5 failures; operator release |
| Rate limits and pagination | unit | ✅ 130 companies/people read in 60-record pages; 429s ridden out; persistent 429 fails visibly |
| Backup / restore | live + unit | ✅ State sheet round trip with identical checksums; Twenty pg_dump restored with equal counts; corrupt / non-empty / newer-schema refused |
| Secret scan | gitleaks | ✅ no leaks in history or exported app/workflows; CI job in place |
| Auth review | doc | ✅ [security review](../security/review.md), with accepted weaknesses listed |
| MCP | live | ✅ Twenty MCP answers on /mcp; read-only role created; key creation documented |
| Runbooks | doc | ✅ deploy, backup/restore, troubleshooting, credential rotation, failed-event replay |
| Known gaps | doc | ✅ [roadmap](../plan/roadmap.md) |

## arm64 (Oracle Cloud Ampere A1), 2026-12-19
Checked with QEMU emulation on an amd64 host:
- Twenty v2.9.0, n8n 2.50.16, Appsmith CE v2.8.3, Postgres 16, Redis 7, nginx and Node 22 publish
  official linux/arm64 images. Reacher v0.10.0, which is optional and off by default, is
  amd64-only.
- `prodtus/n8n` built for arm64. Inside it, `node` reported `arm64` and loaded `@prodtus/core`
  (`DEFAULT_ICP_RULES.version` = `icp-v2`).
- OpenGTM v4.1.0: the migrate, api (including the Bun web build), worker and scheduler targets
  built for linux/arm64.
- The OpenGTM browser service build stopped at pulling `ghcr.io/astral-sh/uv`, because the sandbox
  network blocks GitHub's blob host. That is not an architecture problem: the uv image is
  multi-arch, and all 70 locked Python packages have linux-arm64 wheels. Confirm it with the first
  real build on the VM.
