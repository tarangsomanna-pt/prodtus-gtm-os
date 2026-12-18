# 0002 — System of record

Date: 2026-12-18 · Status: accepted

- **Twenty** owns companies, people, opportunities, tasks, notes and relationship history.
- **OpenGTM** owns research, enrichment evidence and signals; selected references are copied into Twenty.
- **Google Sheets intake** is an input surface only. After ingestion the sheet is not the CRM.
- **Prodtus State spreadsheet** holds integration state only (receipts, identity map, runs, review
  queue, conflicts, audit). It never stores CRM fields as a competing copy.
- **n8n** owns execution history; the State sheet keeps a summarised run log for the UI.

Matching: company by normalised domain (website, else a non-webmail contact email domain); person by
normalised email. Never by name alone. Ambiguous matches go to `review_queue`.

Field policy: empty values never clear CRM data; existing different values are not overwritten and
are written to `conflicts` for review (packages/core/src/fieldPolicy.ts).
