# Acceptance results — Phases 1 to 3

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
