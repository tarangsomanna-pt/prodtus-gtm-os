# Outbound: briefs, approvals, sending

## Flow
1. **Accounts → pick a company → Draft email** next to a contact. A brief (facts with sources,
   signals with evidence links, ICP score and reasons, warnings) is saved and a template draft opens
   on the **Outbound** page.
2. Replace every `[bracketed]` part, **Save**, **Submit for approval**.
3. An approver reads the brief and text, then **Approve** (or **Reject** with a note). With
   `OUTBOUND_REQUIRE_SECOND_APPROVER=true` the author can't approve their own message.
4. **Send** (confirmation names the recipient). The gates in ADR 0009 run again first.
5. Provider events update the message: delivered, bounced, spam complaint, unsubscribed.
6. Record the outcome by hand: Replied, Meeting booked, Not interested.

Editing an approved message sends it back to draft. Cancelled messages are never sent.

## Configure Brevo
| Setting (n8n container env) | Value |
|---|---|
| `OUTBOUND_PROVIDER` | `brevo` |
| `BREVO_API_KEY` | API key from Brevo → SMTP & API (keep it only in the n8n env) |
| `OUTBOUND_FROM_EMAIL`, `OUTBOUND_FROM_NAME` | A sender on a domain authenticated in Brevo (SPF/DKIM/DMARC). Owner's domain is prodtus.com; a sending subdomain (for example `hello@mail.prodtus.com`) keeps cold-email reputation away from the main mailbox domain |
| `OUTBOUND_REPLY_TO` | Optional |
| `OUTBOUND_FOOTER` | Optional opt-out line; default asks them to reply "unsubscribe" |
| `OUTBOUND_PITCH` | Optional sentence used by the draft template. Default: the owner's positioning (tool-neutral, no vendor commissions), `DEFAULT_PITCH` in `packages/core/src/outbound.ts` |
| `OUTBOUND_SENDING_ENABLED` | `true` to allow sends. Default off |
| `OUTBOUND_REQUIRE_SECOND_APPROVER` | `true` to forbid self-approval |
| `PROVIDER_WEBHOOK_TOKEN` | 24+ random characters (`openssl rand -hex 24`) |

Webhook (Brevo → Transactional → Settings → Webhooks, or `POST /v3/webhooks`):
- URL: `https://<n8n host>/webhook/prodtus/provider-events-v1`
- Events: delivered, hard_bounce, soft_bounce, blocked, invalid_email, spam, unsubscribed, opened, click
- Custom header: `x-prodtus-webhook-token: <PROVIDER_WEBHOOK_TOKEN>`
- Batched or single events both work. The endpoint answers 200 only after storing; Brevo retries otherwise.

Brevo specifics: no idempotency key on sends (hence the send claim and `send_unknown`), and the
Prodtus message id travels in `X-Mailin-custom`, which Brevo echoes on events.

## Do-not-contact list
Outbound page, bottom. Add an email or domain with a reason; lift with a reason. Unsubscribes,
complaints and hard bounces are added automatically. Every send checks it.

## Local testing
`scripts/e2e-outbound.sh` runs against `test/e2e/brevo-fake-server.mjs`, a test double started as
the `brevo-fake` container. Never point a real deployment at it.
