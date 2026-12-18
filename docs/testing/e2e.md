# End-to-end test (local)

Runs the real n8n workflows against a real Twenty, with the Sheets emulator standing in for Google.

```bash
# stack up as in docs/runbooks/local-setup.md, with the emulator settings in .env
./scripts/import-workflows.sh
./scripts/e2e.sh          # DOCKER="sudo docker" ./scripts/e2e.sh if needed
```

What it checks (`test/e2e/run-e2e.mjs`): accepted → succeeded; one company + linked contact in
Twenty; row write-back; duplicate event and Apps Script retry are no-ops; bad HMAC, stale
timestamp, tampered body, unknown sheet are rejected with no receipt; missing domain goes to
review; existing company matched with its name kept and a conflict recorded; reconciliation
processes a missed row once and a second run does nothing; with Twenty stopped, the event is
accepted, the receipt ends `failed` (no false success) and the run is visible.
