# Decisions taken while the owner was away, and questions for them

The owner went offline on 2026-12-18 and asked for the build to continue through Phase 7. Where a
choice would normally go to them, it was made here, recorded, and is reversible.

## Decisions taken
| # | Phase | Decision | Why | Easy to change? |
|---|---|---|---|---|
| D1 | 4 | Each Appsmith page is one Custom widget drawn with the Prodtus design system; Appsmith's own nav is hidden (ADR 0007). | Native Appsmith widgets and fonts can't meet the brand manual. | Yes: the data API is separate from the UI. |
| D2 | 4 | Anyone with access to the Appsmith app can use every workbench action. | Appsmith CE has no per-page roles. | Needs Appsmith Business, or a role check in n8n per user. |
| D3 | 4 | Operators can apply a proposed value from a conflict to Twenty, after a confirmation, only if the CRM value is unchanged. | Spec: never overwrite silently; an explicit human choice is the approval. | Yes: one action in the allowlist. |
| D4 | 4 | "Contacts with verified email", "Pipeline", "Overdue next steps" show as "Not tracked yet". | No verification provider configured; opportunities come in Phase 6. | Fills in as later phases land. |
| D5 | 5 | ~~ICP targets in `icp-v1` are placeholders.~~ Replaced 2026-12-19 by the owner's ICP in `icp-v2` (see answers below, ADR 0008). | No ICP definition in the spec or project files. | Yes: `ICP_RULES_JSON`, no deploy. |
| D6 | 5 | Accounts with less than 60% of the score backed by data get "Not enough data" instead of a letter. | Spec: missing data is unknown, not zero. | Yes: `minCoverage` in the rules. |
| D7 | 5 | Scoring overwrites its own Twenty fields (score, band, reasons). | They are computed outputs, not CRM data; marked "Do not edit". | Yes. |
| D8 | 5 | Signals are deduplicated over 30 days; near matches (60% shared title words) go to review; only signals from the last 90 days count. | Spec asks for URL + entity + category + window dedupe with review for uncertain cases. | Yes: constants in `signals.ts`. |
| D9 | 6 | Brevo is the one provider (ADR 0009). | Simple API key, custom webhook headers, echoes our message id. Spec lists it first. | Yes: `OutboundProvider` adapter. |
| D10 | 6 | The author may approve their own message unless `OUTBOUND_REQUIRE_SECOND_APPROVER=true`. | Small team; approval is still a separate explicit step bound to the exact text. | Yes: env setting. |
| D11 | 6 | Sending is off by default (`OUTBOUND_SENDING_ENABLED`). | Spec: no default autonomous sending. | Yes. |
| D12 | 6 | Drafts come from a template filled with brief facts, not from an LLM. | No model key configured; spec wants AI only where it clearly helps. | Yes: draft text is just a field. |
| D13 | 6 | Unknown send results are never retried automatically; a person checks the provider log. | Brevo has no idempotency key; a retry could double-send. | No (safety rule). |
| D14 | 7 | Assistants get read-only CRM access through Twenty's own MCP server, not a custom one. | Native, permission-aware, no extra service. | Yes. |
| D15 | 7 | Deployment target in the runbook is one Docker VM behind Caddy, with only webhook paths public. | Simplest thing that is secure for a small team. | Yes. |

## Owner's answers (2026-12-19)
Questions were renumbered when asked; answers are filed against the questions below.

| Question | Answer | Applied |
|---|---|---|
| Ideal customer (4) | UAE and India only (UK dropped), 10-30 employees, recently funded, niche B2B SaaS that doesn't use a tool in our category yet. | `ICP_RULES_V2` / `icp-v2` is the new default: geography UAE + India, size 10-30 ideal (5-50 acceptable), funding signals in the last 180 days weigh most, and `technology.mode: "lacks"` rewards companies without a CRM/GTM platform. |
| Decision-makers (5) | CEO, CTO, CPO, head of IT, head of business, recently appointed VPs, directors. | `contactCoverage.titleKeywords` in icp-v2. "Founder" kept because at 10-30 staff the CEO is often titled that. "Recently appointed" can't be read from a title: it shows up as a leadership_change signal (8 points). |
| Email provider and sender (6) | Brevo as the default. Domain: prodtus.com. | Brevo stays (D9). Sender guidance in outbound.md: a prodtus.com address, ideally on a sending subdomain. Sending stays off until a test send works. |
| Second approver (7) | Self-approval is fine. | D10 unchanged (`OUTBOUND_REQUIRE_SECOND_APPROVER=false`). |
| Pitch sentence (8) | Prodtus is tool-neutral and doesn't collude with tool vendors. | `DEFAULT_PITCH` in outbound.ts, used when `OUTBOUND_PITCH` is empty. |
| Consent fields (9) | Not needed: only UAE and India are targeted. | No consent fields. Revisit before targeting the UK or EU. |
| Conflicts from the workbench (2) | Keep the option. | D3 unchanged. |
| Workbench access (1) | Anyone the owner shares access with, during the pilot. | D2 unchanged; access is managed by sharing the Appsmith app. |
| Trusting workbench users (11) | Accepted for the pilot. | Security review #1 stays an accepted risk until an auth proxy is added. |
| Workbench URL (3) | prodtus.com. | deploy.md suggests `gtm.prodtus.com` (workbench), `crm.prodtus.com`, `hooks.prodtus.com`. |
| Hosting (10) | Still open: a host with a free trial, or the owner's own machine. | Pending. |

## Questions (as first asked)
1. Who should have access to the workbench, and should anyone be read-only? (D2)
2. Should operators be allowed to apply conflict values to Twenty from the workbench, or only from Twenty itself? (D3)
3. Which Appsmith URL will operators use (hostname for HTTPS)? Needed before real deployment.
4. Who is the ideal customer? Please confirm or correct the D5 targets: industries, company size, countries, revenue range, tools they use, and any industries or countries you never sell to.
5. Which job titles count as decision-makers for contact coverage? (Default: founder, CEO, chief, head of, VP, director, revenue, growth, sales, marketing.)
6. Which email provider do you want to use, and from which sender address and domain? (Brevo is built; the domain needs SPF/DKIM/DMARC set up in the provider.)
7. Should a second person always approve outbound messages? (D10)
8. What one sentence should the draft template use to describe Prodtus (`OUTBOUND_PITCH`)?
9. Do you need consent / lawful-basis fields on contacts (for example for UK/EU prospects) before any send?
10. Where should this run (cloud VM provider and region), and who will hold the server and backup access?
11. Is it acceptable that every workbench user is trusted to approve and send until an auth proxy is added? (security review #1)
