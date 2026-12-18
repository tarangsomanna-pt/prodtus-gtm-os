# Local setup

Needs Docker Compose 2.24+, Node 20+, ~6 GB free RAM (Twenty + n8n; OpenGTM adds ~4 GB in Phase 3).

```bash
cp .env.example .env              # fill in the secrets (openssl rand -hex 32)
npm ci && npm run build           # builds packages/core/dist, which the n8n image includes
docker compose up -d twenty-db twenty-redis twenty-server twenty-worker
docker compose build n8n && docker compose up -d n8n
```

1. **Twenty**: open http://localhost:3020, create the workspace and your account. Settings → Roles:
   create "n8n Integration" (read/update Companies and People, no delete/destroy, assignable to API
   keys). Settings → APIs & Webhooks: create a key with that role → `TWENTY_API_KEY`. Then set
   `TWENTY_SIGN_UP_DISABLED=true` and restart `twenty-server`.
2. **Google**: follow [google-setup.md](google-setup.md), then run `node scripts/setup-sheets.mjs`
   and copy the printed `PRODTUS_ALLOWED_SHEETS` / `PRODTUS_INTAKE_SHEETS` into `.env`.
3. **n8n**: `docker compose up -d n8n` (re-reads .env), open http://localhost:5678, create the owner
   account, then `./scripts/import-workflows.sh` to import and publish the three workflows.
4. **Check**: `node scripts/health-check.mjs` → every line OK.
5. **Expose the intake webhook over HTTPS** for Apps Script (reverse proxy or tunnel to
   `localhost:5678/webhook/prodtus/gsheets-intake-v1`) and set `N8N_WEBHOOK_URL` to that base.

Appsmith (Phase 4): `docker compose --profile ui up -d appsmith` → http://localhost:8080.

## Without Google credentials (development)
Run the Sheets emulator on the `prodtus` network and point n8n at it:
```bash
docker run -d --name sheets-emulator --network prodtus -v "$PWD":/app:ro -w /app node:22-alpine node test/e2e/sheets-emulator-server.mjs
# in .env: GOOGLE_SHEETS_BASE_URL=http://sheets-emulator:8099  GOOGLE_ACCESS_TOKEN=local-emulator
#          PRODTUS_STATE_SPREADSHEET_ID=state-local-0001  PRODTUS_ALLOWED_SHEETS=intake-local-0001:101
#          PRODTUS_INTAKE_SHEETS="intake-local-0001:101:Prospect Intake"
```
The emulator is a test double. It is never used in a real deployment.
