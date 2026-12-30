# 0015: Automated GTM flow, email in Boomerang, opens tracked by our own patch

Date: 2026-12-31. Status: accepted (built; email sending is off).

## Context
The owner wants companies and signals to turn into campaigns by themselves, at zero cost and with little
Claude use. Email steps run from Hive and X3 were rejected as too fragmented: a campaign is a 4-mail
sequence and its results must be visible in one place, opens and replies included.

## Decision
- **Boomerang's own sequencer sends the mails.** One sequence per campaign category, created as a draft.
- **`gtm_flow_v1` (Hive, `packages/core/src/gtmFlow.ts`) only passes data**: signals to companies,
  companies to people, people to enrolments, results back. It never starts a sequence.
- **LinkedIn, WhatsApp and call steps are X3 tasks**, written from campaign steps kept in X3.
- **One place for results**: the Campaigns page in Prodtus One, reading Boomerang's per-mail numbers and
  X3's tasks and enrolments.
- **Signals age.** Full strength on day 0, half at the end of the shelf life, nothing after it. Shelf
  life in days: hiring 45, funding 180, YC batch 180, launch 60, expansion 90, new leader 90, other 30.

## Boomerang patch (the exception to "never patch upstream")
The owner asked on 2026-12-31 for opens to be built into Boomerang's source. The change is a patch file,
not a fork: `infra/opengtm/patches/0001-open-tracking.patch` for v4.1.0, applied before the build
(`docs/runbooks/opengtm-patches.md`). It adds:
- a signed 1x1 image in the HTML part (`OUTREACH_TRACK_OPENS`), whose address holds no name or email;
- the public route `GET /api/outreach/open/{token}`, which stamps `outreach_sends.opened_at` once. The
  send's status stays `sent`, because every sending limit counts that status;
- campaign tags on links to our own sites (`OUTREACH_UTM_HOSTS`), for Google Analytics;
- `GET /api/outreach/performance`: sent, opened, replied, bounced and failed per mail and per sequence, and
  `/performance/people`: what each enrolled person did, so tasks can react to it;
- `POST /api/outreach/sequences/{id}/stop-person`: ends one person's remaining mails when they answered on
  LinkedIn or by phone;
- a refusal to start a sequence whose text still contains `[Placeholder`.

Reply detection was already in Boomerang (IMAP polling); a reply stops the remaining mails.

OpenGTM is AGPL-3.0. Everyone who uses our modified copy must be able to get this source, so the About
page links to the patch.

## Consequences
- Opens are an estimate. Apple Mail loads images without a person reading, and mail apps that block images
  hide real opens. Loads within ten seconds of sending are ignored as scanners. Replies are the reliable number.
- An OpenGTM upgrade needs the patch applied again; `git apply --check` shows whether it still fits.

## Campaigns page

`gtm_flow_v1` copies Boomerang's results per mail into two X3 campaign fields (`emailResults`,
`emailResultsAt`). The Campaigns page in Prodtus One reads only X3, so opening it never uses up
Boomerang's five sign-ins a minute. Numbers are at most one flow run (10 minutes) old. Site visits stay
"not connected" until there is a Google Analytics property to read.
