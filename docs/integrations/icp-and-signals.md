# ICP scoring and signals

## Where the inputs come from
| Score input | Twenty field | OpenGTM column names accepted |
|---|---|---|
| Employees | `employees` | employees, employee_count, headcount, company_size |
| Industry | `industry` | industry, sector |
| HQ country | address country, else `prodtusHqCountry` | country, hq_country, company_country, headquarters_country |
| Revenue (USD) | `prodtusAnnualRevenueUsd` | annual_revenue, revenue, estimated_revenue ("$12.5M", "800k", "1,200,000") |
| Headcount growth % | `prodtusHeadcountGrowthPct` | headcount_growth, employee_growth, growth_12m ("25%") |
| Technologies | `prodtusTechnologies` | technologies, tech_stack, technology (text or list) |
| Contacts | people linked to the company | — |
| Signals | State `signals` tab | see below |

Run `node scripts/setup-twenty.mjs` once to create the fields (idempotent).

## Signal columns
Any of: `funding`, `funding_round`, `hiring`, `job_postings`, `leadership_change`, `new_executive`,
`expansion`, `technology_change`, `product_launch`, `partnership`, `news`, `recent_news`, `intent`,
or `signal_<category>`. Optional siblings: `<col>_url`, `<col>_date`, `<col>_confidence` (0-1, a
percentage, or high/medium/low). A cell may also be an object `{value|title, url, date, confidence}`
or a list of them, and a `signals` column may hold a JSON list with a `category` per item.
"no", "none", "n/a" and empty cells are ignored. Future dates are clamped to today.

## Changing the rules
The default is `ICP_RULES_V2` (`icp-v2`): UAE and India, 10-30 staff (5-50 acceptable, over 250
disqualified), niche B2B SaaS, funding in the last 180 days, and no GTM/CRM tool yet
(`technology.mode: "lacks"`: HubSpot, Salesforce, Zoho CRM, Pipedrive and similar count against a
company; Mailchimp-style starter tools are partial). Decision-makers: founder, CEO, CTO, CPO, head of
IT, head of business, VP, director.

To change it, copy `ICP_RULES_V2` from `packages/core/src/icp.ts` into JSON, change targets or weights, bump
`version`, and set `ICP_RULES_JSON` on the n8n container. Every account is rescored at the next
hourly run because the version is part of the input hash. Bad JSON makes the run fail visibly in the
Workflow centre.

## Workbench
- Accounts list: ICP band and score. Account detail: the reasons, coverage, rule version, and
  "Rescore ICP".
- Signals page: filters, evidence links, and Keep / Dismiss for possible duplicates.
- Overview: "ICP-qualified accounts" = latest band A or B.
