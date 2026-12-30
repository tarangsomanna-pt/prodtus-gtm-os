# Boomerang (OpenGTM) patches

Our changes to OpenGTM live in `infra/opengtm/patches/` and are applied to a clean v4.1.0 checkout.
Database: no migration (the `opened_at` column already exists).

```bash
cd /home/prodtus/opengtm
git describe --tags                                   # expect v4.1.0
P=../prodtus-gtm-os/infra/opengtm/patches/0001-open-tracking.patch
git apply --check "$P" && git apply "$P"
grep -q '^OUTREACH_TRACK_OPENS=' .env || printf '%s\n' \
  'OUTREACH_TRACK_OPENS=1' 'OUTREACH_UTM_HOSTS=prodtus.com' >> .env
grep "^OUTREACH_PUBLIC_BASE_URL=" .env   # must be https://boomerang.prodtus.com; set it if it is empty
# note the current image ids first (docker images | grep opengtm), so the old build can be put back
docker compose -f docker-compose.yml -f ../prodtus-gtm-os/infra/opengtm/compose.prodtus.yml up -d --build api-go worker-go
```

Check, without sending anything:

```bash
curl -si https://boomerang.prodtus.com/api/outreach/open/check.gif | head -5      # 200, image/gif, no-store
curl -s -o /dev/null -w '%{http_code}\n' https://boomerang.prodtus.com/api/outreach/performance   # 401
```

Leave `AUTOMATIONS_ENABLED` as it is. Sending starts only when the owner says so.

Undo: `git apply -R "$P"` and build again.

Tests (in the OpenGTM checkout, against a throwaway Postgres):
`go test ./internal/smtpmail ./internal/outreachtoken` and
`go test -tags integration ./internal/outreachsend ./internal/outreachstore ./internal/api -run 'Open|Stats|Sequence'`.
