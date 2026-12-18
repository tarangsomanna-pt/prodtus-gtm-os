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

## Questions for you
1. Who should have access to the workbench, and should anyone be read-only? (D2)
2. Should operators be allowed to apply conflict values to Twenty from the workbench, or only from Twenty itself? (D3)
3. Which Appsmith URL will operators use (hostname for HTTPS)? Needed before real deployment.
