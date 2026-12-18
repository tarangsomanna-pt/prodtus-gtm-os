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

## OpenGTM → Twenty sync

Needs a local OpenGTM v4.1.0 reachable from the `prodtus` network (for example
`docker network connect --alias opengtm prodtus <opengtm-nginx-container>`), `INGEST_API_ENABLED=1`
on OpenGTM, the OPENGTM_* settings in `.env`, and the Twenty custom fields
(`node scripts/setup-twenty.mjs`).

```bash
./scripts/e2e-opengtm.sh
```

It ingests three synthetic rows (approved, unapproved, and one for a company seeded in Twenty with
a hand-set industry), runs the sync twice through the keyed webhook and checks Twenty and the
State sheet: one company per domain, contact linked, unapproved row absent, empty field filled,
hand-set values kept with a conflict recorded, provenance and run rows written, second run a no-op.

## Workbench API (Phase 4)

```bash
./scripts/e2e-workbench.sh
```
Checks the keyed view/action webhooks the Appsmith app uses: wrong key rejected, every view
answers from live data, unknown views/actions and non-allowlisted workflows are refused, Run now
runs reconciliation once (a repeated request is a duplicate) and the run shows up.

The pages themselves were checked in headless Chrome against a local Appsmith (see
docs/runbooks/appsmith.md); that check is manual.

## Outbound (Phase 6)

Start the Brevo test double and point the local n8n at it (local `.env` only):

```bash
docker run -d --name brevo-fake --network prodtus -v "$PWD":/app:ro -w /app node:22-alpine node test/e2e/brevo-fake-server.mjs
# .env: OUTBOUND_PROVIDER=brevo BREVO_API_KEY=local-fake BREVO_API_URL=http://brevo-fake:8098/v3
#       OUTBOUND_FROM_EMAIL=team@prodtus.example OUTBOUND_SENDING_ENABLED=true PROVIDER_WEBHOOK_TOKEN=<random>
docker compose up -d n8n && ./scripts/import-workflows.sh
./scripts/e2e-outbound.sh
```

It drafts from a synthetic contact, checks an unapproved send is refused, approves and sends once,
refuses a resend, posts delivered (twice) and unsubscribed events to the provider webhook, checks the
do-not-contact list and the Twenty flag, and confirms a new approved message to that contact is
blocked with nothing sent.
