import { randomUUID } from "node:crypto";
import { type Http, HttpError, fetchHttp, parseJson, withRetry } from "./http";
import { contentHash, INTAKE_FIELDS } from "./identity";
import { claimRecord, processRecord, type Enrichment, type ProcessDeps, type SyncRecord } from "./intake";
import { IntakeRowData } from "./envelope";

/**
 * OpenGTM (v4.1.0) client and the OpenGTM → Twenty sync.
 *
 * OpenGTM has no "approved for CRM" flag on workbook rows, so approval is explicit configuration:
 * a workbook is listed in OPENGTM_SYNC_WORKBOOKS, optionally with an approval column whose value
 * must be truthy (e.g. "yes", "true", "1", "approved"). Only those rows are synced.
 */

export const OPENGTM_WORKFLOW_KEY = "opengtm_prospect_sync_v1";

export type OpenGtmConfig = { baseUrl: string; username: string; password: string; workspaceId?: string; http?: Http };

export type OpenGtmRow = {
  row_id: number;
  lead_id?: number | null;
  data: Record<string, unknown>;
  enrichments?: Record<string, unknown>;
};

export class OpenGtmClient {
  private readonly http: Http;
  private readonly base: string;
  private token?: string;

  constructor(private readonly cfg: OpenGtmConfig) {
    if (!cfg.baseUrl || !cfg.username || !cfg.password) throw new Error("OpenGTM: baseUrl, username and password are required");
    this.http = cfg.http ?? fetchHttp;
    this.base = cfg.baseUrl.replace(/\/$/, "");
  }

  /** Logs in once per client. OpenGTM rate-limits logins to 5 per minute, so callers reuse the client. */
  private async login(): Promise<string> {
    if (this.token) return this.token;
    const res = await this.http({
      method: "POST",
      url: `${this.base}/auth/token`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: this.cfg.username, password: this.cfg.password }).toString(),
    });
    if (res.status !== 200) throw new HttpError("opengtm", res.status, `OpenGTM login failed with ${res.status}`, res.status === 429 || res.status >= 500);
    this.token = parseJson<{ access_token: string }>("opengtm", res).access_token;
    return this.token;
  }

  private async get<T>(path: string): Promise<T> {
    const token = await this.login();
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (this.cfg.workspaceId) headers["x-workspace-id"] = this.cfg.workspaceId;
    const res = await withRetry("opengtm", this.http, { method: "GET", url: `${this.base}${path}`, headers });
    if (res.status !== 200) throw new HttpError("opengtm", res.status, `OpenGTM GET ${path.split("?")[0]} failed with ${res.status}`, res.status === 429 || res.status >= 500);
    return parseJson<T>("opengtm", res);
  }

  async listWorkbookRows(workbookId: string, pageSize = 200, maxPages = 50): Promise<{ name: string; rows: OpenGtmRow[] }> {
    const rows: OpenGtmRow[] = [];
    let name = "";
    for (let page = 1; page <= maxPages; page++) {
      const j = await this.get<{ workbook: { name: string }; rows: OpenGtmRow[]; has_more: boolean }>(
        `/api/workbooks/${encodeURIComponent(workbookId)}?page=${page}&page_size=${pageSize}`,
      );
      name = j.workbook?.name ?? name;
      rows.push(...(j.rows ?? []));
      if (!j.has_more) break;
    }
    return { name, rows };
  }
}

/** Lowercase, non-alphanumerics to "_": "Work Email" → "work_email". */
const normKey = (k: string) => k.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Accepted column names (normalised) for each target field, first match wins. */
export const DEFAULT_OPENGTM_FIELD_MAP: Record<string, string[]> = {
  company_name: ["company", "company_name", "organization", "account_name"],
  website: ["website", "domain", "company_domain", "company_website", "url"],
  contact_name: ["full_name", "name", "contact_name", "person_name"],
  first_name: ["first_name", "firstname"],
  last_name: ["last_name", "lastname"],
  contact_email: ["work_email", "email", "contact_email", "verified_email"],
  contact_title: ["title", "job_title", "role", "position"],
  industry: ["industry", "sector"],
  employees: ["employees", "employee_count", "headcount", "company_size"],
  linkedin_url: ["company_linkedin", "company_linkedin_url", "linkedin_company"],
  description: ["description", "company_description", "summary"],
  email_status: ["email_status", "email_verification", "email_verified"],
};

const TRUTHY = new Set(["true", "yes", "y", "1", "approved", "approve", "✓", "x", "ok", "go"]);

function cellText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    // Enrichment cells may be objects such as {value, confidence, source}.
    if ("value" in o) return cellText(o.value);
    return "";
  }
  return String(v).trim();
}

export type MappedRow = { data: IntakeRowData; enrichment: Enrichment; approved: boolean };

export function mapOpenGtmRow(row: OpenGtmRow, approvalColumn?: string, fieldMap = DEFAULT_OPENGTM_FIELD_MAP): MappedRow {
  const flat = new Map<string, string>();
  for (const src of [row.data ?? {}, row.enrichments ?? {}]) {
    for (const [k, v] of Object.entries(src)) {
      const t = cellText(v);
      if (t && !flat.has(normKey(k))) flat.set(normKey(k), t);
    }
  }
  const pick = (field: string) => {
    for (const alias of fieldMap[field] ?? []) {
      const v = flat.get(alias);
      if (v) return v;
    }
    return undefined;
  };
  const name = pick("contact_name") ?? ([pick("first_name"), pick("last_name")].filter(Boolean).join(" ") || undefined);
  const employeesRaw = pick("employees");
  const employees = employeesRaw && /^\d[\d,]*$/.test(employeesRaw) ? Number(employeesRaw.replace(/,/g, "")) : undefined;

  const data = IntakeRowData.parse({
    company_name: pick("company_name")?.slice(0, 200),
    website: pick("website")?.slice(0, 500),
    contact_name: name?.slice(0, 200),
    contact_email: pick("contact_email")?.slice(0, 320),
    contact_title: pick("contact_title")?.slice(0, 200),
  });
  const enrichment: Enrichment = {
    industry: pick("industry")?.slice(0, 200),
    employees,
    linkedinUrl: pick("linkedin_url")?.slice(0, 500),
    description: pick("description")?.slice(0, 2000),
    emailStatus: pick("email_status")?.slice(0, 50),
  };
  const approved = approvalColumn ? TRUTHY.has((flat.get(normKey(approvalColumn)) ?? "").toLowerCase()) : true;
  return { data, enrichment, approved };
}

/** Hash over everything that would be written, so changed enrichment re-syncs and unchanged rows do not. */
export function openGtmContentHash(m: MappedRow): string {
  const e = m.enrichment;
  return contentHash({
    ...Object.fromEntries(INTAKE_FIELDS.map((f) => [f, m.data[f]])),
    source_note: [e.industry, e.employees, e.linkedinUrl, e.description, e.emailStatus].map((x) => x ?? "").join("|"),
  });
}

export type SyncWorkbook = { workbookId: string; approvalColumn?: string };

/** OPENGTM_SYNC_WORKBOOKS = comma-separated "workbookId" or "workbookId:approvalColumn". */
export function parseSyncWorkbooks(raw: string | undefined): SyncWorkbook[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.indexOf(":");
      return i < 0 ? { workbookId: s } : { workbookId: s.slice(0, i), approvalColumn: s.slice(i + 1) || undefined };
    });
}

export type OpenGtmSyncResult = {
  workbookId: string;
  rowId: number;
  action: "processed" | "skipped_not_approved" | "already_synced" | "dead_letter" | "duplicate";
  status?: string;
  companyId?: string;
};

const MAX_ATTEMPTS = 5;

/**
 * Pull-based sync: for each configured workbook, every approved row whose mapped content has no
 * finished receipt is claimed and processed through the same path as Sheets intake. Safe to run
 * repeatedly and concurrently: the idempotency key is workbook:row:content-hash.
 */
export async function syncOpenGtm(
  deps: ProcessDeps,
  client: OpenGtmClient,
  workbooks: SyncWorkbook[],
  ctx: { executionId?: string; now?: () => Date; maxRows?: number; trigger?: string },
): Promise<OpenGtmSyncResult[]> {
  const clock = ctx.now ?? (() => new Date());
  const results: OpenGtmSyncResult[] = [];
  let processed = 0;
  const receipts = await deps.store.all("event_receipts");
  const byKey = new Map<string, typeof receipts>();
  for (const r of receipts) {
    const list = byKey.get(r.idempotency_key ?? "") ?? [];
    list.push(r);
    byKey.set(r.idempotency_key ?? "", list);
  }

  for (const wb of workbooks) {
    const { name, rows } = await client.listWorkbookRows(wb.workbookId);
    for (const row of rows) {
      const mapped = mapOpenGtmRow(row, wb.approvalColumn);
      if (!mapped.approved) {
        results.push({ workbookId: wb.workbookId, rowId: row.row_id, action: "skipped_not_approved" });
        continue;
      }
      const hash = openGtmContentHash(mapped);
      const key = `opengtm:${wb.workbookId}:${row.row_id}:${hash.slice(0, 16)}`;
      const prior = byKey.get(key) ?? [];
      const done = prior.find((r) => ["succeeded", "needs_manual_review", "dead_letter"].includes(r.status ?? ""));
      if (done) {
        results.push({ workbookId: wb.workbookId, rowId: row.row_id, action: "already_synced", status: done.status, companyId: done.twenty_company_id || undefined });
        continue;
      }
      const failures = prior.filter((r) => r.status === "failed");
      if (failures.length >= MAX_ATTEMPTS) {
        await deps.store.update("event_receipts", Number(failures[failures.length - 1]!._row), { status: "dead_letter" });
        results.push({ workbookId: wb.workbookId, rowId: row.row_id, action: "dead_letter" });
        continue;
      }
      if (ctx.maxRows !== undefined && processed >= ctx.maxRows) break;

      const rec: SyncRecord = {
        sourceSystem: "opengtm",
        sourceObjectType: "workbook_row",
        sourceRecordId: `${wb.workbookId}:${row.row_id}`,
        sourceRef: `${name || "workbook"}#${row.row_id}`,
        eventId: randomUUID(),
        eventType: ctx.trigger ?? "opengtm.row_approved",
        idempotencyKey: key,
        contentHash: hash,
        data: mapped.data,
        enrichment: mapped.enrichment,
        actor: "opengtm_sync",
      };
      const correlationId = randomUUID();
      const claim = await claimRecord(deps.store, rec, { correlationId, executionId: ctx.executionId, now: clock() });
      if (claim.kind === "duplicate") {
        results.push({ workbookId: wb.workbookId, rowId: row.row_id, action: "duplicate" });
        continue;
      }
      const outcome = await processRecord(deps, rec, claim, { correlationId, executionId: ctx.executionId, now: clock, workflowKey: OPENGTM_WORKFLOW_KEY });
      processed++;
      results.push({ workbookId: wb.workbookId, rowId: row.row_id, action: "processed", status: outcome.status, companyId: outcome.companyId });
    }
  }
  return results;
}
