# 0013: Mailbox and calendar sync in X3

Date: 2026-12-19. Status: accepted.

Twenty's own messaging/calendar sync is switched on through configuration only:
`IS_IMAP_SMTP_CALDAV_ENABLED=true` (any IMAP host; prodtus.com mail is GoDaddy, `imap.secureserver.net`)
and, once a Google OAuth client exists, `AUTH_GOOGLE_*`, `MESSAGING_PROVIDER_GMAIL_ENABLED`,
`CALENDAR_PROVIDER_GOOGLE_ENABLED`. Gmail, Calendar and People APIs are enabled in the GCP project
(free). The GCP organisation is a personal one, so the consent screen is External in Testing status:
free, up to 100 test users, but Google sign-ins expire after 7 days. Gmail users who want a permanent
connection use IMAP with an app password. Steps: docs/runbooks/mailbox-sync.md.
