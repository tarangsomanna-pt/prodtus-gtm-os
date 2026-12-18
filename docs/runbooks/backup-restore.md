# Backup and restore

Three things hold state. Back up all three daily and before any upgrade.

| What | How to back up | How to restore |
|---|---|---|
| Twenty (the CRM) | `docker compose exec -T twenty-db pg_dump -U twenty -Fc default > twenty-$(date +%F).dump` | Stop `twenty-server` and `twenty-worker`, then `docker compose exec -T twenty-db pg_restore -U twenty -d default --clean --if-exists < file.dump`, start them again |
| Prodtus State sheet | `node scripts/state-backup.mjs backups/state-$(date +%F).json` (also: Google Sheets version history) | Create a fresh spreadsheet, share it with the service account, `PRODTUS_STATE_SPREADSHEET_ID=<new> node scripts/setup-sheets.mjs`, then `node scripts/state-restore.mjs file.json`; point `.env` at the new id and restart n8n |
| n8n | The workflows are in Git (`automation/n8n/workflows`). Back up the `n8n-data` volume for credentials and execution history: `docker run --rm -v prodtus_n8n-data:/d -v $PWD:/b alpine tar czf /b/n8n-$(date +%F).tgz -C /d .` | Restore the volume, or re-import from Git with `./scripts/import-workflows.sh` |
| Appsmith | The app is in Git (`appsmith/prodtus-workbench.json`). Users and the datasource key live in the `appsmith-stacks` volume; back it up like n8n's | `npm run appsmith:import`, then re-enter the datasource key |
| OpenGTM | Its own Postgres (see the OpenGTM docs) | Same |

Keep backups off the host (for example an encrypted bucket) for 30 days. Backup files contain
contact data: treat them like the CRM.

`state-restore` refuses a spreadsheet that already has rows, checks each tab's checksum before
writing and the row counts after.

## Tested
2026-12-18, local stack: State backup (15 tabs, 210 rows) restored into a fresh spreadsheet with
identical checksums; Twenty `pg_dump` restored into a scratch database with the same company (34)
and person (20) counts. Unit tests cover corrupt, non-empty and newer-schema refusals.
