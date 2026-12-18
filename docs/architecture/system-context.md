# System context

```text
        Operators (browser)
              │
     ┌────────┴─────────┐                         ┌──────────────────────┐
     │ Appsmith CE      │── keyed webhooks ──────▶│ n8n (+ @prodtus/core) │
     │ (Phase 4)        │◀── reads State sheet ───│ gsheets_intake_v1     │
     └──────────────────┘                         │ gsheets_reconcile_v1  │
                                                  │ global_error_handler  │
┌──────────────────────┐  signed POST (HMAC)      └───┬──────────┬────────┘
│ Intake spreadsheet   │─────────────────────────────▶│          │
│ + Apps Script relay  │◀──── status write-back ───────┤          │ REST
└──────────────────────┘                               │          ▼
                                                       │   ┌──────────────┐
                              Sheets API (service acct)│   │ Twenty CRM   │
                                                       ▼   │ system of    │
                                        ┌────────────────┐ │ record       │
                                        │ Prodtus State  │ └──────────────┘
                                        │ spreadsheet    │
                                        └────────────────┘
OpenGTM (Phase 3): enrichment + signals, reached by n8n over REST/ingest API.
```

Trust boundaries: Apps Script → n8n (HMAC + timestamp + allowlist); n8n → Google (service account
limited to two shared files); n8n → Twenty (API key on an API-key role); Appsmith → n8n (action key,
server-side only).
