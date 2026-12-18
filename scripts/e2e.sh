#!/usr/bin/env bash
# End-to-end acceptance run against the local stack. See docs/testing/e2e.md.
set -uo pipefail
cd "$(dirname "$0")/.."
DOCKER=${DOCKER:-docker}
set -a; . ./.env; set +a
harness() {
  $DOCKER run --rm --network prodtus -v "$PWD":/app:ro -w /app \
    -e PRODTUS_HMAC_SECRET="$PRODTUS_HMAC_SECRET" -e TWENTY_API_KEY="$TWENTY_API_KEY" node:22-alpine node test/e2e/run-e2e.mjs "$@"
}
reconcile() {
  $DOCKER run --rm --network prodtus curlimages/curl:8.11.1 -s -X POST \
    -H "x-prodtus-action-key: $PRODTUS_ACTION_KEY" http://n8n:5678/webhook/prodtus/gsheets-reconcile-v1/run | head -c 600; echo
}
status=0
out=$(harness main); rc=$?; echo "$out" | grep -v '^CTX'; [ $rc -eq 0 ] || status=1
read -r _ missed domain <<<"$(echo "$out" | grep '^CTX')"
echo "--- running gsheets_reconcile_v1"; reconcile
harness after-reconcile "$missed" "$domain" || status=1
echo "--- running gsheets_reconcile_v1 again"; reconcile
harness after-second-reconcile "$missed" || status=1
echo "--- Twenty outage: stopping twenty-server"
$DOCKER compose stop twenty-server >/dev/null
harness outage | grep -v '^CTX' || status=1
$DOCKER compose start twenty-server >/dev/null
for i in $(seq 1 60); do $DOCKER compose exec -T twenty-server curl -sf http://localhost:3000/healthz >/dev/null 2>&1 && break; sleep 3; done
echo "--- twenty-server restarted"
exit $status
