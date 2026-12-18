# ADR 0009: Outbound briefs, approvals and one provider (Brevo)

Status: accepted (2026-12-18, taken while the owner was away; see open-questions D9–D13)

## Context
Spec Phase 6: grounded research brief, optional provider-agnostic drafts, an approval state machine,
one provider connector, suppression and event ingestion. Exit criteria: a draft cannot be sent
without explicit approval, suppression blocks sends, outcomes are recorded. No default autonomous
bulk sending.

## Decision
- **Messages live in the State sheet** (`outreach`, `briefs`, `outbound_sends`, `outbound_events`),
  as integration state. Twenty keeps the people; only the do-not-contact flag is written back.
- **Brief = evidence, not prose.** Facts come from Twenty fields (with provenance: enrichment values
  are marked unverified), active signals with their URLs, and the latest ICP score and reasons.
  Warnings call out missing scores, missing signals, unverified facts and suppression.
- **Drafts are templates**, filled from the brief and marked as such; `[bracketed]` placeholders
  block submission. No LLM is called (none is configured, and the spec wants AI only where it
  materially helps). A model can later write the draft text; it cannot touch approval or sending.
- **State machine** in `outbound.ts`. Approval binds to a hash of subject + body; any edit sends the
  message back to draft. One-to-one only: there is no bulk send action.
- **Send gates, re-checked at the moment of sending:** approved and hash unchanged, second approver
  rule, `OUTBOUND_SENDING_ENABLED`, provider configured, no placeholders, not on the do-not-contact
  list (email or domain), Twenty person not flagged, account ICP band not disqualified/suppressed.
  A gate failure marks the message `blocked` and nothing is sent.
- **One send per approved content:** claim-by-append in `outbound_sends`. Brevo has no idempotency
  key, so a send whose result is unknown (timeout, 5xx, crash) becomes `send_unknown` and is never
  retried automatically; a person checks the Brevo log and records sent / not sent.
- **"Sent" means the provider accepted it.** Delivery, bounces, complaints and unsubscribes arrive
  via `provider_event_ingestion_v1`, authenticated by a shared token in a custom header, stored once
  per event, and only move a message forward. Unsubscribe, spam and hard bounce add an email
  suppression and set `prodtusDoNotContact` on matching Twenty people (only if empty). Lifting a
  suppression never clears the Twenty field: a person does that in Twenty.
- **Brevo first** (transactional API, custom headers on webhooks, simple API key). The interface is
  `OutboundProvider` (send + parseEvents); another provider is one adapter.
- **Replies** are recorded by an operator (Replied / Meeting booked / Not interested); inbound reply
  parsing is out of POC scope.

## Consequences
- Every outbound step is in `audit_log` with the actor's Appsmith identity.
- With the kill switch off (the default), approvals still work and nothing leaves.
- Contact emails are stored in the `outreach` tab (needed to send); provider events keep only a hash.
