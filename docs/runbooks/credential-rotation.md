# Credential rotation

| Secret | Where | Rotate |
|---|---|---|
| `PRODTUS_HMAC_SECRET` | `.env` + Apps Script property | Set the new value in both, restart n8n. Events signed with the old secret in flight are rejected and retried by the relay. |
| `PRODTUS_ACTION_KEY` | `.env` + Appsmith datasource | Update both, restart n8n. |
| `TWENTY_API_KEY` | Twenty → Settings → APIs | Create new key, update `.env`, restart n8n, revoke the old key. |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Google Cloud → service account keys | Add a new key, update `.env`, restart n8n, delete the old key. |
| `N8N_ENCRYPTION_KEY`, `TWENTY_ENCRYPTION_KEY` | `.env` | Do not rotate casually: they encrypt stored data. Follow each product's documented procedure. |
