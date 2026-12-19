import { createHash, randomUUID } from "node:crypto";
import { normaliseDomain, normaliseEmail } from "./identity";
import { latestScores, suppressionFor, companyDomain } from "./icpScoring";
import type { ProcessDeps } from "./intake";
import type { OutboundProvider, ProviderEvent } from "./providers";
import type { Row } from "./sheets";
import { activeSignals } from "./signals";
import type { TwentyCompany, TwentyPerson } from "./twenty";

/**
 * Outbound preparation and approvals (master spec Phase 6, ADR 0009).
 *
 * Status machine (one row per message in the State `outreach` tab):
 *
 *   draft ──submit──▶ pending_approval ──approve──▶ approved ──send──▶ sent ──events──▶ delivered
 *     ▲                    │ reject                    │                │              bounced / complained / unsubscribed
 *     └──── edit ◀─────────┴───────── edit ◀───────────┘                └──mark──▶ replied / meeting_booked / not_interested
 *   any open state ──cancel──▶ cancelled        approved ──send (suppressed)──▶ blocked
 *   send: provider refused ▶ send_failed (fix, approve again)   provider timeout/5xx ▶ send_unknown (a person checks)
 *
 * Rules that no path can skip:
 * - Approval is bound to the exact subject and body (content_hash). Any edit voids it.
 * - Sending re-checks approval, the kill switch, suppression (email, domain, Twenty person flag)
 *   and the ICP band (disqualified / suppressed) immediately before the provider call.
 * - One send per approved content, enforced by a claim-by-append in `outbound_sends`. A claim that
 *   never finished is reported as unknown and never retried automatically.
 * - A provider "accepted" is recorded as sent, not delivered; delivery comes from provider events.
 */

export const OUTBOUND_OPEN = new Set(["draft", "pending_approval", "approved", "rejected", "send_failed"]);
const OUTCOME_RANK: Record<string, number> = { sent: 1, delivered: 2, bounced: 3, complained: 3, unsubscribed: 3, replied: 4, meeting_booked: 5, not_interested: 4 };

export type OutboundConfig = {
  provider?: OutboundProvider;
  /** Kill switch. Off by default: nothing leaves without OUTBOUND_SENDING_ENABLED=true. */
  sendingEnabled: boolean;
  /** When true, the person who drafted a message cannot approve it. */
  requireSecondApprover: boolean;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
  footer: string;
  /** One sentence on what Prodtus offers, used by the draft template. */
  pitch?: string;
};

export const DEFAULT_FOOTER = "If you'd rather not hear from us, reply \"unsubscribe\" and we won't contact you again.";

export function outreachHash(subject: string, body: string): string {
  return createHash("sha256").update(JSON.stringify([subject.trim(), body.trim()])).digest("hex").slice(0, 32);
}
export const emailHash = (email: string) => createHash("sha256").update((normaliseEmail(email) ?? email).toLowerCase()).digest("hex").slice(0, 16);

// ── Brief ────────────────────────────────────────────────────────────────────────────────────────

export type BriefFact = { label: string; value: string; source: string; verified: boolean };
export type Brief = {
  company: { id: string; name: string; domain: string };
  contact?: { id: string; name: string; title: string; email: string };
  facts: BriefFact[];
  signals: Array<{ category: string; title: string; url: string; observedAt: string; confidence: number }>;
  icp?: { score: number; band: string; ruleVersion: string; reasons: string[] };
  warnings: string[];
  generatedAt: string;
};

/**
 * A grounded brief: only facts already held in Twenty or the State sheet, each with its source.
 * Values written by an enrichment sync are marked unverified; values with no Prodtus provenance were
 * entered in the CRM by a person. Nothing is generated.
 */
export function buildBrief(c: TwentyCompany, person: TwentyPerson | undefined, state: { provenance: Row[]; signals: Row[]; icp_scores: Row[]; suppression: Row[] }, now: Date): Brief {
  const domain = companyDomain(c);
  const prov = new Map<string, Row>();
  for (const r of state.provenance) if (r.canonical_record_id === c.id && r.field) prov.set(r.field, r);
  const fact = (label: string, field: string, value: unknown): BriefFact | undefined => {
    if (value === undefined || value === null || value === "") return undefined;
    const p = prov.get(field);
    return { label, value: String(value), source: p ? `${p.source_system} · ${p.source_ref}` : "Twenty (entered by a person)", verified: !p };
  };
  const address = (c.address ?? {}) as { addressCountry?: string };
  const facts = [
    fact("Industry", "industry", c.industry),
    fact("Employees", "employees", c.employees),
    fact("Headquarters", "prodtusHqCountry", address.addressCountry || c.prodtusHqCountry),
    fact("Technologies", "prodtusTechnologies", c.prodtusTechnologies),
    fact("Annual revenue (USD)", "prodtusAnnualRevenueUsd", c.prodtusAnnualRevenueUsd),
    fact("Headcount growth %", "prodtusHeadcountGrowthPct", c.prodtusHeadcountGrowthPct),
    fact("Description", "prodtusDescription", c.prodtusDescription),
  ].filter((x): x is BriefFact => Boolean(x));
  const sig = activeSignals(state.signals, c.id, now)
    .sort((a, b) => (b.observed_at ?? "").localeCompare(a.observed_at ?? ""))
    .slice(0, 5)
    .map((r) => ({ category: r.category ?? "", title: r.title ?? "", url: r.source_url ?? "", observedAt: r.observed_at ?? "", confidence: Number(r.confidence) || 0 }));
  const score = latestScores(state.icp_scores).get(c.id);
  let icp: Brief["icp"];
  if (score) {
    let reasons: string[] = [];
    try {
      reasons = (JSON.parse(score.reasons ?? "{}").reasons ?? []).map(String);
    } catch {
      reasons = [];
    }
    icp = { score: Number(score.score), band: score.band ?? "", ruleVersion: score.rule_version ?? "", reasons };
  } else if (typeof c.prodtusIcpScore === "number") {
    icp = { score: c.prodtusIcpScore, band: String(c.prodtusIcpBand ?? ""), ruleVersion: String(c.prodtusIcpRuleVersion ?? ""), reasons: String(c.prodtusIcpReasons ?? "").split("\n").filter(Boolean) };
  }
  const warnings: string[] = [];
  if (!icp) warnings.push("Not scored yet: run ICP scoring first.");
  else if (icp.band === "insufficient_data") warnings.push("ICP: not enough data to judge fit.");
  else if (icp.band === "disqualified" || icp.band === "suppressed") warnings.push(`ICP band is ${icp.band}: sending will be blocked.`);
  if (!sig.length) warnings.push("No recent signals: the message has no timely hook.");
  if (facts.some((f) => !f.verified)) warnings.push("Some facts come from enrichment and are unverified: check them before approving.");
  const email = person?.emails?.primaryEmail ?? "";
  if (person && suppressionFor(state.suppression, domain, [email])) warnings.push("This contact or company is on the do-not-contact list.");
  if (person?.prodtusDoNotContact) warnings.push(`Twenty marks this person do-not-contact: ${person.prodtusDoNotContact}`);
  return {
    company: { id: c.id, name: c.name ?? domain, domain },
    contact: person ? { id: person.id, name: [person.name?.firstName, person.name?.lastName].filter(Boolean).join(" "), title: person.jobTitle ?? "", email } : undefined,
    facts,
    signals: sig,
    icp,
    warnings,
    generatedAt: now.toISOString(),
  };
}

/** Owner's positioning (2026-12-19): tool-neutral, no ties to tool vendors. Override with OUTBOUND_PITCH. */
export const DEFAULT_PITCH = "Prodtus is tool-neutral: we help B2B SaaS teams pick and set up the go-to-market tools that fit them, and we take no commissions or referral fees from any vendor.";

/** Plain template draft from the brief. Square-bracket placeholders must be replaced before submitting. */
export function draftFromBrief(b: Brief, cfg: Pick<OutboundConfig, "pitch">): { subject: string; body: string } {
  const first = (b.contact?.name ?? "").split(" ")[0] || "there";
  const top = b.signals[0];
  const tech = b.facts.find((f) => f.label === "Technologies")?.value.split(",")[0]?.trim();
  const hook = top
    ? `I saw ${top.title.replace(/\.$/, "")}${top.category === "funding" ? " - congratulations" : ""}.`
    : tech
      ? `I noticed ${b.company.name} runs on ${tech}.`
      : `[One sentence on why you are writing to ${b.company.name} now]`;
  const pitch = cfg.pitch?.trim() || DEFAULT_PITCH;
  return {
    subject: top ? `${b.company.name}: ${top.category.replace(/_/g, " ")} and your go-to-market` : `A question about ${b.company.name}'s go-to-market`,
    body: `Hi ${first},\n\n${hook}\n\n${pitch}\n\nWould a 20-minute call next week be useful?\n\n[Your name]`,
  };
}

export const hasPlaceholder = (s: string) => /\[[^\]\n]{3,}\]/.test(s);

// ── Send claims ──────────────────────────────────────────────────────────────────────────────────

type SendClaim = { kind: "owner"; row: number; token: string } | { kind: "taken"; status: string };

/** First live claim wins. Only a definitive provider refusal ("failed") frees the key. */
export async function claimSend(deps: ProcessDeps, key: string, outreachId: string, now: Date): Promise<SendClaim> {
  const token = randomUUID();
  const row = await deps.store.append("outbound_sends", { idempotency_key: key, claim_token: token, outreach_id: outreachId, status: "processing", claimed_at: now.toISOString() });
  const rows = (await deps.store.find("outbound_sends", "idempotency_key", key)).sort((a, b) => Number(a._row) - Number(b._row));
  const owner = rows.find((r) => r.status !== "failed" && r.status !== "superseded");
  if (!owner || owner.claim_token === token) return { kind: "owner", row, token };
  await deps.store.update("outbound_sends", row, { status: "superseded", finished_at: now.toISOString() });
  return { kind: "taken", status: owner.status ?? "processing" };
}

// ── Suppression ──────────────────────────────────────────────────────────────────────────────────

/** Adds an active suppression unless one already covers it. Mirrors email suppressions onto the Twenty person. */
export async function addSuppression(
  deps: ProcessDeps,
  s: { kind: "email" | "domain"; value: string; reason: string; source: string; actor: string; correlationId: string; now: Date },
): Promise<{ added: boolean; suppressionId?: string; twentyPeople: number }> {
  const value = s.kind === "email" ? normaliseEmail(s.value) : normaliseDomain(s.value);
  if (!value) throw new Error(`Not a valid ${s.kind}: ${s.value}`);
  const rows = await deps.store.all("suppression");
  const existing = s.kind === "email" ? suppressionFor(rows, "", [value]) : suppressionFor(rows, value);
  let added = false;
  let id = existing?.suppression_id;
  if (!existing) {
    id = randomUUID();
    await deps.store.append("suppression", {
      suppression_id: id, kind: s.kind, value, reason: s.reason.slice(0, 300), source: s.source, status: "active",
      created_at: s.now.toISOString(), created_by: s.actor, correlation_id: s.correlationId,
    });
    added = true;
  }
  let twentyPeople = 0;
  if (s.kind === "email" && deps.twentyCustomFields) {
    for (const p of await deps.twenty.findPeopleByEmail(value)) {
      if (p.prodtusDoNotContact) continue; // already flagged: keep the first reason
      await deps.twenty.updatePerson(p.id, { prodtusDoNotContact: s.reason.slice(0, 300), prodtusDoNotContactAt: s.now.toISOString() });
      twentyPeople++;
    }
  }
  return { added, suppressionId: id, twentyPeople };
}

/** Why this message must not be sent right now, or undefined. Runs immediately before every send. */
export async function sendBlocker(deps: ProcessDeps, o: Row): Promise<string | undefined> {
  const t = await deps.store.tabs(["suppression", "icp_scores"] as const);
  const sup = suppressionFor(t.suppression, o.domain ?? "", [o.email ?? ""]);
  if (sup) return `On the do-not-contact list (${sup.kind}: ${sup.reason || "no reason given"})`;
  if (o.person_id) {
    const people = await deps.twenty.findPeopleByEmail(o.email ?? "");
    const flagged = people.find((p) => p.prodtusDoNotContact);
    if (flagged) return `Twenty marks this person do-not-contact: ${flagged.prodtusDoNotContact}`;
  }
  const score = latestScores(t.icp_scores).get(o.company_id ?? "");
  if (score && (score.band === "disqualified" || score.band === "suppressed")) return `The account's ICP band is ${score.band}`;
  return undefined;
}

// ── Provider events ──────────────────────────────────────────────────────────────────────────────

export type IngestEventsResult = { received: number; stored: number; duplicates: number; updated: number; suppressed: number; unmatched: number };

const SUPPRESS_ON: Record<string, string> = { bounced: "Hard bounce", complained: "Marked our email as spam", unsubscribed: "Unsubscribed" };

/**
 * Stores provider events once (dedupe_key), moves the message forward (never backwards), and adds
 * suppressions for unsubscribes, complaints and hard bounces, even when the message is unknown.
 */
export async function ingestProviderEvents(deps: ProcessDeps, events: ProviderEvent[], ctx: { now?: Date; correlationId?: string } = {}): Promise<IngestEventsResult> {
  const now = ctx.now ?? new Date();
  const correlationId = ctx.correlationId ?? randomUUID();
  const res: IngestEventsResult = { received: events.length, stored: 0, duplicates: 0, updated: 0, suppressed: 0, unmatched: 0 };
  if (!events.length) return res;
  const t = await deps.store.tabs(["outbound_events", "outreach"] as const);
  const seen = new Set(t.outbound_events.map((r) => r.dedupe_key));
  for (const e of events) {
    if (seen.has(e.dedupeKey)) {
      res.duplicates++;
      continue;
    }
    seen.add(e.dedupeKey);
    const o = t.outreach.find((r) => (e.messageId && r.provider_message_id === e.messageId) || (e.reference && r.outreach_id === e.reference));
    if (!o) res.unmatched++;
    await deps.store.append("outbound_events", {
      dedupe_key: e.dedupeKey, provider: e.provider, outreach_id: o?.outreach_id ?? "", provider_message_id: e.messageId, email_hash: e.email ? emailHash(e.email) : "",
      event: e.event, outcome: e.outcome, occurred_at: e.occurredAt, received_at: now.toISOString(), reason: e.reason,
    });
    res.stored++;
    if (o) {
      const patch: Record<string, string> = {};
      if (!o.last_event_at || e.occurredAt >= o.last_event_at) Object.assign(patch, { last_event: e.event, last_event_at: e.occurredAt });
      const target = e.outcome === "delivered" || e.outcome in SUPPRESS_ON ? e.outcome : undefined;
      if (target && (OUTCOME_RANK[target] ?? 0) > (OUTCOME_RANK[o.status ?? ""] ?? 0)) patch.status = target;
      if (Object.keys(patch).length) {
        patch.updated_at = now.toISOString();
        await deps.store.update("outreach", Number(o._row), patch);
        Object.assign(o, patch);
        res.updated++;
      }
    }
    const why = SUPPRESS_ON[e.outcome];
    if (why && e.email) {
      const r = await addSuppression(deps, { kind: "email", value: e.email, reason: `${why} (${e.provider}${e.reason ? `: ${e.reason}` : ""})`, source: e.provider, actor: `${e.provider}_webhook`, correlationId, now });
      if (r.added) res.suppressed++;
    }
  }
  return res;
}
