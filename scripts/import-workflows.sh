#!/usr/bin/env bash
# Imports (or updates) the version-controlled workflows into the local n8n and publishes them.
set -euo pipefail
cd "$(dirname "$0")/.."
DOCKER=${DOCKER:-docker}
node scripts/build-workflows.mjs
$DOCKER compose exec -T n8n sh -c 'rm -rf /tmp/wf && mkdir -p /tmp/wf'
for f in automation/n8n/workflows/*.json; do $DOCKER compose cp "$f" n8n:/tmp/wf/ >/dev/null; done
$DOCKER compose exec -T n8n n8n import:workflow --separate --input=/tmp/wf 2>&1 | grep -v "license SDK"
# gtm_flow_v1 and gtm_signal_finder_v1 are left for a person to publish after a first manual run.
for id in PrdtsErrorV1a001 PrdtsIntakeV1a01 PrdtsReconcV1a01 PrdtsOgtmSyncV1a PrdtsWorkbenchV1 PrdtsIcpScoreV1a PrdtsProvEvtV1a1 3H3EVMUsNV84cKym; do
  $DOCKER compose exec -T n8n n8n publish:workflow --id="$id" 2>&1 | grep -E "^Publishing" || true
done
$DOCKER compose restart n8n >/dev/null
echo "Waiting for n8n..."; for i in $(seq 1 60); do curl -sf http://127.0.0.1:5678/healthz >/dev/null && break; sleep 2; done
sleep 5; echo "n8n is up."
