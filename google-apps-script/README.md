# Apps Script intake relay

Bound to the intake spreadsheet. Sends one signed event per ready row to n8n
(`docs/integrations/apps-script-n8n.md`). Install steps: `docs/runbooks/google-setup.md` §3.

- `src/Envelope.gs` — pure functions (canonical data, hash, envelope, HMAC, validation, retry
  classification). Tested in Node against the core library: `npm test`.
- `src/Relay.gs` — menu, installable edit trigger, delivery log (`Integration_Log`), retries.
- Scopes: current spreadsheet only, external requests, trigger management.

With clasp: `npm i -g @google/clasp && clasp login && clasp clone <scriptId> --rootDir src`, copy the
files in, then `clasp push`. `.clasp.json` is git-ignored.
