#!/usr/bin/env bash
# End-to-end check of the OpenGTM -> Twenty sync against the local stack. See docs/testing/e2e.md.
set -uo pipefail
cd "$(dirname "$0")/.."
DOCKER=${DOCKER:-docker}
set -a; . ./.env; set +a
$DOCKER run --rm --network prodtus -v "$PWD":/app:ro -w /app \
  -e TWENTY_API_KEY="$TWENTY_API_KEY" -e PRODTUS_ACTION_KEY="$PRODTUS_ACTION_KEY" \
  -e OPENGTM_URL="$OPENGTM_URL" -e OPENGTM_USERNAME="$OPENGTM_USERNAME" -e OPENGTM_PASSWORD="$OPENGTM_PASSWORD" \
  -e OPENGTM_SYNC_WORKBOOKS="$OPENGTM_SYNC_WORKBOOKS" -e PRODTUS_STATE_SPREADSHEET_ID="$PRODTUS_STATE_SPREADSHEET_ID" \
  node:22-alpine node test/e2e/run-opengtm-e2e.mjs
