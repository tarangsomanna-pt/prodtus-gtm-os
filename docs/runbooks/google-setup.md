# Google setup (service account, spreadsheets, Apps Script)

## 1. Service account (for n8n)
1. Google Cloud console → new project "prodtus-gtm" → enable **Google Sheets API**.
2. IAM → Service accounts → create `prodtus-n8n`. No project roles needed.
3. Keys → add JSON key. Put the JSON (one line, or base64) in `.env` as `GOOGLE_SERVICE_ACCOUNT_JSON`.
   Store the downloaded file in your password manager and delete it from disk.

The account can open only spreadsheets shared with its email.

## 2. Spreadsheets
1. Create **Prodtus State** (empty). Share with the service account email as **Editor**. Share with
   operators as **Viewer** only. Copy its ID (the part of the URL between `/d/` and `/edit`) into
   `PRODTUS_STATE_SPREADSHEET_ID`.
2. Create (or pick) the **intake** spreadsheet. Share with the service account as **Editor**.
   ID → `PRODTUS_INTAKE_SPREADSHEET_ID`; tab name → `PRODTUS_INTAKE_TAB` (default "Prospect Intake").
3. `node scripts/setup-sheets.mjs` creates all State tabs and the intake header with a
   `ready_to_sync` checkbox column. It prints the two allowlist lines for `.env`.

## 3. Apps Script relay (bound to the intake spreadsheet)
1. Intake spreadsheet → Extensions → Apps Script. Create files matching `google-apps-script/src/`
   (`Envelope.gs`, `Relay.gs`) and replace `appsscript.json` (Project Settings → show manifest).
   Or use `clasp push` from `google-apps-script/` (see its README).
2. Project Settings → Script properties:
   - `PRODTUS_WEBHOOK_URL` = `https://<your-n8n-host>/webhook/prodtus/gsheets-intake-v1`
   - `PRODTUS_HMAC_SECRET` = same value as `PRODTUS_HMAC_SECRET` in `.env`
   - `PRODTUS_INTAKE_SHEET` = intake tab name
3. Reload the spreadsheet → **Prodtus → Set up (install triggers)** and approve the scopes.
4. Restrict who can edit the script: script editors can read Script properties.

## 4. Test
Add a row, tick `ready_to_sync`. Within seconds `delivery_status` shows "Accepted by Prodtus" and
`sync_status` shows `synced` with a Twenty link.
