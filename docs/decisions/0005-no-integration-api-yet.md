# 0005 — No separate integration API for Phases 1–2

Date: 2026-12-18 · Status: accepted

n8n serves as the backend: signed webhook for Apps Script, keyed webhook for manual runs
(`X-Prodtus-Action-Key`), and the State sheet for status. Appsmith (Phase 4) will call only
allowlisted webhooks through server-side datasources. Revisit if per-user authorisation is needed
that n8n cannot express.
