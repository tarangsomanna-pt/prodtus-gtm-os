import { randomUUID } from "node:crypto";
import { type EnvelopeV1, parseEnvelope } from "./envelope";
import { COMPANY_POLICY, PERSON_POLICY, mergeFields, type Conflict } from "./fieldPolicy";
import { HEADER_EVENT_ID, verify } from "./hmac";
import { HttpError } from "./http";
import { contentHash, idempotencyKey, normaliseIntake, splitName } from "./identity";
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

/** Step 2: store the receipt before any side effect, then decide who owns the idempotency key. */
export async function claimEvent(
  store: StateStore,
  envelope: EnvelopeV1,
  ctx: { correlationId: string; executionId?: string; now?: Date },
): Promise<ClaimResult> {
  const now = ctx.now ?? new Date();
  const claimToken = randomUUID();
  const receiptRow = await store.append("event_receipts", {
    event_id: envelope.event_id,
    idempotency_key: envelope.idempotency_key,
    claim_token: claimToken,
    event_type: envelope.event_type,
    source_system: envelope.source.system,
    source_ref: `${envelope.source.sheet_name}#${envelope.source.record_id}`,
    content_hash: envelope.content_hash,
    received_at: now.toISOString(),
    status: "processing",
    attempts: 1,
    correlation_id: ctx.correlationId,
    n8n_execution_id: ctx.executionId ?? "",
  });

  const rows = (await store.find("event_receipts", "idempotency_key", envelope.idempotency_key)).map(receiptFromRow);
  // Sheets reads are consistent after the append returns, but guard anyway.
  if (!rows.some((r) => r.claim_token === claimToken)) rows.push({ rowNumber: receiptRow, idempotency_key: envelope.idempotency_key, claim_token: claimToken, status: "processing", received_at: now.toISOString() });
  const decision = decideClaim(rows, claimToken, now);

  if (decision.kind === "owner") {
    return {
      kind: "owner",
      receiptRow,
      claimToken,
      reply: { status: 202, body: { status: "accepted", event_id: envelope.event_id, correlation_id: ctx.correlationId } },
    };
  }
  await store.update("event_receipts", receiptRow, { status: "duplicate", finished_at: now.toISOString() });
  const owner = decision.kind === "duplicate" ? decision.owner : undefined;
  return {
    kind: "duplicate",
    receiptRow,
    reply: {
      status: 200,
      body: {
        status: "duplicate",
        event_id: envelope.event_id,
        correlation_id: ctx.correlationId,
        original_status: owner?.status ?? "unknown",
      },
    },
  };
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
  actor?: string;
};

async function resolveCompany(
  deps: ProcessDeps,
  envelope: EnvelopeV1,
  n: ReturnType<typeof normaliseIntake>,
): Promise<{ company?: TwentyCompany; created: boolean; matchRule: string; candidates: TwentyCompany[] }> {
  const recordId = envelope.source.record_id;
  // 1. Identity map: this intake row was synced before.
  const mapped = (await deps.store.find("identity_map", "source_record_id", recordId)).find(
    (r) => r.source_system === "google_sheets" && r.canonical_object_type === "company",
  );
  if (mapped?.canonical_record_id) {
    const c = await deps.twenty.getCompany(mapped.canonical_record_id);
    if (c && !c.deletedAt) return { company: c, created: false, matchRule: "identity_map", candidates: [] };
  }
  // 2. Normalised domain.
  const matches = await deps.twenty.findCompaniesByDomain(n.domain!);
  if (matches.length === 1) return { company: matches[0], created: false, matchRule: "domain", candidates: [] };
  if (matches.length > 1) return { created: false, matchRule: "domain_ambiguous", candidates: matches };
  // 3. Create. Name falls back to the domain; it is never used for matching.
  const company = await deps.twenty.createCompany({ name: n.companyName ?? n.domain!, domain: n.domain! });
  return { company, created: true, matchRule: "created", candidates: [] };
}

async function resolvePerson(
  deps: ProcessDeps,
  n: ReturnType<typeof normaliseIntake>,
  companyId: string,
): Promise<{ person?: TwentyPerson; created: boolean; candidates: TwentyPerson[]; conflicts: Conflict[] }> {
  if (!n.email) return { created: false, candidates: [], conflicts: [] };
  const matches = await deps.twenty.findPeopleByEmail(n.email);
  const { firstName, lastName } = splitName(n.contactName);
  if (matches.length > 1) return { created: false, candidates: matches, conflicts: [] };
  if (matches.length === 0) {
    const person = await deps.twenty.createPerson({ firstName, lastName, email: n.email, jobTitle: n.title, companyId });
    return { person, created: true, candidates: [], conflicts: [] };
  }
  const p = matches[0]!;
  const { patch, conflicts } = mergeFields(
    { firstName: p.name?.firstName, lastName: p.name?.lastName, jobTitle: p.jobTitle, companyId: p.companyId ?? "" },
    { firstName, lastName, jobTitle: n.title, companyId },
    PERSON_POLICY,
    "google_sheets",
  );
  const body: Record<string, unknown> = {};
  if (patch.firstName || patch.lastName) {
    body.name = { firstName: patch.firstName ?? p.name?.firstName ?? "", lastName: patch.lastName ?? p.name?.lastName ?? "" };
  }
  if (patch.jobTitle) body.jobTitle = patch.jobTitle;
  if (patch.companyId) body.companyId = patch.companyId;
  const person = Object.keys(body).length ? await deps.twenty.updatePerson(p.id, body) : p;
  return { person, created: false, candidates: [], conflicts };
}

async function upsertIdentity(deps: ProcessDeps, recordId: string, objectType: "company" | "person", canonicalId: string, rule: string, now: string) {
  const existing = (await deps.store.find("identity_map", "source_record_id", recordId)).find(
    (r) => r.source_system === "google_sheets" && r.canonical_object_type === objectType,
  );
  if (existing) {
    const patch: Record<string, unknown> = { last_seen_at: now };
    if (existing.canonical_record_id !== canonicalId) Object.assign(patch, { canonical_record_id: canonicalId, match_rule: rule });
    await deps.store.update("identity_map", Number(existing._row), patch);
  } else {
    await deps.store.append("identity_map", {
      source_system: "google_sheets",
      source_object_type: "intake_row",
      source_record_id: recordId,
      canonical_object_type: objectType,
      canonical_record_id: canonicalId,
      match_rule: rule,
      created_at: now,
      last_seen_at: now,
    });
  }
}

/** Step 3: match and write to Twenty, record provenance and the outcome. Only the claim owner calls this. */
export async function processEvent(
  deps: ProcessDeps,
  envelope: EnvelopeV1,
  claim: { receiptRow: number },
  ctx: { correlationId: string; executionId?: string; now?: () => Date },
): Promise<IntakeOutcome> {
  const clock = ctx.now ?? (() => new Date());
  const started = clock();
  const n = normaliseIntake(envelope.data);
  const sourceRef = `${envelope.source.sheet_name}#${envelope.source.record_id}`;
  let result: IntakeOutcome;

  try {
    if (n.problems.length) {
      await deps.store.append("review_queue", {
        review_id: randomUUID(), created_at: started.toISOString(), reason: n.problems.join(","), entity_type: "intake_row",
        source_ref: sourceRef, details: "", candidate_ids: "", status: "open", correlation_id: ctx.correlationId,
      });
      result = { status: "needs_manual_review", outcome: "validation_failed", conflicts: [], message: `Needs review: ${n.problems.join(", ")}` };
    } else {
      const c = await resolveCompany(deps, envelope, n);
      if (!c.company) {
        await deps.store.append("review_queue", {
          review_id: randomUUID(), created_at: started.toISOString(), reason: "duplicate_company_candidates", entity_type: "company",
          source_ref: sourceRef, details: `domain=${n.domain}`, candidate_ids: c.candidates.map((x) => x.id).join(","), status: "open", correlation_id: ctx.correlationId,
        });
        result = { status: "needs_manual_review", outcome: "duplicate_candidates", conflicts: [], message: `${c.candidates.length} companies in Twenty share ${n.domain}` };
      } else {
        const conflicts: Array<Conflict & { entity: "company" | "person"; recordId: string }> = [];
        if (!c.created) {
          const m = mergeFields({ name: c.company.name }, { name: n.companyName }, COMPANY_POLICY, "google_sheets");
          conflicts.push(...m.conflicts.map((x) => ({ ...x, entity: "company" as const, recordId: c.company!.id })));
          if (m.patch.name) await deps.twenty.updateCompany(c.company.id, { name: m.patch.name });
        }
        const nowIso = clock().toISOString();
        await upsertIdentity(deps, envelope.source.record_id, "company", c.company.id, c.matchRule, nowIso);

        let personId: string | undefined;
        let personNote = "";
        const p = await resolvePerson(deps, n, c.company.id);
        if (p.person) {
          conflicts.push(...p.conflicts.map((x) => ({ ...x, entity: "person" as const, recordId: p.person!.id })));
          personId = p.person.id;
          await upsertIdentity(deps, envelope.source.record_id, "person", p.person.id, p.created ? "created" : "email", nowIso);
          personNote = p.created ? " Contact created." : " Contact matched by email.";
        } else if (p.candidates.length) {
          await deps.store.append("review_queue", {
            review_id: randomUUID(), created_at: nowIso, reason: "duplicate_person_candidates", entity_type: "person",
            source_ref: sourceRef, details: `email=${n.email}`, candidate_ids: p.candidates.map((x) => x.id).join(","), status: "open", correlation_id: ctx.correlationId,
          });
          personNote = " Several contacts share that email: sent to review.";
        }

        for (const cf of conflicts) {
          await deps.store.append("conflicts", {
            conflict_id: randomUUID(), created_at: nowIso, entity_type: cf.entity,
            canonical_record_id: cf.recordId, field: cf.field, current_value: cf.current, proposed_value: cf.proposed,
            proposed_source: cf.source, status: "open", correlation_id: ctx.correlationId,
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
    run_id: randomUUID(), workflow_key: WORKFLOW_KEY, workflow_version: WORKFLOW_VERSION,
    trigger_source: envelope.event_type, entity_ref: sourceRef, status: result.status,
    started_at: started.toISOString(), finished_at: finished.toISOString(), duration_ms: finished.getTime() - started.getTime(),
    correlation_id: ctx.correlationId, n8n_execution_id: ctx.executionId ?? "", error_summary: result.status === "failed" ? result.message : "",
  });
  await deps.store.append("audit_log", {
    ts: finished.toISOString(), actor: deps.actor ?? envelope.actor?.email ?? "gsheets_intake", action: "intake.process",
    entity_type: "company", entity_ref: result.companyId ?? sourceRef, outcome: result.outcome, correlation_id: ctx.correlationId,
    details: result.personId ? `person=${result.personId}` : "",
  });

  if (deps.intakeSheets) {
    await writeBackToIntake(deps.intakeSheets, envelope, result, finished).catch(() => {
      // The State sheet already holds the outcome; a failed write-back is repaired by reconciliation.
    });
  }
  return result;
}

const SYNC_STATUS: Record<IntakeOutcome["status"], string> = {
  succeeded: "synced",
  needs_manual_review: "needs_review",
  failed: "failed",
};

export async function writeBackToIntake(sheets: SheetsClient, envelope: EnvelopeV1, result: IntakeOutcome, at: Date): Promise<void> {
  const rows = await sheets.readRows(envelope.source.spreadsheet_id, envelope.source.sheet_name);
  const row = rows.find((r) => r.prodtus_record_id === envelope.source.record_id);
  if (!row) return;
  // Only record a success against the content that was actually synced.
  const currentHash = contentHash(row);
  const stale = currentHash !== envelope.content_hash;
  await sheets.updateRow(envelope.source.spreadsheet_id, envelope.source.sheet_name, Number(row._row), {
    sync_status: stale ? "changed_since_sync" : SYNC_STATUS[result.status],
    sync_message: result.message,
    twenty_company_id: result.companyId ?? row.twenty_company_id ?? "",
    twenty_company_url: result.companyUrl ?? row.twenty_company_url ?? "",
    last_event_id: envelope.event_id,
    synced_hash: result.status === "succeeded" ? envelope.content_hash : row.synced_hash ?? "",
    synced_at: at.toISOString(),
  });
}
