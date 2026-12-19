# 0012: Branded tool emails through a mail relay

Date: 2026-12-19. Status: accepted.

## Context
X3 (Twenty), Hive (n8n) and Prodtus One (Appsmith) send invites and notifications from their own
templates: vendor names, logos, "What is Twenty?" blurbs and vendor footer links. The owner wants
Prodtus branding. The browser brand layer (infra/brand) cannot reach email, and we do not patch or
fork the apps.

## Decision
- The tools send SMTP to `mail-relay` (infra/mail-relay, internal Docker network only, port 2525).
- The relay parses each message, runs `brandEmail()` from `packages/core/src/mailBrand.ts`, and sends
  it to the real relay (Brevo, `SMTP_*` in `.env`). The app gets its SMTP OK only after Brevo
  accepted the message; an upstream failure is a 451 so the app retries.
- `brandEmail()` detects the tool from template markers and only then rewrites: vendor names in
  visible text, subject and text part (Twenty → X3, n8n → Hive, Appsmith → Prodtus One); the vendor
  logo image becomes the tool's on-light lockup PNG served by the brand layer
  (`/__prodtus/tools/<tool>/`), and n8n's attached logo is dropped; vendor links point to prodtus.com;
  Twenty's blurb and footer become one Prodtus line. Invite and reset links, addresses and other
  content are untouched. Mail no tool template produced passes through unchanged.
- Logs record tool, recipient count and the upstream reply, never addresses or content.

## Consequences
A vendor template change can slip a phrase past the rules; the tests pin the current shapes.
Only the Brevo password lives in `.env`; the apps hold a dummy internal login.
