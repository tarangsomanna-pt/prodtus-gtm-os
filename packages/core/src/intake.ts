import { randomUUID } from "node:crypto";
import { type EnvelopeV1, parseEnvelope } from "./envelope";
import { COMPANY_POLICY, PERSON_POLICY, mergeFields, type Conflict } from "./fieldPolicy";
import { HEADER_EVENT_ID, verify } from "./hmac";
import { HttpError } from "./http";
import { contentHash, idempotencyKey, normaliseDomain, normaliseIntake, splitName } from "./identity";
import { type ReceiptRow, decideClaim } from "./idempotency";
import type { SheetsClient } from "./sheets";
import type { StateStore } from "./state";
import type { TwentyClient, TwentyCompany, TwentyPerson } from "./twenty";

export const WORKFLOW_KEY = "gsheets_intake_v1";
export const WORKFLOW_VERSION = "1.0.0";

export type IntakeEnv = {
  hmacSecret: string;
  /** "spreadsheetId:sheetId" pairs that may send events. */
  allowedSheets: string[];
  toleranceSeconds?: number;
};

export type HttpReply = { status: number; body: Record<string, unknown> };

export type VerifiedRequest =
  | { ok: true; envelope: EnvelopeV1; correlationId: string }
  | { ok: false; reply: HttpReply };

export function parseAllowedSheets(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** Step 1: everything that can be checked without touching any other system. */
export function verifyRequest(input: {
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  env: IntakeEnv;
  nowSeconds: number;
}): VerifiedRequest {
  const correlationId = randomUUID();
  const reject = (status: number, reason: string, details?: string[]): VerifiedRequest => ({
    ok: false,
    reply: { status, body: { status: "rejected", reason, correlation_id: correlationId, ...(details ? { details } : {}) } },
  });

  const v = verify({
    headers: input.headers,
    rawBody: input.rawBody,
    secret: input.env.hmacSecret,
    nowSeconds: input.nowSeconds,
    toleranceSeconds: input.env.toleranceSeconds,
  });
  if (!v.ok) {
    const status = v.reason === "body_too_large" ? 413 : v.reason === "no_secret_configured" ? 500 : 401;
    return reject(status, v.reason);
  }

  let json: unknown;
  try {
    json = JSON.parse(input.rawBody);
  } catch {
    return reject(400, "malformed_json");
  }
  const parsed = parseEnvelope(json);
  if (!parsed.ok) return reject(422, parsed.reason, parsed.details);
  const env = parsed.envelope;

  const headerEventId = Object.entries(input.headers).find(([k]) => k.toLowerCase() === HEADER_EVENT_ID)?.[1];
  if (headerEventId !== undefined && String(headerEventId) !== env.event_id) return reject(400, "event_id_mismatch");

  if (!input.env.allowedSheets.includes(`${env.source.spreadsheet_id}:${env.source.sheet_id}`)) {
    return reject(403, "sheet_not_allowlisted");
  }

  const hash = contentHash(env.data);
  if (hash !== env.content_hash) return reject(422, "content_hash_mismatch");
  const key = idempotencyKey({
    spreadsheetId: env.source.spreadsheet_id,
    sheetId: env.source.sheet_id,
    recordId: env.source.record_id,
    contentHash: hash,
  });
  if (key !== env.idempotency_key) return reject(422, "idempotency_key_mismatch");

  return { ok: true, envelope: env, correlationId };
}

/**
 * A source-neutral unit of work: one intake row or one OpenGTM workbook row, ready to be claimed
 * and synced into Twenty. Both sources share the claim, matching, field policy and audit logic.
 */
export type Enrichment = {
  industry?: string;
  employees?: number;
  linkedinUrl?: string;
  description?: string;
  emailStatus?: string;
  /** Phase 5 ICP inputs (Twenty custom fields). */
  country?: string;
  technologies?: string;
  annualRevenueUsd?: number;
  headcountGrowthPct?: number;
};

export type SyncRecord = {
  sourceSystem: "google_sheets" | "opengtm";
  sourceObjectType: "intake_row" | "workbook_row";
  sourceRecordId: string;
  /** Human-readable reference for logs and review, e.g. "Prospect Intake#<uuid>". */
  sourceRef: string;
  eventId: string;
  eventType: string;
  idempotencyKey: string;
  contentHash: string;
  data: EnvelopeV1["data"];
  enrichment?: Enrichment;
  actor?: string;
  /** Present for Sheets intake: where to write the outcome back. */
  sheet?: { spreadsheetId: string; sheetName: string };
};

export function recordFromEnvelope(env: EnvelopeV1): SyncRecord {
  return {
    sourceSystem: "google_sheets",
    sourceObjectType: "intake_row",
    sourceRecordId: env.source.record_id,
    sourceRef: `${env.source.sheet_name}#${env.source.record_id}`,
    eventId: env.event_id,
    eventType: env.event_type,
    idempotencyKey: env.idempotency_key,
    contentHash: env.content_hash,
    data: env.data,
    actor: env.actor?.email,
    sheet: { spreadsheetId: env.source.spreadsheet_id, sheetName: env.source.sheet_name },
  };
}

export type ClaimResult =
  | { kind: "owner"; receiptRow: number; claimToken: string; reply: HttpReply }
  | { kind: "duplicate"; receiptRow: number; reply: HttpReply };

function receiptFromRow(r: Record<string, string>): ReceiptRow {
  return {
    rowNumber: Number(r._row),
    idempotency_key: r.idempotency_key ?? "",
    claim_token: r.claim_token ?? "",
    status: r.status ?? "",
    received_at: r.received_at || undefined,
    attempts: Number(r.attempts || 0),
  };
}

/** "Company · domain" for operator lists. Company data only: no contact name or email. */
export function recordSubject(rec: SyncRecord): string {
  const domain = normaliseDomain(rec.data.website);
  return [rec.data.company_name?.trim(), domain].filter(Boolean).join(" · ").slice(0, 200);
}

/** Store the receipt before any side effect, then decide who owns the idempotency key. */
export async function claimRecord(
  store: StateStore,
  rec: SyncRecord,
  ctx: { correlationId: string; executionId?: string; now?: Date },
): Promise<ClaimResult> {
  const now = ctx.now ?? new Date();
  const claimToken = randomUUID();
  const receiptRow = await store.append("event_receipts", {
    event_id: rec.eventId,
    idempotency_key: rec.idempotencyKey,
    claim_token: claimToken,
    event_type: rec.eventType,
    source_system: rec.sourceSystem,
    source_ref: rec.sourceRef,
    content_hash: rec.contentHash,
    received_at: now.toISOString(),
    status: "processing",
    attempts: 1,
    correlation_id: ctx.correlationId,
    n8n_execution_id: ctx.executionId ?? "",
    ...((await store.hasColumn("event_receipts", "subject")) ? { subject: recordSubject(rec) } : {}),
  });

  const rows = (await store.find("event_receipts", "idempotency_key", rec.idempotencyKey)).map(receiptFromRow);
  if (!rows.some((r) => r.claim_token === claimToken)) {
    rows.push({ rowNumber: receiptRow, idempotency_key: rec.idempotencyKey, claim_token: claimToken, status: "processing", received_at: now.toISOString() });
  }
  const decision = decideClaim(rows, claimToken, now);

  if (decision.kind === "owner") {
    return {
      kind: "owner",
      receiptRow,
      claimToken,
      reply: { status: 202, body: { status: "accepted", event_id: rec.eventId, correlation_id: ctx.correlationId } },
    };
  }
  await store.update("event_receipts", receiptRow, { status: "duplicate", finished_at: now.toISOString() });
  const owner = decision.kind === "duplicate" ? decision.owner : undefined;
  return {
    kind: "duplicate",
    receiptRow,
    reply: {
      status: 200,
      body: { status: "duplicate", event_id: rec.eventId, correlation_id: ctx.correlationId, original_status: owner?.status ?? "unknown" },
    },
  };
}

export function claimEvent(store: StateStore, envelope: EnvelopeV1, ctx: { correlationId: string; executionId?: string; now?: Date }) {
  return claimRecord(store, recordFromEnvelope(envelope), ctx);
}

export type IntakeOutcome = {
  status: "succeeded" | "needs_manual_review" | "failed";
  outcome: string;
  companyId?: string;
  personId?: string;
  companyUrl?: string;
  conflicts: Conflict[];
  message: string;
  errorCode?: string;
  retryable?: boolean;
};

export type ProcessDeps = {
  store: StateStore;
  twenty: TwentyClient;
  /** Public Twenty URL for operator links (the API URL may be an internal hostname). */
  twentyPublicUrl: string;
  /** Optional: write the outcome back onto the operator's intake row. */
  intakeSheets?: SheetsClient;
  /** True once scripts/setup-twenty.mjs has created the Prodtus custom fields in Twenty. */
  twentyCustomFields?: boolean;
  actor?: string;
};

type Normalised = ReturnType<typeof normaliseIntake>;

async function findIdentity(deps: ProcessDeps, rec: SyncRecord, objectType: "company" | "person") {
  return (await deps.store.find("identity_map", "source_record_id", rec.sourceRecordId)).find(
    (r) => r.source_system === rec.sourceSystem && r.canonical_object_type === objectType,
  );
}

/** Twenty fields an enrichment can fill (standard ones always; custom ones once created). */
function companyEnrichmentFields(deps: ProcessDeps, rec: SyncRecord, nowIso: string): Record<string, string | undefined> {
  const e = rec.enrichment ?? {};
  const out: Record<string, string | undefined> = {
    employees: e.employees !== undefined ? String(e.employees) : undefined,
    linkedinUrl: e.linkedinUrl,
  };
  if (deps.twentyCustomFields) {
    out.industry = e.industry;
    out.prodtusDescription = e.description;
    out.prodtusSource = rec.sourceSystem;
    out.prodtusSourceRef = rec.sourceRef;
    if (rec.sourceSystem === "opengtm") out.prodtusLastEnrichedAt = nowIso;
    out.prodtusHqCountry = e.country;
    out.prodtusTechnologies = e.technologies;
    out.prodtusAnnualRevenueUsd = e.annualRevenueUsd !== undefined ? String(e.annualRevenueUsd) : undefined;
    out.prodtusHeadcountGrowthPct = e.headcountGrowthPct !== undefined ? String(e.headcountGrowthPct) : undefined;
  }
  return out;
}

const NUMBER_FIELDS = new Set(["prodtusAnnualRevenueUsd", "prodtusHeadcountGrowthPct"]);

/** Converts flat policy values into Twenty's field shapes. */
export function toTwentyCompanyPatch(flat: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) {
    if (k === "employees" || NUMBER_FIELDS.has(k)) out[k] = Number(v);
    else if (k === "linkedinUrl") out.linkedinLink = { primaryLinkUrl: v };
    else out[k] = v;
  }
  return out;
}

const ALWAYS_UPDATE = new Set(["prodtusSource", "prodtusSourceRef", "prodtusLastEnrichedAt"]);

async function resolveCompany(
  deps: ProcessDeps,
  rec: SyncRecord,
  n: Normalised,
  nowIso: string,
): Promise<{ company?: TwentyCompany; created: boolean; matchRule: string; candidates: TwentyCompany[] }> {
  const enrichment = Object.fromEntries(Object.entries(companyEnrichmentFields(deps, rec, nowIso)).filter(([, v]) => v !== undefined && v !== "")) as Record<string, string>;
  // 1. Identity map: this source record was synced before.
  const mapped = await findIdentity(deps, rec, "company");
  if (mapped?.canonical_record_id) {
    const c = await deps.twenty.getCompany(mapped.canonical_record_id);
    if (c && !c.deletedAt) return { company: c, created: false, matchRule: "identity_map", candidates: [] };
  }
  // 2. Normalised domain.
  const matches = await deps.twenty.findCompaniesByDomain(n.domain!);
  if (matches.length === 1) return { company: matches[0], created: false, matchRule: "domain", candidates: [] };
  if (matches.length > 1) return { created: false, matchRule: "domain_ambiguous", candidates: matches };
  // 3. Create. Name falls back to the domain; it is never used for matching.
  const company = await deps.twenty.createCompany({ name: n.companyName ?? n.domain!, domain: n.domain!, extra: toTwentyCompanyPatch(enrichment) });
  return { company, created: true, matchRule: "created", candidates: [] };
}

export function currentCompanyValues(c: TwentyCompany): Record<string, unknown> {
  return {
    name: c.name,
    employees: c.employees === null || c.employees === undefined ? "" : String(c.employees),
    linkedinUrl: (c.linkedinLink as { primaryLinkUrl?: string } | undefined)?.primaryLinkUrl ?? "",
    industry: c.industry ?? "",
    prodtusDescription: c.prodtusDescription ?? "",
    prodtusSource: c.prodtusSource ?? "",
    prodtusSourceRef: c.prodtusSourceRef ?? "",
    prodtusLastEnrichedAt: c.prodtusLastEnrichedAt ?? "",
    prodtusHqCountry: c.prodtusHqCountry ?? "",
    prodtusTechnologies: c.prodtusTechnologies ?? "",
    prodtusAnnualRevenueUsd: c.prodtusAnnualRevenueUsd === null || c.prodtusAnnualRevenueUsd === undefined ? "" : String(c.prodtusAnnualRevenueUsd),
    prodtusHeadcountGrowthPct: c.prodtusHeadcountGrowthPct === null || c.prodtusHeadcountGrowthPct === undefined ? "" : String(c.prodtusHeadcountGrowthPct),
  };
}

async function resolvePerson(
  deps: ProcessDeps,
  rec: SyncRecord,
  n: Normalised,
  companyId: string,
): Promise<{ person?: TwentyPerson; created: boolean; candidates: TwentyPerson[]; conflicts: Conflict[] }> {
  if (!n.email) return { created: false, candidates: [], conflicts: [] };
  const matches = await deps.twenty.findPeopleByEmail(n.email);
  const { firstName, lastName } = splitName(n.contactName);
  const custom: Record<string, unknown> = {};
  if (deps.twentyCustomFields) {
    custom.prodtusSource = rec.sourceSystem;
    custom.prodtusSourceRef = rec.sourceRef;
    if (rec.enrichment?.emailStatus) custom.prodtusEmailStatus = rec.enrichment.emailStatus;
  }
  if (matches.length > 1) return { created: false, candidates: matches, conflicts: [] };
  if (matches.length === 0) {
    const person = await deps.twenty.createPerson({ firstName, lastName, email: n.email, jobTitle: n.title, companyId, extra: custom });
    return { person, created: true, candidates: [], conflicts: [] };
  }
  const p = matches[0]!;
  const { patch, conflicts } = mergeFields(
    { firstName: p.name?.firstName, lastName: p.name?.lastName, jobTitle: p.jobTitle, companyId: p.companyId ?? "" },
    { firstName, lastName, jobTitle: n.title, companyId },
    PERSON_POLICY,
    rec.sourceSystem,
  );
  const body: Record<string, unknown> = {};
  if (patch.firstName || patch.lastName) {
    body.name = { firstName: patch.firstName ?? p.name?.firstName ?? "", lastName: patch.lastName ?? p.name?.lastName ?? "" };
  }
  if (patch.jobTitle) body.jobTitle = patch.jobTitle;
  if (patch.companyId) body.companyId = patch.companyId;
  if (deps.twentyCustomFields && rec.enrichment?.emailStatus && !p.prodtusEmailStatus) body.prodtusEmailStatus = rec.enrichment.emailStatus;
  const person = Object.keys(body).length ? await deps.twenty.updatePerson(p.id, body) : p;
  return { person, created: false, candidates: [], conflicts };
}

async function upsertIdentity(deps: ProcessDeps, rec: SyncRecord, objectType: "company" | "person", canonicalId: string, rule: string, now: string) {
  const existing = await findIdentity(deps, rec, objectType);
  if (existing) {
    const patch: Record<string, unknown> = { last_seen_at: now };
    if (existing.canonical_record_id !== canonicalId) Object.assign(patch, { canonical_record_id: canonicalId, match_rule: rule });
    await deps.store.update("identity_map", Number(existing._row), patch);
  } else {
    await deps.store.append("identity_map", {
      source_system: rec.sourceSystem,
      source_object_type: rec.sourceObjectType,
      source_record_id: rec.sourceRecordId,
      canonical_object_type: objectType,
      canonical_record_id: canonicalId,
      match_rule: rule,
      created_at: now,
      last_seen_at: now,
    });
  }
}

type TaggedConflict = Conflict & { entity: "company" | "person"; recordId: string };

/** Match and write to Twenty, record provenance and the outcome. Only the claim owner calls this. */
export async function processRecord(
  deps: ProcessDeps,
  rec: SyncRecord,
  claim: { receiptRow: number },
  ctx: { correlationId: string; executionId?: string; now?: () => Date; workflowKey?: string },
): Promise<IntakeOutcome> {
  const clock = ctx.now ?? (() => new Date());
  const started = clock();
  const n = normaliseIntake(rec.data);
  let result: IntakeOutcome;
  const review = (reason: string, entity: string, details: string, candidates: string[], at: string) =>
    deps.store.append("review_queue", {
      review_id: randomUUID(), created_at: at, reason, entity_type: entity, source_ref: rec.sourceRef,
      details, candidate_ids: candidates.join(","), status: "open", correlation_id: ctx.correlationId,
    });

  try {
    if (n.problems.length) {
      await review(n.problems.join(","), rec.sourceObjectType, "", [], started.toISOString());
      result = { status: "needs_manual_review", outcome: "validation_failed", conflicts: [], message: `Needs review: ${n.problems.join(", ")}` };
    } else {
      const nowIso = clock().toISOString();
      const c = await resolveCompany(deps, rec, n, nowIso);
      if (!c.company) {
        await review("duplicate_company_candidates", "company", `domain=${n.domain}`, c.candidates.map((x) => x.id), nowIso);
        result = { status: "needs_manual_review", outcome: "duplicate_candidates", conflicts: [], message: `${c.candidates.length} companies in Twenty share ${n.domain}` };
      } else {
        const conflicts: TaggedConflict[] = [];
        const filled: string[] = [];
        if (!c.created) {
          const incoming = { name: n.companyName, ...companyEnrichmentFields(deps, rec, nowIso) };
          const current = currentCompanyValues(c.company);
          const m = mergeFields(current, incoming, COMPANY_POLICY, rec.sourceSystem);
          conflicts.push(...m.conflicts.filter((x) => !ALWAYS_UPDATE.has(x.field)).map((x) => ({ ...x, entity: "company" as const, recordId: c.company!.id })));
          if (Object.keys(m.patch).length) {
            await deps.twenty.updateCompany(c.company.id, toTwentyCompanyPatch(m.patch));
            filled.push(...Object.keys(m.patch));
          }
        } else {
          const created = companyEnrichmentFields(deps, rec, nowIso);
          filled.push(...Object.keys(created).filter((k) => created[k]));
        }
        await upsertIdentity(deps, rec, "company", c.company.id, c.matchRule, nowIso);

        for (const field of filled.filter((f) => !ALWAYS_UPDATE.has(f))) {
          await deps.store.append("field_provenance", {
            entity_type: "company", canonical_record_id: c.company.id, field, source_system: rec.sourceSystem,
            source_ref: rec.sourceRef, observed_at: nowIso, written_at: nowIso, correlation_id: ctx.correlationId,
          });
        }

        let personId: string | undefined;
        let personNote = "";
        const p = await resolvePerson(deps, rec, n, c.company.id);
        if (p.person) {
          personId = p.person.id;
          conflicts.push(...p.conflicts.map((x) => ({ ...x, entity: "person" as const, recordId: p.person!.id })));
          await upsertIdentity(deps, rec, "person", p.person.id, p.created ? "created" : "email", nowIso);
          personNote = p.created ? " Contact created." : " Contact matched by email.";
        } else if (p.candidates.length) {
          await review("duplicate_person_candidates", "person", `email=${n.email}`, p.candidates.map((x) => x.id), nowIso);
          personNote = " Several contacts share that email: sent to review.";
        }

        for (const cf of conflicts) {
          await deps.store.append("conflicts", {
            conflict_id: randomUUID(), created_at: nowIso, entity_type: cf.entity, canonical_record_id: cf.recordId,
            field: cf.field, current_value: cf.current, proposed_value: cf.proposed, proposed_source: cf.source,
            status: "open", correlation_id: ctx.correlationId,
          });
        }
        const url = `${deps.twentyPublicUrl.replace(/\/$/, "")}/object/company/${c.company.id}`;
        result = {
          status: "succeeded",
          outcome: c.created ? "company_created" : "company_matched",
          companyId: c.company.id,
          personId,
          companyUrl: url,
          conflicts: conflicts.map(({ entity: _e, recordId: _r, ...rest }) => rest),
          message: `${c.created ? "Company created" : `Company matched (${c.matchRule})`}.${personNote}${conflicts.length ? ` ${conflicts.length} conflicting value(s) kept for review.` : ""}`,
        };
      }
    }
  } catch (e) {
    const retryable = e instanceof HttpError ? e.retryable : false;
    result = {
      status: "failed",
      outcome: "error",
      conflicts: [],
      message: `Processing failed${retryable ? " (temporary; will retry)" : ""}: ${(e as Error).message}`.slice(0, 500),
      errorCode: e instanceof HttpError ? `${e.system}_${e.status}` : "internal_error",
      retryable,
    };
  }

  const finished = clock();
  await deps.store.update("event_receipts", claim.receiptRow, {
    status: result.status,
    outcome: result.outcome,
    twenty_company_id: result.companyId ?? "",
    twenty_person_id: result.personId ?? "",
    error_code: result.errorCode ?? "",
    error_summary: result.status === "failed" ? result.message : "",
    finished_at: finished.toISOString(),
  });
  await deps.store.append("workflow_runs", {
    run_id: randomUUID(), workflow_key: ctx.workflowKey ?? WORKFLOW_KEY, workflow_version: WORKFLOW_VERSION,
    trigger_source: rec.eventType, entity_ref: rec.sourceRef, status: result.status,
    started_at: started.toISOString(), finished_at: finished.toISOString(), duration_ms: finished.getTime() - started.getTime(),
    correlation_id: ctx.correlationId, n8n_execution_id: ctx.executionId ?? "", error_summary: result.status === "failed" ? result.message : "",
  });
  await deps.store.append("audit_log", {
    ts: finished.toISOString(), actor: deps.actor ?? rec.actor ?? rec.sourceSystem, action: `${rec.sourceSystem}.sync`,
    entity_type: "company", entity_ref: result.companyId ?? rec.sourceRef, outcome: result.outcome, correlation_id: ctx.correlationId,
    details: result.personId ? `person=${result.personId}` : "",
  });

  if (deps.intakeSheets && rec.sheet) {
    await writeBackToIntake(deps.intakeSheets, rec, result, finished).catch(() => {
      // The State sheet already holds the outcome; a failed write-back is repaired by reconciliation.
    });
  }
  return result;
}

export function processEvent(
  deps: ProcessDeps,
  envelope: EnvelopeV1,
  claim: { receiptRow: number },
  ctx: { correlationId: string; executionId?: string; now?: () => Date },
): Promise<IntakeOutcome> {
  return processRecord(deps, recordFromEnvelope(envelope), claim, ctx);
}

const SYNC_STATUS: Record<IntakeOutcome["status"], string> = {
  succeeded: "synced",
  needs_manual_review: "needs_review",
  failed: "failed",
};

export async function writeBackToIntake(sheets: SheetsClient, rec: SyncRecord, result: IntakeOutcome, at: Date): Promise<void> {
  if (!rec.sheet) return;
  const rows = await sheets.readRows(rec.sheet.spreadsheetId, rec.sheet.sheetName);
  const row = rows.find((r) => r.prodtus_record_id === rec.sourceRecordId);
  if (!row) return;
  // Only record a success against the content that was actually synced.
  const stale = contentHash(row) !== rec.contentHash;
  await sheets.updateRow(rec.sheet.spreadsheetId, rec.sheet.sheetName, Number(row._row), {
    sync_status: stale ? "changed_since_sync" : SYNC_STATUS[result.status],
    sync_message: result.message,
    twenty_company_id: result.companyId ?? row.twenty_company_id ?? "",
    twenty_company_url: result.companyUrl ?? row.twenty_company_url ?? "",
    last_event_id: rec.eventId,
    synced_hash: result.status === "succeeded" ? rec.contentHash : row.synced_hash ?? "",
    synced_at: at.toISOString(),
  });
}
