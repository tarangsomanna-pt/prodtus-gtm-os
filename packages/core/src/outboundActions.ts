import { randomUUID } from "node:crypto";
import { normaliseEmail } from "./identity";
import { companyDomain } from "./icpScoring";
import type { ProcessDeps } from "./intake";
import {
  DEFAULT_FOOTER, OUTBOUND_OPEN, addSuppression, buildBrief, claimSend, draftFromBrief, hasPlaceholder, outreachHash, sendBlocker,
  type Brief, type OutboundConfig,
} from "./outbound";
import type { Row } from "./sheets";

/** Workbench actions for outbound. Each returns the same reply shape as workbench.ts actions. */

type Reply = { ok: boolean; status: "done" | "duplicate" | "rejected" | "failed"; message: string; result?: unknown };
type Req = { actor: string; entity_ref: string; payload: Record<string, unknown>; request_id: string };

const rejected = (message: string): Reply => ({ ok: false, status: "rejected", message });
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
export const STALE_SEND_MS = 10 * 60 * 1000;

async function loadOutreach(deps: ProcessDeps, id: string): Promise<Row | undefined> {
  return (await deps.store.find("outreach", "outreach_id", id))[0];
}

/** Writes a patch, then reads the row back; success only when every patched value stuck. */
async function patchVerified(deps: ProcessDeps, row: Row, patch: Record<string, string>): Promise<Row | undefined> {
  await deps.store.update("outreach", Number(row._row), patch);
  const after = await loadOutreach(deps, row.outreach_id ?? "");
  if (!after) return undefined;
  return Object.entries(patch).every(([k, v]) => (after[k] ?? "") === v) ? after : undefined;
}

export function outreachItem(r: Row, briefs?: Map<string, Row>) {
  let brief: Brief | null = null;
  const b = briefs?.get(r.brief_id ?? "");
  if (b) {
    try {
      brief = JSON.parse(b.content ?? "null");
    } catch {
      brief = null;
    }
  }
  return {
    id: r.outreach_id, createdAt: r.created_at, createdBy: r.created_by, companyId: r.company_id, company: r.company_name, domain: r.domain,
    personId: r.person_id, contact: r.contact_name, email: r.email, subject: r.subject, body: r.body, origin: r.origin, status: r.status,
    approvedBy: r.approved_by, approvedAt: r.approved_at, approvalValid: Boolean(r.approved_hash) && r.approved_hash === r.content_hash,
    note: r.decision_note, sentAt: r.sent_at, provider: r.provider, lastEvent: r.last_event, lastEventAt: r.last_event_at, updatedAt: r.updated_at, brief,
  };
}

/** outreach.draft: entity_ref = company id, payload.person_id optional. Builds and stores a brief, then a template draft. */
export async function createDraft(deps: ProcessDeps, req: Req, cfg: OutboundConfig, now: Date): Promise<Reply> {
  if (!/^[0-9a-f-]{36}$/i.test(req.entity_ref)) return rejected("Pick an account.");
  const company = await deps.twenty.getCompany(req.entity_ref);
  if (!company || company.deletedAt) return rejected("This company is not in Twenty.");
  const personId = text(req.payload.person_id, 64);
  const people = await deps.twenty.listPeopleByCompany(company.id);
  const person = personId ? people.find((p) => p.id === personId) : undefined;
  if (personId && !person) return rejected("That contact is not linked to this company.");
  if (person && !normaliseEmail(person.emails?.primaryEmail)) return rejected("This contact has no email address.");
  const state = await deps.store.tabs(["field_provenance", "signals", "icp_scores", "suppression"] as const);
  const brief = buildBrief(company, person, { provenance: state.field_provenance, signals: state.signals, icp_scores: state.icp_scores, suppression: state.suppression }, now);
  const briefId = randomUUID();
  await deps.store.append("briefs", { brief_id: briefId, created_at: now.toISOString(), created_by: req.actor, company_id: company.id, person_id: person?.id ?? "", content: JSON.stringify(brief).slice(0, 45000), correlation_id: req.request_id });
  const d = draftFromBrief(brief, cfg);
  const id = randomUUID();
  await deps.store.append("outreach", {
    outreach_id: id, created_at: now.toISOString(), created_by: req.actor, company_id: company.id, company_name: company.name ?? "", domain: companyDomain(company),
    person_id: person?.id ?? "", contact_name: brief.contact?.name ?? "", email: normaliseEmail(person?.emails?.primaryEmail) ?? "",
    subject: d.subject, body: d.body, origin: "template", brief_id: briefId, status: "draft", content_hash: outreachHash(d.subject, d.body),
    updated_at: now.toISOString(), updated_by: req.actor, correlation_id: req.request_id,
  });
  const saved = await loadOutreach(deps, id);
  if (!saved) return { ok: false, status: "failed", message: "The draft was not saved; try again." };
  return { ok: true, status: "done", message: person ? `Draft created for ${brief.contact?.name || "the contact"}. Edit it, then submit for approval.` : "Brief created. Pick a contact to write to.", result: { outreach_id: id, brief_id: briefId } };
}

export async function outreachAction(deps: ProcessDeps, action: string, req: Req, cfg: OutboundConfig, now: Date): Promise<Reply> {
  const o = await loadOutreach(deps, req.entity_ref);
  if (!o) return rejected("Message not found.");
  const at = now.toISOString();
  const base = { updated_at: at, updated_by: req.actor };
  const save = async (patch: Record<string, string>, message: string): Promise<Reply> => {
    const after = await patchVerified(deps, o, { ...patch, ...base });
    return after ? { ok: true, status: "done", message, result: outreachItem(after) } : { ok: false, status: "failed", message: "The change did not stick; reload and try again." };
  };

  switch (action) {
    case "outreach.update": {
      if (!["draft", "pending_approval", "approved", "rejected", "send_failed"].includes(o.status ?? "")) return rejected(`A ${o.status} message can't be edited.`);
      const subject = text(req.payload.subject, 200);
      const body = text(req.payload.body, 5000);
      if (!subject || !body) return rejected("Subject and message are required.");
      const hash = outreachHash(subject, body);
      if (hash === o.content_hash) return rejected("Nothing changed.");
      const voids = o.status !== "draft";
      return save({ subject, body, origin: o.origin === "template" ? "template_edited" : o.origin ?? "manual", content_hash: hash, status: "draft" },
        voids ? "Saved. The message went back to draft: submit it for approval again." : "Draft saved.");
    }
    case "outreach.submit": {
      if (!["draft", "rejected", "send_failed", "blocked"].includes(o.status ?? "")) return rejected(`Only drafts can be submitted (this one is ${o.status}).`);
      if (!o.email) return rejected("No recipient: create the draft from a contact with an email address.");
      if (hasPlaceholder(`${o.subject}\n${o.body}`)) return rejected("Replace the [bracketed] placeholders first.");
      return save({ status: "pending_approval", decision_note: "" }, "Submitted for approval.");
    }
    case "outreach.approve": {
      if (o.status !== "pending_approval") return rejected(`Only messages waiting for approval can be approved (this one is ${o.status}).`);
      if (cfg.requireSecondApprover && o.created_by === req.actor) return rejected("Someone other than the author must approve this message.");
      return save({ status: "approved", approved_hash: o.content_hash ?? "", approved_by: req.actor, approved_at: at, decision_note: text(req.payload.note, 300) },
        cfg.sendingEnabled && cfg.provider ? "Approved. It is ready to send." : "Approved. Sending is switched off on this server, so it will not go out yet.");
    }
    case "outreach.reject": {
      if (o.status !== "pending_approval") return rejected(`Only messages waiting for approval can be rejected (this one is ${o.status}).`);
      const note = text(req.payload.note, 300);
      if (!note) return rejected("Say why, so the author can fix it.");
      return save({ status: "rejected", decision_note: note, approved_hash: "" }, "Rejected and sent back to the author.");
    }
    case "outreach.cancel": {
      if (!OUTBOUND_OPEN.has(o.status ?? "")) return rejected(`A ${o.status} message can't be cancelled.`);
      return save({ status: "cancelled", approved_hash: "" }, "Cancelled. It will never be sent.");
    }
    case "outreach.send":
      return send(deps, o, req, cfg, now);
    case "outreach.resolve_unknown": {
      if (o.status !== "send_unknown") return rejected("Only messages with an unknown send result need this.");
      const outcome = text(req.payload.outcome, 20);
      if (outcome !== "sent" && outcome !== "not_sent") return rejected("Outcome must be sent or not_sent.");
      // A person checked the provider log: settle the open claim so a confirmed "not sent" can be retried.
      for (const c of await deps.store.find("outbound_sends", "outreach_id", o.outreach_id ?? "")) {
        if (c.status === "unknown" || c.status === "processing") await deps.store.update("outbound_sends", Number(c._row), { status: outcome === "sent" ? "sent" : "failed", finished_at: at, error: `${c.error ?? ""} · resolved by ${req.actor}`.slice(0, 300) });
      }
      if (outcome === "sent") return save({ status: "sent", decision_note: `Confirmed sent by ${req.actor}` }, "Marked as sent.");
      if (outcome === "not_sent") return save({ status: "send_failed", approved_hash: "", decision_note: `Confirmed not sent by ${req.actor}; approve again to retry` }, "Marked as not sent. Approve it again to retry.");
      return rejected("Outcome must be sent or not_sent.");
    }
    case "outreach.outcome": {
      const outcome = text(req.payload.outcome, 20);
      if (!["replied", "meeting_booked", "not_interested"].includes(outcome)) return rejected("Outcome must be replied, meeting_booked or not_interested.");
      if (!["sent", "delivered", "replied", "meeting_booked", "not_interested"].includes(o.status ?? "")) return rejected("Record an outcome only after the message was sent.");
      const res = await save({ status: outcome, decision_note: text(req.payload.note, 300) }, `Recorded: ${outcome.replace(/_/g, " ")}.`);
      if (res.ok && outcome === "not_interested" && req.payload.suppress === true && o.email) {
        await addSuppression(deps, { kind: "email", value: o.email, reason: "Not interested (recorded by operator)", source: "workbench", actor: req.actor, correlationId: req.request_id, now });
      }
      return res;
    }
  }
  return rejected("Unknown outbound action.");
}

async function send(deps: ProcessDeps, o: Row, req: Req, cfg: OutboundConfig, now: Date): Promise<Reply> {
  // 1. Deterministic gates, all re-read now.
  if (o.status === "sending") {
    const claimedAt = Date.parse(o.updated_at ?? "");
    if (now.getTime() - claimedAt > STALE_SEND_MS) {
      await deps.store.update("outreach", Number(o._row), { status: "send_unknown", decision_note: "Send started but never finished: check the provider log", updated_at: now.toISOString() });
      return rejected("A previous send never finished. Check the provider log, then mark it sent or not sent.");
    }
    return rejected("This message is being sent right now.");
  }
  if (o.status !== "approved") return rejected(o.status === "pending_approval" ? "Not approved yet." : `A ${o.status} message can't be sent. It needs approval first.`);
  if (!o.approved_hash || o.approved_hash !== o.content_hash || o.approved_hash !== outreachHash(o.subject ?? "", o.body ?? "")) {
    return rejected("The message changed after approval. Submit it for approval again.");
  }
  if (cfg.requireSecondApprover && o.approved_by === o.created_by) return rejected("Approved by its author; a second person must approve.");
  if (!cfg.sendingEnabled) return rejected("Sending is switched off on this server (OUTBOUND_SENDING_ENABLED).");
  if (!cfg.provider || !cfg.fromEmail) return rejected("No email provider is configured on this server.");
  const to = normaliseEmail(o.email);
  if (!to) return rejected("The recipient address is not valid.");
  if (hasPlaceholder(`${o.subject}\n${o.body}`)) return rejected("The message still has [bracketed] placeholders.");
  const blocker = await sendBlocker(deps, o);
  if (blocker) {
    await deps.store.update("outreach", Number(o._row), { status: "blocked", decision_note: blocker.slice(0, 300), updated_at: now.toISOString(), updated_by: req.actor });
    return { ok: false, status: "failed", message: `Blocked: ${blocker}. Nothing was sent.` };
  }

  // 2. One send per approved content.
  const key = `outreach:${o.outreach_id}:${o.approved_hash}`;
  const claim = await claimSend(deps, key, o.outreach_id ?? "", now);
  if (claim.kind === "taken") return rejected(claim.status === "sent" ? "Already sent." : "Another send of this message is in progress or unconfirmed.");
  await deps.store.update("outreach", Number(o._row), { status: "sending", updated_at: now.toISOString(), updated_by: req.actor });

  // 3. Provider call.
  const r = await cfg.provider.send({
    to: { email: to, name: o.contact_name || undefined },
    from: { email: cfg.fromEmail, name: cfg.fromName },
    replyTo: cfg.replyTo,
    subject: o.subject ?? "",
    text: `${o.body ?? ""}\n\n--\n${cfg.footer || DEFAULT_FOOTER}`,
    reference: o.outreach_id ?? "",
  });
  const fin = new Date().toISOString();
  if (r.kind === "accepted") {
    await deps.store.update("outbound_sends", claim.row, { status: "sent", finished_at: fin, provider_message_id: r.messageId });
    const after = await patchVerified(deps, o, { status: "sent", sent_at: fin, provider: cfg.provider.name, provider_message_id: r.messageId, updated_at: fin });
    // The provider has the message either way; a failed write here must not invite a resend.
    return after
      ? { ok: true, status: "done", message: `Sent to ${o.contact_name || to} via ${cfg.provider.name}. Delivery is confirmed when the provider reports it.`, result: outreachItem(after) }
      : { ok: false, status: "failed", message: "Sent, but recording it failed. Do not resend; reload to check." };
  }
  if (r.kind === "rejected") {
    await deps.store.update("outbound_sends", claim.row, { status: "failed", finished_at: fin, error: r.error });
    await deps.store.update("outreach", Number(o._row), { status: r.retryable ? "approved" : "send_failed", decision_note: r.error.slice(0, 300), updated_at: fin });
    return { ok: false, status: "failed", message: `Not sent: ${r.error}` };
  }
  await deps.store.update("outbound_sends", claim.row, { status: "unknown", finished_at: fin, error: r.error });
  await deps.store.update("outreach", Number(o._row), { status: "send_unknown", decision_note: r.error.slice(0, 300), updated_at: fin });
  return { ok: false, status: "failed", message: `Unknown result: ${r.error}. It will not be retried automatically.` };
}

export async function suppressionAction(deps: ProcessDeps, action: string, req: Req, now: Date): Promise<Reply> {
  if (action === "suppression.add") {
    const kind = text(req.payload.kind, 10);
    if (kind !== "email" && kind !== "domain") return rejected("Kind must be email or domain.");
    const reason = text(req.payload.reason, 300);
    if (!reason) return rejected("Give a reason (for example: asked not to be contacted).");
    try {
      const r = await addSuppression(deps, { kind, value: req.entity_ref, reason, source: "workbench", actor: req.actor, correlationId: req.request_id, now });
      if (!r.added) return rejected("Already on the do-not-contact list.");
      const check = (await deps.store.find("suppression", "suppression_id", r.suppressionId ?? "")).find((x) => x.status === "active");
      if (!check) return { ok: false, status: "failed", message: "The entry did not stick; reload and try again." };
      return { ok: true, status: "done", message: `Added to the do-not-contact list${r.twentyPeople ? ` and flagged ${r.twentyPeople} person(s) in Twenty` : ""}.` };
    } catch (e) {
      return rejected((e as Error).message);
    }
  }
  if (action === "suppression.lift") {
    const [row] = await deps.store.find("suppression", "suppression_id", req.entity_ref);
    if (!row) return rejected("Entry not found.");
    if (row.status !== "active") return rejected("Already lifted.");
    if (!text(req.payload.reason, 300)) return rejected("Say why it is safe to contact them again.");
    await deps.store.update("suppression", Number(row._row), { status: "lifted", lifted_at: now.toISOString(), lifted_by: req.actor });
    const [after] = await deps.store.find("suppression", "suppression_id", req.entity_ref);
    if (after?.status !== "lifted") return { ok: false, status: "failed", message: "The change did not stick; reload and try again." };
    // The Twenty person flag is left for a person to clear in Twenty: lifting never erases CRM data.
    return { ok: true, status: "done", message: "Lifted. If Twenty marks the person do-not-contact, clear that field in Twenty too." };
  }
  return rejected("Unknown suppression action.");
}

/** The Outbound page: messages by status, the suppression list, and what this server can do. */
export async function outboundView(deps: ProcessDeps, params: Record<string, unknown>, cfg: OutboundConfig) {
  const t = await deps.store.tabs(["outreach", "briefs", "suppression"] as const);
  const briefs = new Map(t.briefs.map((b) => [b.brief_id ?? "", b]));
  const counts: Record<string, number> = {};
  for (const o of t.outreach) counts[o.status ?? ""] = (counts[o.status ?? ""] ?? 0) + 1;
  const status = text(params.status, 30);
  const companyId = text(params.companyId, 64);
  const groups: Record<string, string[]> = {
    review: ["pending_approval"], ready: ["approved"], drafts: ["draft", "rejected"], attention: ["send_failed", "send_unknown", "blocked", "sending"],
    sent: ["sent", "delivered", "replied", "meeting_booked", "not_interested", "bounced", "complained", "unsubscribed"],
  };
  let list = [...t.outreach].reverse();
  if (status) list = list.filter((o) => (groups[status] ?? [status]).includes(o.status ?? ""));
  if (companyId) list = list.filter((o) => o.company_id === companyId);
  const limit = Math.min(Math.max(Number(params.limit) || 20, 5), 50);
  const offset = Math.max(Number(params.offset) || 0, 0);
  const groupCounts = Object.fromEntries(Object.entries(groups).map(([g, ss]) => [g, ss.reduce((a, s) => a + (counts[s] ?? 0), 0)]));
  return {
    total: list.length, offset, limit, counts: groupCounts,
    items: list.slice(offset, offset + limit).map((o) => outreachItem(o, briefs)),
    suppression: t.suppression.filter((s) => s.status === "active").reverse().slice(0, 50).map((s) => ({ id: s.suppression_id, kind: s.kind, value: s.value, reason: s.reason, source: s.source, createdAt: s.created_at, createdBy: s.created_by })),
    server: { provider: cfg.provider?.name ?? "", sendingEnabled: cfg.sendingEnabled && Boolean(cfg.provider && cfg.fromEmail), requireSecondApprover: cfg.requireSecondApprover },
  };
}
