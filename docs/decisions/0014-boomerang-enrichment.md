# 0014: X3 companies are enriched through Boomerang automatically

Date: 2026-12-30. Status: accepted.

## Context
The owner wants Boomerang to enrich everything in X3, at zero cost and without paid AI keys. Earlier
runs failed because providers timed out before the self-hosted search existed, and one column needed an
AI key. Only UAE and India are targets for now; US and Europe records wait in X3 as `LATER_MARKET`.

## Decision
`boomerang_enrichment_v1` (Hive, every 5 minutes, `packages/core/src/boomerangEnrich.ts`):
- Companies whose `prodtusMarket` is in `SETTINGS.markets` get a row in the Boomerang workbook
  "X3 enrichment (free sources)", found by its name and created when missing.
- Unfinished rows are run in batches of 60, one batch at a time.
- Finished rows fill **empty** X3 fields: LinkedIn, description, city, founding year. The record is read
  again just before the write. The homepage tool check and funding news (ADR 0011) run in the same step.
- Each company is refreshed once a week (`prodtusLastEnrichedAt`). Provenance and runs go to the State sheet.
- It uses the existing sync user (`OPENGTM_USERNAME`), never a person's account.

The Code node carries the module bundled by `scripts/build-workflows.mjs`, so it runs on the core library
already deployed. To include US and Europe, add `'LATER_MARKET'` to `SETTINGS.markets`.

## What is kept out of X3
A 16-company sample showed that some free providers guess:
- headcount ("200+" read from page copy) and founding year from page text (the copyright year): not collected;
- LinkedIn from web search and job boards guessed from the name can belong to a namesake: shown in
  Boomerang only.

## Funding news is held for review
On the first pass 5 of 14 headlines were about a namesake, and each one raised an ICP score. New funding
news is therefore stored as `possible_duplicate`, the existing review status: Prodtus One > Signals >
"Possible duplicates" offers Keep and Dismiss, and scoring ignores a signal until it is kept. A dismissed
headline is not filed again. `SETTINGS.holdFundingNews: false` turns this off.

## Consequences
Boomerang's `tech_stack` column stays empty until `TECH_STACK_WEBSITE_FETCH_ENABLED=1` is set in
OpenGTM's `.env`; the homepage check covers it meanwhile. Free sources rarely give headcount, funding or people for
10-30 person firms; Claude research fills those fields.
