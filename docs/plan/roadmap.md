# Known gaps and next steps

## Not verified live (needs the owner's accounts)
- Real Google Sheets API and the Apps Script relay in Google (all tests used the emulator).
- A real OpenGTM deployment with real enrichment providers (tests used a local OpenGTM v4.1.0 with
  synthetic rows).
- A real Brevo account: sending and webhooks were tested against a Brevo test double built from
  Brevo's documented API.
- Creating the read-only MCP API key (Twenty requires a signed-in admin).

## Gaps in the POC
| Gap | Impact | Next step |
|---|---|---|
| Audit actor comes from the Appsmith client | Approvals are only as strong as trust in workbench users | Appsmith Business or an auth proxy (security review #1) |
| ICP targets are placeholders | Scores don't reflect the real ICP yet | Owner confirms targets → `ICP_RULES_JSON` |
| Replies aren't detected automatically | Operators record replies by hand | Brevo inbound parsing or a mailbox connector |
| Opportunities, tasks, next actions not in the workbench | Pipeline lives only in Twenty | People, Opportunities and Activities pages (spec §10 items 3, 6, 7) |
| No Integrations/health or Settings page | Health shows inside the Workflow centre | Split out when settings become editable |
| No consent / lawful-basis fields | Needed before emailing UK/EU contacts at scale | Person fields + a send gate |
| Spec workflows not built: `crm_hygiene_daily_v1`, `daily_gtm_digest_v1`, `integration_health_check_v1`, Slack alerts | Fewer proactive alerts | Add as scheduled n8n workflows on the same core library |
| Google Sheets as the integration database | Fine to a few thousand rows a tab; Sheets API quota is 60 writes/min/user | Move `packages/core`'s `StateStore` to Postgres when volume grows; the interface is already isolated |
| One email provider | — | Another `OutboundProvider` adapter |

## Suggested order after go-live
1. Owner answers [open-questions.md](open-questions.md); set ICP rules and outbound settings.
2. Google setup and a real Brevo account; run the deploy runbook's verification.
3. Auth proxy for Appsmith; narrower Twenty role for n8n.
4. People / Opportunities pages, daily digest, hygiene workflow.
