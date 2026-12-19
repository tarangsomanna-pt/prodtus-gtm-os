# ADR 0008: Deterministic ICP scoring and OpenGTM signals

Status: accepted (2026-12-18, taken while the owner was away; see open-questions D5–D8)

## Context
The spec (§9.3, §9.4) asks for an explainable 100-point ICP score with versioned rules, missing data
treated as unknown, separate hard disqualifiers and suppression that overrides everything, plus
deduplicated buying signals. OpenGTM v4.1.0 has its own ICP score, but it returns a total with no
reasons and no rule version, so it can't meet "explain why".

## Decision
- **Scoring lives in `packages/core/src/icp.ts`.** Seven components (size 25, industry 15,
  geography 10, revenue and growth 10, technology 15, signals 20, contact coverage 5). Each returns
  met / partial / miss / unknown with a sentence. Unknown scores 0 points and is excluded from
  coverage; below 60% coverage the band is `insufficient_data`, not a low letter. Bands: A ≥ 75,
  B ≥ 55, C ≥ 35, else D. Disqualifiers give the band `disqualified` and keep the score visible.
  Suppression (State `suppression` tab) gives `suppressed`.
- **Rules are data.** Built-in `icp-v2` (the owner's ICP, 2026-12-19; `icp-v1` held placeholder targets) or `ICP_RULES_JSON`, validated
  strictly; invalid JSON fails the run instead of silently using defaults. The rule version is stored
  with every score.
- **Inputs come from Twenty**, the system of record: employees, industry, HQ country (Twenty address,
  else `prodtusHqCountry`), revenue, growth and technologies (new custom fields filled from OpenGTM
  columns, fill-if-empty with conflicts like every other field), people linked to the company, and
  active signals from the State sheet.
- **Storage and idempotency.** `icp_scoring_v1` runs hourly (and from the workbench). A score row is
  appended to `icp_scores` only when the input hash (inputs + rule version + in-window signals)
  changes. The score is then written to Twenty (`prodtusIcpScore`, `Band`, `RuleVersion`, `Reasons`,
  `ScoredAt`) and read back before it counts. If the hash is unchanged but Twenty disagrees, Twenty
  is rewritten (`crm_repaired`).
- **The ICP fields are Prodtus-owned outputs**, so scoring overwrites them. This is the one
  deliberate exception to "never overwrite a different CRM value", like `prodtusSource`. Their field
  descriptions in Twenty say "Do not edit".
- **Signals** are read from OpenGTM category columns (`funding`, `hiring`, `recent_news`,
  `signal_<category>`, ...), their `_url` / `_date` / `_confidence` siblings, object cells and a
  `signals` JSON list. They are stored once the row's company is known. Dedupe: same domain +
  category + canonical URL (or title) within 30 days is skipped; same domain + category within 30
  days with titles sharing ≥ 60% of words is stored as `possible_duplicate` for review. Only `new`
  and `confirmed` signals inside 90 days count towards the score.

## Consequences
- Scores are reproducible and explainable; changing the rules is a reviewed JSON change.
- Companies entered only through the intake sheet get `insufficient_data` until enriched. That is
  intended: they have not been researched.
- Contact coverage needs one people read per run (paged, 60 per call); fine below a few thousand.

## Update 2026-12-19: owner's ICP (icp-v2)
The owner defined the ICP: niche B2B SaaS in the UAE or India, 10-30 staff, recently funded, and not
yet using a tool in the GTM/CRM category. Because Prodtus is tool-neutral and sells the choice and
setup of such tools, the technology component gained `mode: "lacks"`: a known stack with no category
tool is a fit, starter tools are partial, an existing CRM/GTM platform is a miss. Geography weight
rose to 15 and revenue fell to 5 (revenue is rarely known for companies this small). The signal
window is 180 days so a funding round from the last six months counts; funding is worth 16 of 20.
Decision-maker titles follow the owner's list. `icp-v1` stays in code so old scores remain readable.
