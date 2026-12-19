#!/usr/bin/env bash
# Creates .env for a server deployment from .env.example: fresh secrets and public URLs on DOMAIN.
# Never overwrites an existing .env. Usage: DOMAIN=prodtus.com bash scripts/server/init-env.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
DOMAIN="${DOMAIN:?set DOMAIN, e.g. prodtus.com}"
[ -f .env ] && { echo ".env exists; leaving it alone."; exit 0; }
hex() { openssl rand -hex "$1"; }
declare -A V=(
  [TWENTY_PG_PASSWORD]="$(hex 24)"
  [TWENTY_ENCRYPTION_KEY]="$(openssl rand -base64 32)"
  [TWENTY_SERVER_URL]="https://x3.$DOMAIN"
  [TWENTY_PUBLIC_URL]="https://x3.$DOMAIN"
  [N8N_ENCRYPTION_KEY]="$(hex 32)"
  [N8N_HOST]="hive.$DOMAIN"
  [N8N_PROTOCOL]="https"
  [N8N_WEBHOOK_URL]="https://hive.$DOMAIN/"
  [APPSMITH_BASE_URL]="https://one.$DOMAIN"
  [PRODTUS_HMAC_SECRET]="$(hex 32)"
  [PRODTUS_ACTION_KEY]="$(hex 32)"
  [PROVIDER_WEBHOOK_TOKEN]="$(hex 24)"
  [OPENGTM_URL]="http://opengtm"
  [OUTBOUND_PROVIDER]="brevo"
  [OUTBOUND_SENDING_ENABLED]="false"
)
umask 077
while IFS= read -r line; do
  key="${line%%=*}"
  if [[ "$line" =~ ^[A-Z0-9_]+= ]] && [ -n "${V[$key]+x}" ]; then printf '%s=%s\n' "$key" "${V[$key]}"; else printf '%s\n' "$line"; fi
done < .env.example > .env
echo "Wrote .env (mode 600) for $DOMAIN. Still to fill in: Google service account and spreadsheet IDs,"
echo "TWENTY_API_KEY, OpenGTM login, Appsmith admin, Brevo key and sender."
