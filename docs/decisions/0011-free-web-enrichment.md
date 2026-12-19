# 0011: Free web enrichment for ICP data

Date: 2026-12-19. Status: accepted.

## Context
The test companies scored `insufficient_data`: no exact headcount, tech stack or funding date.
Apollo's free plan hides those filters, Crustdata has no credits, and the owner's rule is zero cost.

## Decision
`packages/core/src/webEnrich.ts` (`web_enrichment_v1`, run with `scripts/web-enrich.mjs`):
- **Tech stack**: fetch the company's own homepage and look for CRM / marketing script signatures
  (HubSpot, Salesforce, Pardot, Zoho, Freshworks, Pipedrive, Intercom, Drift, Apollo, Mailchimp,
  Brevo, LeadSquared, Marketo). A page that loads with none of them stores
  `none detected on website`, which the ICP treats as checked (fit under `mode: "lacks"`), not unknown.
  An unreachable site leaves the field empty (unknown).
- **Funding**: Google News RSS, last 180 days. A headline counts only when the company's distinctive
  name is followed directly by a funding verb (raises, secures, bags…; any words in between must be
  part of the company's own name) and the rest names money or a round. It becomes a `funding` signal
  with confidence 0.6 (a headline, not a filing). The first run used a looser rule and produced false
  hits on common-word names; `--recheck-funding` dismisses stored signals that fail the current rule.
- **Headcount band**: a range like `10-30` from the prospect list goes in the new X3 field
  `prodtusEmployeesRange`. The ICP scores a band inside the ideal range as met; it never invents a count.
  The ICP input hash only includes the band when there is one, so existing scores are not churned.
- Fill-empty only. A different non-empty X3 value is kept and a `conflicts` row is written. Each
  written field gets a `field_provenance` row (`source_system` `web_enrichment`).
- About one request a second; results summarised in `workflow_runs`.

## Consequences
Signature detection misses tools loaded only after consent or on other pages, so "none detected"
is a lead, not proof. Headline matching can miss funding news that uses another name.
