# OpenGTM → Twenty sync (`opengtm_prospect_sync_v1`)

See ADR 0006 for the why. Code: `packages/core/src/opengtm.ts`, n8n node `automation/n8n/code/opengtm-sync.js`.

## Setup
1. In OpenGTM, create a user for the sync (editor role in the workspace that owns the workbooks).
2. Pick the workbooks to sync and how rows get approved:
   - add a column such as `approved` (values listed under Column mapping count as yes), then
     `OPENGTM_SYNC_WORKBOOKS=<workbookId>:approved`; or
   - keep a separate "Approved for CRM" workbook and list it without a column.
3. Create the Twenty custom fields once with an admin key:
   `TWENTY_ADMIN_API_KEY=... node scripts/setup-twenty.mjs`, then set `TWENTY_CUSTOM_FIELDS_READY=true`.
4. Set `OPENGTM_URL` (as reachable from the n8n container), `OPENGTM_USERNAME`, `OPENGTM_PASSWORD`,
   optional `OPENGTM_WORKSPACE_ID`, restart n8n, run `./scripts/import-workflows.sh`.

## Column mapping
Matched case-insensitively against row data and enrichment cells (an enrichment cell's `value` is used).

| Prodtus field | OpenGTM column names |
|---|---|
| company name | company, company_name, organization, account_name |
| website / domain | website, domain, company_domain, company_website, url |
| email | work_email, email, contact_email, verified_email |
| contact name | full_name, name, contact_name, person_name (or first_name + last_name) |
| title | title, job_title, role, position |
| employees | employees, employee_count, headcount, company_size |
| company LinkedIn | company_linkedin, company_linkedin_url, linkedin_company |
| industry | industry, sector |
| description | description, company_description, summary |
| email status | email_status, email_verification, email_verified |

Spaces and case are ignored, so "Work Email" matches `work_email`. Approval values counted as yes:
true, yes, y, 1, approved, approve, ✓, x, ok, go.

The full list is `DEFAULT_OPENGTM_FIELD_MAP`.

## What gets written
- Company matched by normalised domain (website or non-freemail email domain); person by email.
  No domain → `review_queue`, nothing written to Twenty.
- Name, employees, LinkedIn, industry, description: filled only if empty in Twenty; a different
  existing value is kept and logged in `conflicts`.
- `prodtusSource=opengtm`, `prodtusSourceRef="<workbook name>#<row id>"`, `prodtusLastEnrichedAt`.
- One `event_receipts` row per (row, content) and one `workflow_runs` row per run.

## Operating it
- Manual run: `POST /webhook/prodtus/opengtm-sync-v1/run` with header `x-prodtus-action-key`.
  Returns `{processed, already_synced, not_approved, duplicate, dead_letter, failed, results}`.
- A row that fails 5 times is `dead_letter`; fix the cause, then follow
  `docs/runbooks/failed-event-replay.md` (same receipts as Sheets intake).
- Up to 40 rows are processed per run, keeping Twenty under its 100 requests/minute limit.
