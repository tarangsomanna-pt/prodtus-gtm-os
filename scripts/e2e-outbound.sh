#!/usr/bin/env bash
# End-to-end check of Phase 6 against the local stack and the Brevo fake. See docs/testing/e2e.md.
set -uo pipefail
cd "$(dirname "$0")/.."
DOCKER=${DOCKER:-docker}
set -a; . ./.env; set +a
$DOCKER run --rm --network prodtus -v "$PWD":/app:ro -w /app \
  -e TWENTY_API_KEY="$TWENTY_API_KEY" -e PRODTUS_ACTION_KEY="$PRODTUS_ACTION_KEY" -e PROVIDER_WEBHOOK_TOKEN="$PROVIDER_WEBHOOK_TOKEN" \
  -e PRODTUS_STATE_SPREADSHEET_ID="$PRODTUS_STATE_SPREADSHEET_ID" \
  node:22-alpine node test/e2e/run-outbound-e2e.mjs
