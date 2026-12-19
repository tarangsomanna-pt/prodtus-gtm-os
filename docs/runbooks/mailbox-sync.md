# Mailbox and calendar sync in X3

Once a user connects a mailbox, X3 shows every email thread with a known contact on that person's
and company's timeline (sent and received), and calendar meetings with them. Syncing reads mail;
it never sends anything. Each user picks what the team can see.

## Connect a mailbox (each user)
1. In X3: **Settings → Accounts → Emails → + Add account** (or Settings → Accounts → New account).
2. Pick the provider:
   - **IMAP / SMTP / CalDAV** (GoDaddy prodtus.com mailboxes, or any mail host):
     - IMAP host `imap.secureserver.net`, port `993`, SSL on.
     - SMTP host `smtpout.secureserver.net`, port `465`, SSL on (only used if you send from X3).
     - Username: your full email address. Password: your mailbox password.
     - CalDAV: leave empty unless your host gives you a CalDAV address.
   - **Google** (Gmail or Google Calendar): only after the Google sign-in client is set up (below).
3. Choose visibility: *Metadata* (subject and participants only), *Subject*, or *Share everything*.
4. Choose which contacts to create automatically (recommended: *Don't create new contacts* or
   *Only people I've emailed*), so mailing lists don't flood X3.
5. The first sync takes a few minutes; threads then appear on contact and company timelines.

Gmail users can also use the IMAP route with a Google **app password**
(myaccount.google.com → Security → 2-Step Verification on → App passwords),
IMAP host `imap.gmail.com:993`, SMTP `smtp.gmail.com:465`.

## Google sign-in client (admin, once)
APIs already on in project `project-d819fc4b-…`: Gmail, Google Calendar, People.
1. console.cloud.google.com → **Google Auth Platform → Branding**: app name "X3", support email,
   authorised domain `prodtus.com`. Audience: **External**, status **Testing**; add each user's Google
   address under **Test users** (up to 100).
2. **Data access**: add scopes `gmail.readonly`, `gmail.send`, `gmail.compose`, `calendar.events`,
   `profile`, `email`.
3. **Clients → Create client** → Web application, name "X3".
   - Authorised JavaScript origin: `https://x3.prodtus.com`
   - Redirect URIs: `https://x3.prodtus.com/auth/google/redirect` and
     `https://x3.prodtus.com/auth/google-apis/get-access-token`
4. Put the client ID and secret in the server `.env` as `TWENTY_GOOGLE_CLIENT_ID`,
   `TWENTY_GOOGLE_CLIENT_SECRET`, set `TWENTY_GOOGLE_ENABLED=true`, then
   `docker compose up -d twenty-server twenty-worker`.

**Limit (free tier):** an External app in *Testing* status makes Google sign-ins expire after 7 days,
so Gmail users reconnect weekly. Publishing the app with Gmail scopes needs Google's paid security
review, so for permanent Gmail sync prefer the IMAP + app password route above.
