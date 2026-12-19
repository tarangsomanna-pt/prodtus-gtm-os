# Deploying the POC

Cloud-specific steps: [gcp.md](gcp.md) (current choice) or [oracle-cloud.md](oracle-cloud.md).

One Linux VM with Docker runs Twenty, n8n and Appsmith; OpenGTM runs as its own Compose project
(it needs ~4 GB RAM on its own). Google Sheets and Brevo are SaaS. Target size: 4 vCPU / 16 GB RAM /
80 GB disk for everything on one host, or 2 vCPU / 8 GB without OpenGTM.

## 1. Host
- Ubuntu 24.04 LTS, Docker Engine + Compose plugin, automatic security updates.
- Firewall: inbound 22 (your IP only), 80 and 443. Nothing else. Every container port in
  `docker-compose.yml` is bound to 127.0.0.1.
- A reverse proxy with TLS in front (Caddy is simplest). Example `Caddyfile`:

```
x3.prodtus.com        { reverse_proxy 127.0.0.1:3020 }
one.prodtus.com        { reverse_proxy 127.0.0.1:8080 }
hive.prodtus.com {
  # Only the webhook paths are public. The n8n editor is not.
  @hooks path /webhook/prodtus/gsheets-intake-v1 /webhook/prodtus/provider-events-v1
  handle @hooks { reverse_proxy 127.0.0.1:5678 }
  respond 404
}
```

Reach the n8n editor over an SSH tunnel (`ssh -L 5678:127.0.0.1:5678 host`). The workbench calls
n8n inside the Docker network (`http://n8n:5678`), so the workbench webhooks need no public route.

## 2. Configuration
1. `git clone` the repo on the host, `cp .env.example .env`, fill in every value (see comments).
   Generate secrets with `openssl rand -hex 32`. `chmod 600 .env`.
2. Set `N8N_WEBHOOK_URL=https://hive.prodtus.com/`, `TWENTY_PUBLIC_URL=https://x3.prodtus.com`.
   The hostnames are suggestions on the owner's domain (prodtus.com); each needs a DNS A record to the VM.
3. Google: follow [google-setup.md](google-setup.md) (service account, two spreadsheets shared with
   it, Apps Script relay). Never set `GOOGLE_SHEETS_BASE_URL` or `GOOGLE_ACCESS_TOKEN` in production:
   those are for the local emulator.
4. Leave `OUTBOUND_SENDING_ENABLED=false` until a test send to your own address has worked.

## 3. Start
```bash
npm ci && npm run build               # packages/core/dist goes into the n8n image; skip it and the image ships stale logic
docker compose build n8n
docker compose --profile ui up -d
docker compose --profile public up -d brand   # server only: brand layer for x3/boomerang/hive (infra/brand)
node scripts/setup-twenty.mjs          # custom fields (admin API key), then TWENTY_CUSTOM_FIELDS_READY=true
node scripts/setup-sheets.mjs          # State tabs and intake tab
node scripts/setup-twenty-mcp.mjs      # optional: read-only role for assistants
./scripts/import-workflows.sh          # imports and publishes all n8n workflows
npm run appsmith:import                # first Appsmith admin + workbench app (see appsmith.md)
node scripts/health-check.mjs          # every line must be OK
```
Activate the scheduled workflows in n8n (reconciliation, OpenGTM sync, ICP scoring) once the health
check is green.

## 4. Verify on the real stack (synthetic data)
1. Add a row with a made-up company on a `.example` domain to the intake sheet, tick ready. It
   appears in Twenty and the workbench within a minute. Delete it in Twenty afterwards.
2. Workbench → Workflow centre → Run now on ICP scoring: the run shows as succeeded.
3. Outbound: draft to a contact whose email is your own, approve, enable sending, send. Check the
   Brevo log and that "Delivered" arrives in the workbench.

Do not run `scripts/e2e*.sh` against production: they write synthetic records.

## 5. Operate
- Backups: [backup-restore.md](backup-restore.md). Schedule both jobs before go-live.
- Failures: [troubleshooting.md](troubleshooting.md), [failed-event-replay.md](failed-event-replay.md).
- Secrets: [credential-rotation.md](credential-rotation.md).
- Upgrades: versions are pinned in `docker-compose.yml`. Upgrade one product at a time, after a
  backup, and re-run the health check and the step 4 checks.
