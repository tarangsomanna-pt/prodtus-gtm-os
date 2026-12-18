# Acceptance results — Phases 1 and 2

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

Totals: 48 unit/flow tests, 4 Apps Script tests, 26 end-to-end checks — all passing.

## Not yet verified (needs your Google account)
- Real Google Sheets API (auth, quotas) — the emulator implements the same subset of v4.
- The Apps Script relay running inside Google (triggers, LockService, UrlFetchApp) — its pure
  functions are tested; the trigger/queue code needs one live run (docs/runbooks/google-setup.md §4).
- HTTPS exposure of the webhook.
