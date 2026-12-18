#!/usr/bin/env bash
# End-to-end check of the workbench API that the Appsmith app calls. See docs/testing/e2e.md.
set -uo pipefail
cd "$(dirname "$0")/.."
DOCKER=${DOCKER:-docker}
set -a; . ./.env; set +a
$DOCKER run --rm --network prodtus -v "$PWD":/app:ro -w /app -e PRODTUS_ACTION_KEY="$PRODTUS_ACTION_KEY" node:22-alpine node test/e2e/run-workbench-e2e.mjs
