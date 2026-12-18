# Credential rotation

| Secret | Where | Rotate |
|---|---|---|
| `PRODTUS_HMAC_SECRET` | `.env` + Apps Script property | Set the new value in both, restart n8n. Events signed with the old secret in flight are rejected and retried by the relay. |
| `PRODTUS_ACTION_KEY` | `.env` + Appsmith datasource | Update both, restart n8n. |
| `TWENTY_API_KEY` | Twenty → Settings → APIs | Create new key, update `.env`, restart n8n, revoke the old key. |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Google Cloud → service account keys | Add a new key, update `.env`, restart n8n, delete the old key. |
| `N8N_ENCRYPTION_KEY`, `TWENTY_ENCRYPTION_KEY` | `.env` | Do not rotate casually: they encrypt stored data. Follow each product's documented procedure. |
| `BREVO_API_KEY` | Brevo → SMTP & API | Create a new key, update `.env`, restart n8n, delete the old key. |
| `PROVIDER_WEBHOOK_TOKEN` | `.env` + Brevo webhook custom header | Update the Brevo webhook header first (Brevo can hold only one value, so expect a few 401s that Brevo retries), then `.env`, restart n8n. |
| Twenty MCP key | Twenty → Settings → APIs & Webhooks | Keys expire (90 days by default). Create a new one with the "Assistant (read-only)" role, update the assistant, revoke the old one. |
| `OPENGTM_PASSWORD` | OpenGTM user settings | Change it in OpenGTM, update `.env`, restart n8n. |
