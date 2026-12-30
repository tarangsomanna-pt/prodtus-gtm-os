import { randomUUID } from "node:crypto";
import { z } from "zod";
import { COMPANY_POLICY } from "./fieldPolicy";
import { issuesOf } from "./http";
import { currentCompanyValues, toTwentyCompanyPatch, type ProcessDeps } from "./intake";
import { STALE_PROCESSING_MS } from "./idempotency";
import { MAX_ATTEMPTS } from "./reconcile";
import type { Row } from "./sheets";
import type { TwentyCompany } from "./twenty";
import { DEFAULT_ICP_RULES, type IcpRules } from "./icp";
import { latestScores, parseIcpReasons, scoreCompanies } from "./icpScoring";
import { DEFAULT_FOOTER, type OutboundConfig } from "./outbound";
import { contactSummary, crmCreateCompany, crmCreatePerson, crmUpdate, fieldValues, noteCreate, noteItem } from "./crm";
import { createDraft, outboundView, outreachAction, suppressionAction } from "./outboundActions";
import { campaignsView } from "./gtmCampaigns";

/**
 * Read models and operator actions for the Appsmith workbench (Phase 4).
 *
 * Appsmith never talks to the State sheet or Twenty's write API directly: it calls one keyed n8n
 * webhook for views and one for actions. Views are read-only. Actions are an allowlist; each is
 * idempotent on its request_id (via audit_log) and reports success only after reading back.
 */

export const WORKBENCH_WORKFLOW_KEY = "workbench_api_v1";

export type WorkflowInfo = { key: string; name: string; trigger: string; runnable: boolean; description: string };

/** The allowlisted workflow registry shown in the Workflow centre. Only `runnable` ones can be started. */
export const WORKFLOW_CATALOGUE: WorkflowInfo[] = [
  { key: "gsheets_intake_v1", name: "Sheets intake", trigger: "Apps Script, on each ready row", runnable: false, description: "Signed rows from the intake sheet become X3 companies and contacts." },
  { key: "gsheets_reconcile_v1", name: "Sheets reconciliation", trigger: "Every 15 minutes", runnable: true, description: "Re-sends ready rows the relay missed and retries failed ones. Never duplicates." },
  { key: "opengtm_prospect_sync_v1", name: "Boomerang sync", trigger: "Every 10 minutes", runnable: true, description: "Approved Boomerang rows fill empty fields in X3, with provenance." },
  { key: "icp_scoring_v1", name: "ICP scoring", trigger: "Every hour", runnable: true, description: "Scores every account against the versioned ICP rules, with reasons, and writes the score to X3." },
  { key: "gtm_flow_v1", name: "GTM flow", trigger: "Every 10 minutes", runnable: false, description: "Ages signals, creates companies from them, lines people up in campaigns, creates LinkedIn, WhatsApp and call tasks, and copies email results from Boomerang." },
  { key: "gtm_signal_finder_v1", name: "Signal finder", trigger: "Every 6 hours", runnable: false, description: "Reads free news feeds for UAE and India funding, leadership, launch and expansion news." },
  { key: "boomerang_enrichment_v1", name: "Company enrichment", trigger: "Every 5 minutes", runnable: false, description: "Runs X3 companies through Boomerang's free sources and fills empty X3 fields." },
  { key: "provider_event_ingestion_v1", name: "Email provider events", trigger: "Provider webhook, per event", runnable: false, description: "Delivery, bounce, complaint and unsubscribe events update messages and the do-not-contact list." },
  { key: "global_error_handler_v1", name: "Error handler", trigger: "When any workflow fails", runnable: false, description: "Records crashed runs so they show here." },
];

const DAY = 24 * 60 * 60 * 1000;
/** Outbound settings when the server passes none: nothing can be sent. */
export const NO_OUTBOUND: OutboundConfig = { sendingEnabled: false, requireSecondApprover: false, footer: DEFAULT_FOOTER };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ── Prospects: one entry per source record, from event_receipts ────────────────────────────────

export type OperationalState = "queued" | "running" | "succeeded" | "retrying" | "failed" | "dead_letter" | "needs_review" | "unknown";

export type Prospect = {
  key: string;
  sourceSystem: string;
  sourceRef: string;
  subject: string;
  state: OperationalState;
  failedAttempts: number;
  receivedAt: string;
  finishedAt: string;
  outcome: string;
  companyId: string;
  companyUrl: string;
  error: string;
  canRelease: boolean;
};

function stateOf(receipts: Row[], now: Date): { state: OperationalState; main: Row } {
  const live = receipts.filter((r) => r.status !== "duplicate" && r.status !== "rejected");
  const pick = (s: string) => live.find((r) => r.status === s);
  const done = pick("succeeded");
  if (done) return { state: "succeeded", main: done };
  const review = pick("needs_manual_review");
  if (review) return { state: "needs_review", main: review };
  const dead = pick("dead_letter");
  if (dead) return { state: "dead_letter", main: dead };
  const last = live[live.length - 1] ?? receipts[receipts.length - 1]!;
  if (last.status === "processing") {
    const stale = last.received_at && now.getTime() - Date.parse(last.received_at) > STALE_PROCESSING_MS;
    return { state: stale ? "unknown" : "running", main: last };
  }
  if (last.status === "released") return { state: "queued", main: last };
  if (last.status === "failed") {
    const failures = live.filter((r) => r.status === "failed").length;
    return { state: failures >= MAX_ATTEMPTS ? "failed" : "retrying", main: last };
  }
  return { state: "unknown", main: last };
}

export function companyLink(publicUrl: string, id: string): string {
  return id ? `${publicUrl.replace(/\/$/, "")}/object/company/${id}` : "";
}

/** Latest idempotency key per source record, with its operational state. Newest first. */
export function prospectsFromReceipts(receipts: Row[], publicUrl: string, now: Date = new Date()): Prospect[] {
  const byKey = new Map<string, Row[]>();
  for (const r of receipts) {
    if (!r.idempotency_key) continue;
    const list = byKey.get(r.idempotency_key) ?? [];
    list.push(r);
    byKey.set(r.idempotency_key, list);
  }
  const bySource = new Map<string, Prospect>();
  for (const [key, list] of byKey) {
    list.sort((a, b) => Number(a._row) - Number(b._row));
    if (list.every((r) => r.status === "rejected" || r.status === "duplicate")) continue;
    const { state, main } = stateOf(list, now);
    const first = list[0]!;
    const sourceRef = first.source_ref || key;
    const p: Prospect = {
      key,
      sourceSystem: first.source_system || "",
      sourceRef,
      subject: list.map((r) => r.subject).find(Boolean) || "",
      state,
      failedAttempts: list.filter((r) => r.status === "failed" || r.status === "dead_letter").length,
      receivedAt: first.received_at || "",
      finishedAt: main.finished_at || "",
      outcome: main.outcome || "",
      companyId: main.twenty_company_id || "",
      companyUrl: companyLink(publicUrl, main.twenty_company_id || ""),
      error: state === "succeeded" ? "" : main.error_summary || "",
      canRelease: state === "dead_letter" || state === "failed",
    };
    const prev = bySource.get(sourceRef);
    if (!prev || prev.receivedAt <= p.receivedAt) {
      // Keep the subject even when the newest delivery had none (older schema rows).
      if (prev && !p.subject) p.subject = prev.subject;
      bySource.set(sourceRef, p);
    }
  }
  return [...bySource.values()].sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : -1));
}

const within = (iso: string | undefined, since: number) => Boolean(iso) && Date.parse(iso!) >= since;

// ── Views ──────────────────────────────────────────────────────────────────────────────────────

export type Kpi = { id: string; label: string; value: number | null; note: string; available: boolean };

export type ViewRequest = { view: string; params?: Record<string, unknown> };
export type ViewContext = { now?: Date; openGtmConfigured?: boolean; intakeSheetsConfigured?: boolean; outbound?: OutboundConfig };

const ViewRequestSchema = z.object({
  view: z.enum(["overview", "prospects", "accounts", "account", "contacts", "contact", "search", "signals", "workflows", "outbound", "campaigns"]),
  params: z.record(z.unknown()).optional(),
});

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const int = (v: unknown, dflt: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), min), max) : dflt;
};

export async function workbenchView(deps: ProcessDeps, req: unknown, ctx: ViewContext = {}): Promise<Record<string, unknown>> {
  const parsed = ViewRequestSchema.safeParse(req);
  if (!parsed.success) return { ok: false, error: "bad_request", message: "Unknown view or bad parameters." };
  const { view } = parsed.data;
  const params = parsed.data.params ?? {};
  const now = ctx.now ?? new Date();
  const generatedAt = now.toISOString();
  switch (view) {
    case "overview":
      return { ok: true, view, generatedAt, ...(await overview(deps, params, now, ctx)) };
    case "prospects":
      return { ok: true, view, generatedAt, ...(await prospects(deps, params, now)) };
    case "accounts":
      return { ok: true, view, generatedAt, ...(await accounts(deps, params, now)) };
    case "account":
      return { ok: true, view, generatedAt, ...(await account(deps, params, now)) };
    case "contacts":
      return { ok: true, view, generatedAt, ...(await contacts(deps, params)) };
    case "contact":
      return { ok: true, view, generatedAt, ...(await contact(deps, params)) };
    case "search":
      return { ok: true, view, generatedAt, ...(await search(deps, params)) };
    case "signals":
      return { ok: true, view, generatedAt, ...(await signals(deps, params, now)) };
    case "outbound":
      return { ok: true, view, generatedAt, ...(await outboundView(deps, params, ctx.outbound ?? NO_OUTBOUND)) };
    case "campaigns":
      return { ok: true, view, generatedAt, ...(await campaignsView(deps, params)) };
    case "workflows":
      return { ok: true, view, generatedAt, ...(await workflows(deps, params, now, ctx)) };
  }
}

async function overview(deps: ProcessDeps, params: Record<string, unknown>, now: Date, ctx: ViewContext) {
  const days = int(params.days, 7, 1, 90);
  const since = now.getTime() - days * DAY;
  const t = await deps.store.tabs(["event_receipts", "workflow_runs", "review_queue", "conflicts", "signals", "icp_scores", "outreach"] as const).catch(async () =>
    // A State sheet set up before Phases 5-6 lacks the newer tabs.
    ({ ...(await deps.store.tabs(["event_receipts", "workflow_runs", "review_queue", "conflicts"] as const)), signals: [] as Row[], icp_scores: [] as Row[], outreach: [] as Row[] }),
  );
  const list = prospectsFromReceipts(t.event_receipts, deps.twentyPublicUrl, now);
  let accountsTotal: number | null = null;
  let twentyError = "";
  try {
    accountsTotal = await deps.twenty.countCompanies();
  } catch (e) {
    twentyError = (e as Error).message;
  }
  const openReview = t.review_queue.filter((r) => r.status === "open");
  const openConflicts = t.conflicts.filter((r) => r.status === "open" || r.status === "");
  const attention = list.filter((p) => ["failed", "dead_letter", "retrying", "unknown"].includes(p.state));
  const runsFailed = t.workflow_runs.filter((r) => r.status === "failed" && within(r.started_at, since));
  const synced = list.filter((p) => p.state === "succeeded" && within(p.finishedAt, since));
  const newSignals = t.signals.filter((s) => within(s.observed_at, since) && s.status !== "duplicate" && s.status !== "dismissed");
  const scores = [...latestScores(t.icp_scores).values()];
  const qualified = scores.filter((r) => r.band === "A" || r.band === "B");
  const pendingSignals = t.signals.filter((s) => s.status === "possible_duplicate");

  const kpis: Kpi[] = [
    { id: "accounts", label: "Accounts in X3", value: accountsTotal, note: twentyError ? "X3 unreachable" : "All companies in the CRM", available: accountsTotal !== null },
    { id: "synced", label: `Prospects synced, last ${days} days`, value: synced.length, note: "From Sheets and Boomerang", available: true },
    { id: "icp", label: "ICP-qualified accounts", value: scores.length ? qualified.length : null, note: scores.length ? `Band A or B, of ${plural(scores.length, "scored account")}` : "No account scored yet", available: scores.length > 0 },
    { id: "review", label: "Waiting for review", value: openReview.length + openConflicts.length + pendingSignals.length, note: `${plural(openReview.length, "record")}, ${plural(openConflicts.length, "field conflict")}, ${plural(pendingSignals.length, "possible duplicate signal")}`, available: true },
    { id: "attention", label: "Syncs needing attention", value: attention.length, note: "Failed, retrying or stopped", available: true },
    { id: "signals", label: `New signals, last ${days} days`, value: newSignals.length, note: "From Boomerang signal columns", available: true },
    { id: "approvals", label: "Messages waiting for approval", value: t.outreach.filter((o) => o.status === "pending_approval").length, note: `${plural(t.outreach.filter((o) => o.status === "approved").length, "approved message")} ready to send`, available: true },
    { id: "runs_failed", label: `Failed workflow runs, last ${days} days`, value: runsFailed.length, note: "See Workflow centre", available: true },
  ];
  const unavailable = [
    { label: "Contacts with verified email", reason: "Needs an email verification provider in Boomerang; none is configured." },
    { label: "Open opportunities and pipeline", reason: "Opportunities live in X3 and are not mirrored into the workbench in the POC (roadmap)." },
    { label: "Overdue next steps", reason: "Next actions and due dates are not tracked in the POC yet (roadmap)." },
  ];

  // Outcomes per day for the last 14 days (the "is the pipe healthy" chart).
  const chartDays = 14;
  const buckets: Array<{ day: string; succeeded: number; failed: number; review: number }> = [];
  for (let i = chartDays - 1; i >= 0; i--) {
    buckets.push({ day: new Date(now.getTime() - i * DAY).toISOString().slice(0, 10), succeeded: 0, failed: 0, review: 0 });
  }
  for (const r of t.event_receipts) {
    const day = (r.finished_at || r.received_at || "").slice(0, 10);
    const b = buckets.find((x) => x.day === day);
    if (!b) continue;
    if (r.status === "succeeded") b.succeeded++;
    else if (r.status === "failed" || r.status === "dead_letter") b.failed++;
    else if (r.status === "needs_manual_review") b.review++;
  }

  return {
    days,
    kpis,
    unavailable,
    chart: buckets,
    queues: {
      review: openReview.slice(-5).reverse().map(reviewItem),
      conflicts: openConflicts.slice(-5).reverse().map((c) => conflictItem(c, deps.twentyPublicUrl)),
      attention: attention.slice(0, 5),
      recent: list.slice(0, 8),
    },
    lastRuns: lastRuns(t.workflow_runs),
    sources: { sheets: ctx.intakeSheetsConfigured ?? true, opengtm: ctx.openGtmConfigured ?? false },
  };
}

function reviewItem(r: Row) {
  return {
    id: r.review_id,
    createdAt: r.created_at,
    reason: r.reason,
    reasonText: REVIEW_REASONS[r.reason ?? ""] ?? r.reason,
    entityType: r.entity_type,
    sourceRef: r.source_ref,
    details: r.details,
    candidateIds: (r.candidate_ids || "").split(",").filter(Boolean),
    status: r.status,
    resolvedBy: r.resolved_by,
    resolvedAt: r.resolved_at,
  };
}

const REVIEW_REASONS: Record<string, string> = {
  company_domain_missing: "No usable company domain (website or work email).",
  duplicate_company_candidates: "More than one X3 company has this domain.",
  company_name_missing: "No company name.",
};

function conflictItem(c: Row, publicUrl: string) {
  return {
    id: c.conflict_id,
    createdAt: c.created_at,
    entityType: c.entity_type,
    recordId: c.canonical_record_id,
    recordUrl: c.entity_type === "company" ? companyLink(publicUrl, c.canonical_record_id ?? "") : "",
    field: c.field,
    current: c.current_value,
    proposed: c.proposed_value,
    source: c.proposed_source,
    status: c.status || "open",
    canApply: c.entity_type === "company" && Boolean(COMPANY_POLICY[c.field ?? ""]),
  };
}

function lastRuns(runs: Row[]) {
  const out: Record<string, { status: string; startedAt: string; finishedAt: string; error: string; trigger: string }> = {};
  for (const r of runs) {
    const k = r.workflow_key ?? "";
    const prev = out[k];
    if (!prev || (r.started_at ?? "") >= prev.startedAt) {
      out[k] = { status: r.status ?? "", startedAt: r.started_at ?? "", finishedAt: r.finished_at ?? "", error: r.error_summary ?? "", trigger: r.trigger_source ?? "" };
    }
  }
  return out;
}

async function prospects(deps: ProcessDeps, params: Record<string, unknown>, now: Date) {
  const t = await deps.store.tabs(["event_receipts", "review_queue", "conflicts"] as const);
  let list = prospectsFromReceipts(t.event_receipts, deps.twentyPublicUrl, now);
  const counts: Record<string, number> = {};
  for (const p of list) counts[p.state] = (counts[p.state] ?? 0) + 1;
  const state = str(params.state, 30);
  const source = str(params.source, 30);
  const search = str(params.search, 80).toLowerCase();
  if (state === "attention") list = list.filter((p) => ["failed", "dead_letter", "retrying", "unknown"].includes(p.state));
  else if (state) list = list.filter((p) => p.state === state);
  if (source) list = list.filter((p) => p.sourceSystem === source);
  if (search) list = list.filter((p) => `${p.subject} ${p.sourceRef}`.toLowerCase().includes(search));
  const limit = int(params.limit, 25, 5, 100);
  const offset = int(params.offset, 0, 0, 100000);
  return {
    total: list.length,
    offset,
    limit,
    counts,
    items: list.slice(offset, offset + limit),
    review: t.review_queue.filter((r) => r.status === "open").reverse().map(reviewItem),
    conflicts: t.conflicts.filter((c) => c.status === "open" || c.status === "").reverse().map((c) => conflictItem(c, deps.twentyPublicUrl)),
  };
}

function companySummary(c: TwentyCompany, publicUrl: string) {
  const domain = c.domainName?.primaryLinkUrl ?? "";
  return {
    id: c.id,
    name: c.name ?? "",
    domain: domain.replace(/^https?:\/\//, "").replace(/\/$/, ""),
    employees: typeof c.employees === "number" ? c.employees : null,
    industry: (c.industry as string | undefined) ?? "",
    source: (c.prodtusSource as string | undefined) ?? "",
    sourceRef: (c.prodtusSourceRef as string | undefined) ?? "",
    lastEnrichedAt: (c.prodtusLastEnrichedAt as string | undefined) ?? "",
    updatedAt: (c.updatedAt as string | undefined) ?? "",
    icpScore: typeof c.prodtusIcpScore === "number" ? c.prodtusIcpScore : null,
    icpBand: (c.prodtusIcpBand as string | undefined) ?? "",
    url: companyLink(publicUrl, c.id),
  };
}

async function accounts(deps: ProcessDeps, params: Record<string, unknown>, now: Date) {
  const page = await deps.twenty.listCompanies({ search: str(params.search, 80), limit: int(params.limit, 25, 5, 60), cursor: str(params.cursor, 400) || undefined });
  const t = await deps.store.tabs(["event_receipts", "conflicts", "icp_scores"] as const).catch(async () => ({ ...(await deps.store.tabs(["event_receipts", "conflicts"] as const)), icp_scores: [] as Row[] }));
  const scores = latestScores(t.icp_scores);
  const list = prospectsFromReceipts(t.event_receipts, deps.twentyPublicUrl, now);
  const lastSync = new Map<string, Prospect>();
  for (const p of list) if (p.companyId && !lastSync.has(p.companyId)) lastSync.set(p.companyId, p);
  return {
    total: page.total,
    nextCursor: page.nextCursor ?? "",
    createFields: fieldValues(deps, "company", {}),
    items: page.companies.map((c) => {
      const s = lastSync.get(c.id);
      const summary = companySummary(c, deps.twentyPublicUrl);
      const sc = scores.get(c.id);
      // Without the Twenty ICP fields the State sheet still has the score.
      if (summary.icpScore === null && sc) Object.assign(summary, { icpScore: Number(sc.score), icpBand: sc.band ?? "" });
      return {
        ...summary,
        lastSyncAt: s?.finishedAt ?? "",
        lastSyncSource: s?.sourceSystem ?? "",
        openConflicts: t.conflicts.filter((x) => x.canonical_record_id === c.id && (x.status === "open" || x.status === "")).length,
      };
    }),
  };
}

async function account(deps: ProcessDeps, params: Record<string, unknown>, now: Date) {
  const id = str(params.id, 64);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { found: false, message: "Pick an account." };
  const company = await deps.twenty.getCompany(id);
  if (!company || company.deletedAt) return { found: false, message: "This company is not in X3 (deleted or never created)." };
  const [people, notes, t] = await Promise.all([
    deps.twenty.listPeopleByCompany(id),
    deps.twenty.listNotes({ type: "company", id }).catch(() => undefined),
    deps.store.tabs(["event_receipts", "conflicts", "field_provenance", "identity_map", "signals", "icp_scores"] as const).catch(async () => ({
      ...(await deps.store.tabs(["event_receipts", "conflicts", "field_provenance", "identity_map"] as const)),
      signals: [] as Row[],
      icp_scores: [] as Row[],
    })),
  ]);
  const history = prospectsFromReceipts(t.event_receipts.filter((r) => r.twenty_company_id === id), deps.twentyPublicUrl, now);
  const latestScore = t.icp_scores.filter((r) => r.company_id === id).pop();
  return {
    found: true,
    company: companySummary(company, deps.twentyPublicUrl),
    fields: fieldValues(deps, "company", company),
    notes: notes ? notes.map(noteItem) : null,
    people: people.map((p) => ({
      id: p.id,
      name: [p.name?.firstName, p.name?.lastName].filter(Boolean).join(" "),
      email: p.emails?.primaryEmail ?? "",
      title: p.jobTitle ?? "",
      source: (p.prodtusSource as string | undefined) ?? "",
      url: `${deps.twentyPublicUrl.replace(/\/$/, "")}/object/person/${p.id}`,
    })),
    provenance: t.field_provenance.filter((r) => r.canonical_record_id === id).reverse().map((r) => ({ field: r.field, source: r.source_system, sourceRef: r.source_ref, observedAt: r.observed_at, writtenAt: r.written_at })),
    conflicts: t.conflicts.filter((c) => c.canonical_record_id === id).reverse().map((c) => conflictItem(c, deps.twentyPublicUrl)),
    sources: t.identity_map.filter((r) => r.canonical_record_id === id).map((r) => ({ system: r.source_system, type: r.source_object_type, id: r.source_record_id, matchRule: r.match_rule, lastSeenAt: r.last_seen_at })),
    syncs: history,
    signals: t.signals.filter((s) => s.company_id === id).reverse().slice(0, 20).map(signalItem),
    icp: latestScore ? icpItem(latestScore) : icpFromCompany(company),
  };
}

async function contacts(deps: ProcessDeps, params: Record<string, unknown>) {
  const page = await deps.twenty.listPeople({ search: str(params.search, 80), limit: int(params.limit, 25, 5, 60), cursor: str(params.cursor, 400) || undefined });
  const companies = await companyMap(deps, page.people.map((p) => p.companyId ?? ""));
  return { total: page.total, nextCursor: page.nextCursor ?? "", createFields: fieldValues(deps, "person", {}), items: page.people.map((p) => contactSummary(p, deps.twentyPublicUrl, companies)) };
}

async function companyMap(deps: ProcessDeps, ids: string[]) {
  const list = await deps.twenty.getCompaniesByIds(ids.filter(Boolean)).catch(() => [] as TwentyCompany[]);
  return new Map(list.map((c) => [c.id, c]));
}

async function contact(deps: ProcessDeps, params: Record<string, unknown>) {
  const id = str(params.id, 64);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { found: false, message: "Pick a contact." };
  const person = await deps.twenty.getPerson(id);
  if (!person || person.deletedAt) return { found: false, message: "This contact is not in X3 (deleted or never created)." };
  const [companies, notes, t] = await Promise.all([
    companyMap(deps, [person.companyId ?? ""]),
    deps.twenty.listNotes({ type: "person", id }).catch(() => undefined),
    deps.store.tabs(["field_provenance", "outreach"] as const).catch(async () => ({ ...(await deps.store.tabs(["field_provenance"] as const)), outreach: [] as Row[] })),
  ]);
  const company = person.companyId ? companies.get(person.companyId) : undefined;
  return {
    found: true,
    contact: contactSummary(person, deps.twentyPublicUrl, companies),
    company: company ? companySummary(company, deps.twentyPublicUrl) : null,
    fields: fieldValues(deps, "person", person),
    notes: notes ? notes.map(noteItem) : null,
    provenance: t.field_provenance.filter((r) => r.canonical_record_id === id).reverse().slice(0, 40).map((r) => ({ field: r.field, source: r.source_system, sourceRef: r.source_ref, observedAt: r.observed_at, writtenAt: r.written_at })),
    outreach: t.outreach.filter((r) => r.person_id === id).reverse().slice(0, 20).map((r) => ({ id: r.outreach_id, subject: r.subject, status: r.status, updatedAt: r.updated_at || r.created_at })),
  };
}

/** Global search: companies by name or website, contacts by name, email or title. */
async function search(deps: ProcessDeps, params: Record<string, unknown>) {
  const q = str(params.q, 80);
  if (q.length < 2) return { q, results: [] };
  const [cs, ps] = await Promise.all([deps.twenty.listCompanies({ search: q, limit: 6 }), deps.twenty.listPeople({ search: q, limit: 6 })]);
  const companies = await companyMap(deps, ps.people.map((p) => p.companyId ?? ""));
  return {
    q,
    results: [
      ...cs.companies.map((c) => ({ type: "company", id: c.id, label: c.name ?? "(no name)", sub: c.domainName?.primaryLinkUrl?.replace(/^https?:\/\//, "") ?? "" })),
      ...ps.people.map((p) => {
        const c = contactSummary(p, deps.twentyPublicUrl, companies);
        return { type: "contact", id: c.id, label: c.name, sub: [c.title, c.company || c.email].filter(Boolean).join(" · ") };
      }),
    ],
    more: cs.total > cs.companies.length || ps.total > ps.people.length,
  };
}

export function signalItem(s: Row) {
  return {
    id: s.signal_id,
    companyId: s.company_id,
    company: s.company_name,
    domain: s.domain,
    category: s.category,
    title: s.title,
    url: s.source_url,
    observedAt: s.observed_at,
    confidence: s.confidence === "" || s.confidence === undefined ? null : Number(s.confidence),
    source: s.source_system,
    status: s.status,
  };
}

export function icpItem(r: Row) {
  const parsed = parseIcpReasons(r.reasons);
  return { score: Number(r.score), band: r.band, ruleVersion: r.rule_version, disqualified: r.disqualified === "true", reasons: parsed.reasons, coverage: parsed.coverage ?? null, components: parsed.components, scoredAt: r.scored_at };
}

/** ICP as Twenty holds it, for when the State sheet has no score row (e.g. restored from an older backup). */
function icpFromCompany(c: TwentyCompany) {
  if (typeof c.prodtusIcpScore !== "number" || !c.prodtusIcpBand) return null;
  return {
    score: c.prodtusIcpScore, band: String(c.prodtusIcpBand), ruleVersion: String(c.prodtusIcpRuleVersion ?? ""), disqualified: c.prodtusIcpBand === "disqualified",
    reasons: String(c.prodtusIcpReasons ?? "").split("\n").filter(Boolean), coverage: null, components: [], scoredAt: String(c.prodtusIcpScoredAt ?? ""),
  };
}

async function signals(deps: ProcessDeps, params: Record<string, unknown>, now: Date) {
  let rows: Row[] = [];
  try {
    rows = (await deps.store.tabs(["signals"] as const)).signals;
  } catch {
    return { available: false, items: [], total: 0, counts: {}, message: "The signals tab does not exist yet. Run scripts/setup-sheets.mjs." };
  }
  const status = str(params.status, 30);
  let list = rows.filter((s) => s.status !== "duplicate" && (status ? s.status === status : s.status !== "dismissed")).reverse().map(signalItem);
  const possibleDuplicates = rows.filter((s) => s.status === "possible_duplicate").length;
  const counts: Record<string, number> = {};
  for (const s of list) counts[s.category ?? ""] = (counts[s.category ?? ""] ?? 0) + 1;
  const category = str(params.category, 40);
  const days = int(params.days, 30, 1, 365);
  const minConfidence = Number(params.minConfidence ?? 0) || 0;
  const since = now.getTime() - days * DAY;
  list = list.filter((s) => within(s.observedAt, since));
  if (category) list = list.filter((s) => s.category === category);
  if (minConfidence) list = list.filter((s) => (s.confidence ?? 0) >= minConfidence);
  const limit = int(params.limit, 25, 5, 100);
  const offset = int(params.offset, 0, 0, 100000);
  return { available: true, total: list.length, counts, possibleDuplicates, offset, limit, items: list.slice(offset, offset + limit) };
}

async function workflows(deps: ProcessDeps, params: Record<string, unknown>, now: Date, ctx: ViewContext) {
  const t = await deps.store.tabs(["workflow_runs", "event_receipts"] as const);
  const since = now.getTime() - 7 * DAY;
  const last = lastRuns(t.workflow_runs);
  let twenty = { ok: true, message: "Reachable" };
  try {
    await deps.twenty.health();
  } catch (e) {
    twenty = { ok: false, message: (e as Error).message };
  }
  const key = str(params.workflow, 60);
  const runs = t.workflow_runs.filter((r) => !key || r.workflow_key === key).reverse().slice(0, int(params.limit, 30, 5, 100));
  return {
    health: {
      twenty,
      sheets: { ok: true, message: "State sheet read" },
      opengtm: ctx.openGtmConfigured ? { ok: last.opengtm_prospect_sync_v1?.status !== "failed", message: last.opengtm_prospect_sync_v1 ? `Last sync ${last.opengtm_prospect_sync_v1.status}` : "Configured, no sync yet" } : { ok: false, message: "Not configured" },
    },
    catalogue: WORKFLOW_CATALOGUE.map((w) => {
      const recent = t.workflow_runs.filter((r) => r.workflow_key === w.key && within(r.started_at, since));
      return {
        ...w,
        runnable: w.runnable && (w.key !== "opengtm_prospect_sync_v1" || Boolean(ctx.openGtmConfigured)),
        last: last[w.key] ?? null,
        succeeded7d: recent.filter((r) => r.status === "succeeded").length,
        failed7d: recent.filter((r) => r.status === "failed").length,
      };
    }),
    runs: runs.map((r) => ({
      id: r.run_id,
      workflow: r.workflow_key,
      status: r.status,
      trigger: r.trigger_source,
      entityRef: r.entity_ref,
      startedAt: r.started_at,
      durationMs: Number(r.duration_ms || 0),
      execution: r.n8n_execution_id,
      error: r.error_summary,
    })),
    attention: prospectsFromReceipts(t.event_receipts, deps.twentyPublicUrl, now).filter((p) => ["failed", "dead_letter", "retrying", "unknown"].includes(p.state)),
  };
}

// ── Actions ────────────────────────────────────────────────────────────────────────────────────

const ActionRequest = z
  .object({
    request_id: z.string().uuid(),
    actor: z.string().trim().min(3).max(200),
    action: z.enum([
      "review.resolve", "conflict.resolve", "event.release", "workflow.run", "signal.review", "icp.rescore",
      "outreach.draft", "outreach.update", "outreach.submit", "outreach.approve", "outreach.reject", "outreach.cancel", "outreach.send",
      "outreach.resolve_unknown", "outreach.outcome", "suppression.add", "suppression.lift",
      "company.update", "company.create", "contact.update", "contact.create", "note.create",
    ]),
    entity_ref: z.string().trim().min(1).max(300),
    payload: z.record(z.unknown()).default({}),
  })
  .strict();

export type ActionReply = { ok: boolean; status: "done" | "duplicate" | "rejected" | "failed"; message: string; request_id?: string; result?: unknown };

/** Starts a runnable workflow in-process and returns its summary. Provided by the n8n Code node. */
export type WorkflowRunners = Partial<Record<string, (ctx: { actor: string; requestId: string }) => Promise<Record<string, unknown>>>>;

export async function workbenchAction(deps: ProcessDeps, raw: unknown, ctx: { now?: () => Date; runners?: WorkflowRunners; icpRules?: IcpRules; outbound?: OutboundConfig } = {}): Promise<ActionReply> {
  const parsed = ActionRequest.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, status: "rejected", message: `Bad request: ${issuesOf(parsed).join("; ")}` };
  }
  const req = parsed.data;
  const clock = ctx.now ?? (() => new Date());
  const action = `workbench.${req.action}`;

  // Idempotent on request_id: a retried click returns the first outcome and changes nothing.
  const seen = (await deps.store.find("audit_log", "correlation_id", req.request_id)).find((r) => r.action === action);
  if (seen) {
    return { ok: seen.outcome === "done", status: "duplicate", request_id: req.request_id, message: `Already handled: ${seen.details ? JSON.parse(seen.details).message ?? seen.outcome : seen.outcome}` };
  }

  let reply: ActionReply;
  let entityType = "";
  try {
    switch (req.action) {
      case "review.resolve":
        entityType = "review_item";
        reply = await resolveReview(deps, req, clock);
        break;
      case "conflict.resolve":
        entityType = "conflict";
        reply = await resolveConflict(deps, req, clock);
        break;
      case "event.release":
        entityType = "idempotency_key";
        reply = await releaseEvent(deps, req, clock);
        break;
      case "workflow.run":
        entityType = "workflow";
        reply = await runWorkflow(req, ctx.runners ?? {});
        break;
      case "signal.review":
        entityType = "signal";
        reply = await reviewSignal(deps, req);
        break;
      case "icp.rescore":
        entityType = "company";
        reply = await rescore(deps, req, ctx.icpRules ?? DEFAULT_ICP_RULES, clock);
        break;
      case "outreach.draft":
        entityType = "company";
        reply = await createDraft(deps, req, ctx.outbound ?? NO_OUTBOUND, clock());
        break;
      case "company.update":
      case "contact.update":
        entityType = req.action === "company.update" ? "company" : "person";
        reply = await crmUpdate(deps, entityType as "company" | "person", req.entity_ref, req.payload.changes, { actor: req.actor, requestId: req.request_id, now: clock() });
        break;
      case "company.create":
        entityType = "company";
        reply = await crmCreateCompany(deps, req.payload.form, { actor: req.actor, requestId: req.request_id, now: clock() });
        break;
      case "contact.create":
        entityType = "person";
        reply = await crmCreatePerson(deps, req.payload.form, { actor: req.actor, requestId: req.request_id, now: clock() });
        break;
      case "note.create":
        entityType = "note";
        reply = await noteCreate(deps, req.entity_ref, req.payload, { actor: req.actor, requestId: req.request_id, now: clock() });
        break;
      case "suppression.add":
      case "suppression.lift":
        entityType = "suppression";
        reply = await suppressionAction(deps, req.action, req, clock());
        break;
      default:
        entityType = "outreach";
        reply = await outreachAction(deps, req.action, req, ctx.outbound ?? NO_OUTBOUND, clock());
    }
  } catch (e) {
    reply = { ok: false, status: "failed", message: `Failed: ${(e as Error).message}` };
  }
  reply.request_id = req.request_id;
  // Rejections that changed nothing are not recorded, so the same request can be sent again once fixed.
  if (reply.status === "done" || reply.status === "failed") {
    await deps.store.append("audit_log", {
      ts: clock().toISOString(),
      actor: req.actor,
      action,
      entity_type: entityType,
      entity_ref: req.entity_ref,
      outcome: reply.status,
      correlation_id: req.request_id,
      details: JSON.stringify({ message: reply.message, payload: req.payload }).slice(0, 2000),
    });
  }
  return reply;
}

type Req = z.infer<typeof ActionRequest>;

async function resolveReview(deps: ProcessDeps, req: Req, clock: () => Date): Promise<ActionReply> {
  const decision = str(req.payload.decision, 20);
  if (decision !== "resolved" && decision !== "dismissed") return { ok: false, status: "rejected", message: "Decision must be resolved or dismissed." };
  const [row] = await deps.store.find("review_queue", "review_id", req.entity_ref);
  if (!row) return { ok: false, status: "rejected", message: "Review item not found." };
  if (row.status !== "open") return { ok: false, status: "rejected", message: `Already ${row.status} by ${row.resolved_by || "someone"}.` };
  const at = clock().toISOString();
  await deps.store.update("review_queue", Number(row._row), { status: decision, resolved_by: req.actor, resolved_at: at });
  const [after] = await deps.store.find("review_queue", "review_id", req.entity_ref);
  if (after?.status !== decision) return { ok: false, status: "failed", message: "The change did not stick; reload and try again." };
  return { ok: true, status: "done", message: decision === "resolved" ? "Marked as resolved." : "Dismissed.", result: reviewItem(after) };
}

async function resolveConflict(deps: ProcessDeps, req: Req, clock: () => Date): Promise<ActionReply> {
  const decision = str(req.payload.decision, 20);
  if (decision !== "keep_current" && decision !== "apply_proposed") return { ok: false, status: "rejected", message: "Decision must be keep_current or apply_proposed." };
  const [row] = await deps.store.find("conflicts", "conflict_id", req.entity_ref);
  if (!row) return { ok: false, status: "rejected", message: "Conflict not found." };
  if (row.status && row.status !== "open") return { ok: false, status: "rejected", message: `Already ${row.status}.` };
  const at = clock().toISOString();
  if (decision === "keep_current") {
    await deps.store.update("conflicts", Number(row._row), { status: "kept_current" });
    const [after] = await deps.store.find("conflicts", "conflict_id", req.entity_ref);
    if (after?.status !== "kept_current") return { ok: false, status: "failed", message: "The change did not stick; reload and try again." };
    return { ok: true, status: "done", message: `Kept the CRM value for ${row.field}.` };
  }
  // apply_proposed: an operator's explicit choice to overwrite one company field.
  const field = row.field ?? "";
  if (row.entity_type !== "company" || !COMPANY_POLICY[field]) return { ok: false, status: "rejected", message: `Only company fields can be applied from here (${row.entity_type}.${field}).` };
  const company = await deps.twenty.getCompany(row.canonical_record_id ?? "");
  if (!company || company.deletedAt) return { ok: false, status: "rejected", message: "The company is no longer in X3." };
  const current = String(currentCompanyValues(company)[field] ?? "");
  if (current !== (row.current_value ?? "")) {
    return { ok: false, status: "rejected", message: `Someone changed ${field} in X3 since this conflict was logged (now "${current}"). Review it in X3.` };
  }
  const proposed = row.proposed_value ?? "";
  if (field === "employees" && !/^\d+$/.test(proposed)) return { ok: false, status: "rejected", message: "Proposed employees value is not a whole number." };
  await deps.twenty.updateCompany(company.id, toTwentyCompanyPatch({ [field]: proposed }));
  const check = await deps.twenty.getCompany(company.id);
  if (String(currentCompanyValues(check ?? company)[field] ?? "") !== proposed) {
    return { ok: false, status: "failed", message: `X3 did not keep the new ${field}; nothing recorded as applied.` };
  }
  await deps.store.update("conflicts", Number(row._row), { status: "applied" });
  await deps.store.append("field_provenance", {
    entity_type: "company", canonical_record_id: company.id, field, source_system: row.proposed_source ?? "", source_ref: `conflict:${row.conflict_id} approved by ${req.actor}`,
    observed_at: row.created_at ?? "", written_at: at, correlation_id: req.request_id,
  });
  return { ok: true, status: "done", message: `Updated ${field} in X3 to "${proposed}".` };
}

async function releaseEvent(deps: ProcessDeps, req: Req, _clock: () => Date): Promise<ActionReply> {
  const receipts = await deps.store.find("event_receipts", "idempotency_key", req.entity_ref);
  if (!receipts.length) return { ok: false, status: "rejected", message: "No sync found for that key." };
  if (receipts.some((r) => r.status === "succeeded")) return { ok: false, status: "rejected", message: "This record already synced; nothing to retry." };
  if (receipts.some((r) => r.status === "processing" && r.received_at && Date.now() - Date.parse(r.received_at) < STALE_PROCESSING_MS)) {
    return { ok: false, status: "rejected", message: "A sync for this record is running now. Wait a minute and reload." };
  }
  const toRelease = receipts.filter((r) => r.status === "failed" || r.status === "dead_letter");
  if (!toRelease.length) return { ok: false, status: "rejected", message: "Nothing failed for this record." };
  for (const r of toRelease) await deps.store.update("event_receipts", Number(r._row), { status: "released" });
  const after = await deps.store.find("event_receipts", "idempotency_key", req.entity_ref);
  if (after.some((r) => r.status === "failed" || r.status === "dead_letter")) return { ok: false, status: "failed", message: "Some attempts could not be cleared; reload and try again." };
  const source = receipts[0]!.source_system;
  const next = source === "opengtm" ? "the next Boomerang sync" : "the next reconciliation";
  return { ok: true, status: "done", message: `Cleared ${toRelease.length} failed attempt(s). ${next[0]!.toUpperCase()}${next.slice(1)} will retry it, or run it now.` };
}

async function runWorkflow(req: Req, runners: WorkflowRunners): Promise<ActionReply> {
  const info = WORKFLOW_CATALOGUE.find((w) => w.key === req.entity_ref);
  if (!info || !info.runnable) return { ok: false, status: "rejected", message: "That workflow cannot be started from the workbench." };
  const run = runners[info.key];
  if (!run) return { ok: false, status: "rejected", message: `${info.name} is not configured on this server.` };
  const summary = await run({ actor: req.actor, requestId: req.request_id });
  const failed = Number(summary.failed ?? 0);
  return {
    ok: failed === 0,
    status: failed === 0 ? "done" : "failed",
    message: failed === 0 ? `${info.name} finished.` : `${info.name} finished with ${failed} failed record(s); see Workflow centre.`,
    result: summary,
  };
}

async function reviewSignal(deps: ProcessDeps, req: Req): Promise<ActionReply> {
  const decision = str(req.payload.decision, 20);
  if (decision !== "keep" && decision !== "dismiss") return { ok: false, status: "rejected", message: "Decision must be keep or dismiss." };
  const [row] = await deps.store.find("signals", "signal_id", req.entity_ref);
  if (!row) return { ok: false, status: "rejected", message: "Signal not found." };
  const target = decision === "keep" ? "confirmed" : "dismissed";
  if (row.status === target) return { ok: false, status: "rejected", message: `Already ${target}.` };
  if (decision === "keep" && row.status !== "possible_duplicate") return { ok: false, status: "rejected", message: "Only possible duplicates need keeping." };
  await deps.store.update("signals", Number(row._row), { status: target });
  const [after] = await deps.store.find("signals", "signal_id", req.entity_ref);
  if (after?.status !== target) return { ok: false, status: "failed", message: "The change did not stick; reload and try again." };
  return { ok: true, status: "done", message: decision === "keep" ? "Kept: it now counts towards the ICP score at the next scoring run." : "Dismissed: it no longer counts.", result: signalItem(after) };
}

async function rescore(deps: ProcessDeps, req: Req, rules: IcpRules, clock: () => Date): Promise<ActionReply> {
  if (!/^[0-9a-f-]{36}$/i.test(req.entity_ref)) return { ok: false, status: "rejected", message: "Pick an account." };
  const [r] = await scoreCompanies(deps, rules, { now: clock(), companyIds: [req.entity_ref], correlationId: req.request_id });
  if (!r) return { ok: false, status: "rejected", message: "This company is not in X3." };
  if (r.action === "failed") return { ok: false, status: "failed", message: `Scoring failed: ${r.error}` };
  if (r.action === "skipped_no_domain") return { ok: false, status: "rejected", message: "This company has no website, so it cannot be scored." };
  const label = r.band === "insufficient_data" ? "not enough data" : r.band;
  return { ok: true, status: "done", message: r.action === "unchanged" ? `Score unchanged: ${r.score} (${label}).` : `Scored ${r.score} (${label}).`, result: r };
}

/** A workflow_runs row for runs started from the workbench. */
export function workbenchRunRow(workflowKey: string, started: Date, finished: Date, status: string, executionId: string, requestId: string, error = "") {
  return {
    run_id: randomUUID(), workflow_key: workflowKey, workflow_version: "1.0.0", trigger_source: "workbench", entity_ref: "",
    status, started_at: started.toISOString(), finished_at: finished.toISOString(), duration_ms: finished.getTime() - started.getTime(),
    correlation_id: requestId, n8n_execution_id: executionId, error_summary: error,
  };
}
