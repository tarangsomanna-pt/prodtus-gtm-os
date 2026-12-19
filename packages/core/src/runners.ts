import { randomUUID } from "node:crypto";
import { OPENGTM_WORKFLOW_KEY, syncOpenGtm } from "./opengtm";
import { RECONCILE_WORKFLOW_KEY, reconcileIntakeSheet } from "./reconcile";
import { ICP_WORKFLOW_KEY, scoreCompanies } from "./icpScoring";
import { WEB_ENRICH_WORKFLOW_KEY, httpFetcher, webEnrichCompanies, type Fetcher } from "./webEnrich";
import { icpRulesFrom } from "./icp";
import { timingSafeEqual } from "node:crypto";
import { ingestProviderEvents } from "./outbound";
import { depsFrom, providerFrom, lowerHeaders, intakeSheetsFrom, openGtmFrom, type RuntimeEnv } from "./runtime";

/**
 * Whole-workflow runs shared by the scheduled n8n workflows and the workbench's "Run now".
 * Each records one workflow_runs row and returns a summary safe to show to operators.
 */

type RunCtx = { executionId?: string; trigger?: string; correlationId?: string; maxRows?: number };

async function recordRun(env: RuntimeEnv, key: string, started: Date, failed: number, ctx: RunCtx, entityRef = "", error = "") {
  const finished = new Date();
  await depsFrom(env).store.append("workflow_runs", {
    run_id: randomUUID(), workflow_key: key, workflow_version: "1.0.0", trigger_source: ctx.trigger ?? "schedule",
    entity_ref: entityRef, status: failed || error ? "failed" : "succeeded", started_at: started.toISOString(), finished_at: finished.toISOString(),
    duration_ms: finished.getTime() - started.getTime(), correlation_id: ctx.correlationId ?? "", n8n_execution_id: ctx.executionId ?? "",
    error_summary: error || (failed ? `${failed} record(s) failed; see event_receipts` : ""),
  });
}

export async function runReconcile(env: RuntimeEnv, ctx: RunCtx = {}): Promise<Record<string, unknown>> {
  const deps = depsFrom(env);
  const sheets = intakeSheetsFrom(env);
  if (!sheets.length) return { note: "No intake sheets configured in PRODTUS_INTAKE_SHEETS", processed: 0, failed: 0 };
  const started = new Date();
  const out: Array<Record<string, unknown>> = [];
  let failed = 0;
  let processed = 0;
  for (const ref of sheets) {
    const results = await reconcileIntakeSheet(deps, ref, { executionId: ctx.executionId, maxRows: ctx.maxRows ?? 40 });
    const count = (action: string) => results.filter((r) => r.action === action).length;
    failed += results.filter((r) => r.status === "failed").length;
    processed += count("processed");
    out.push({
      sheet: ref.sheetName, processed: count("processed"), skipped_synced: count("skipped_synced"), repaired_or_duplicate: count("duplicate"),
      dead_letter: count("dead_letter"), invalid: count("invalid"),
      results: results.map((r) => ({ row: r.row, action: r.action, status: r.status || null })),
    });
  }
  await recordRun(env, RECONCILE_WORKFLOW_KEY, started, failed, ctx);
  return { processed, failed, sheets: out };
}

export async function runOpenGtmSync(env: RuntimeEnv, ctx: RunCtx = {}): Promise<Record<string, unknown>> {
  const { client, workbooks } = openGtmFrom(env);
  if (!workbooks.length) return { note: "No workbooks configured in OPENGTM_SYNC_WORKBOOKS", processed: 0, failed: 0 };
  const deps = depsFrom(env);
  const started = new Date();
  const entity = workbooks.map((w) => w.workbookId).join(",");
  let results;
  try {
    // Each record costs several State-sheet writes and Sheets allows about 60 a minute, so runs stay small.
    const batch = Number(env.OPENGTM_SYNC_MAX_ROWS) > 0 ? Number(env.OPENGTM_SYNC_MAX_ROWS) : 15;
    results = await syncOpenGtm(deps, client, workbooks, { executionId: ctx.executionId, maxRows: ctx.maxRows ?? batch });
  } catch (e) {
    // OpenGTM unreachable or login refused: the run is visible as failed, then rethrown for n8n.
    await recordRun(env, OPENGTM_WORKFLOW_KEY, started, 0, ctx, entity, (e as Error).message.slice(0, 300));
    throw e;
  }
  const failed = results.filter((r) => r.status === "failed").length;
  await recordRun(env, OPENGTM_WORKFLOW_KEY, started, failed, ctx, entity);
  const count = (action: string) => results.filter((r) => r.action === action).length;
  return {
    processed: count("processed"), already_synced: count("already_synced"), not_approved: count("skipped_not_approved"),
    duplicate: count("duplicate"), dead_letter: count("dead_letter"), failed,
    signals_added: results.reduce((a, r) => a + (r.signalsAdded ?? 0), 0),
    signals_possible_duplicates: results.reduce((a, r) => a + (r.signalsPossibleDuplicates ?? 0), 0),
    results: results.map((r) => ({ workbook: r.workbookId, row: r.rowId, action: r.action, status: r.status || null })),
  };
}

export function openGtmConfigured(env: RuntimeEnv): boolean {
  return Boolean(env.OPENGTM_URL && env.OPENGTM_USERNAME && env.OPENGTM_PASSWORD && env.OPENGTM_SYNC_WORKBOOKS);
}

/** Scores every account (or the given ones) with the configured rules. */
export async function runIcpScoring(env: RuntimeEnv, ctx: RunCtx & { companyIds?: string[] } = {}): Promise<Record<string, unknown>> {
  const deps = depsFrom(env);
  const rules = icpRulesFrom(env.ICP_RULES_JSON);
  const started = new Date();
  let results;
  try {
    results = await scoreCompanies(deps, rules, { companyIds: ctx.companyIds, correlationId: ctx.correlationId, maxCompanies: ctx.maxRows ?? 500 });
  } catch (e) {
    await recordRun(env, ICP_WORKFLOW_KEY, started, 0, ctx, rules.version, (e as Error).message.slice(0, 300));
    throw e;
  }
  const failed = results.filter((r) => r.action === "failed").length;
  await recordRun(env, ICP_WORKFLOW_KEY, started, failed, ctx, rules.version);
  const count = (a: string) => results.filter((r) => r.action === a).length;
  const bands: Record<string, number> = {};
  for (const r of results) if (r.band) bands[r.band] = (bands[r.band] ?? 0) + 1;
  return {
    rule_version: rules.version, scored: count("scored"), unchanged: count("unchanged"), crm_repaired: count("crm_repaired"),
    skipped_no_domain: count("skipped_no_domain"), failed, bands,
    results: results.filter((r) => r.action !== "unchanged").slice(0, 50).map((r) => ({ company: r.companyId, domain: r.domain, action: r.action, score: r.score ?? null, band: r.band ?? null, error: r.error ?? null })),
  };
}

/** web_enrichment_v1: free homepage + news pass (ADR 0011). Slow on purpose: about one request a second. */
export async function runWebEnrichment(
  env: RuntimeEnv,
  ctx: RunCtx & { ranges?: Record<string, string>; companyIds?: string[]; skipNews?: boolean; delayMs?: number; fetcher?: Fetcher } = {},
): Promise<Record<string, unknown>> {
  const deps = depsFrom(env);
  const started = new Date();
  let results;
  try {
    results = await webEnrichCompanies(deps, ctx.fetcher ?? httpFetcher, {
      ranges: ctx.ranges, companyIds: ctx.companyIds, correlationId: ctx.correlationId, skipNews: ctx.skipNews,
      delayMs: ctx.delayMs ?? 1000, maxCompanies: ctx.maxRows ?? 500,
    });
  } catch (e) {
    await recordRun(env, WEB_ENRICH_WORKFLOW_KEY, started, 0, ctx, "", (e as Error).message.slice(0, 300));
    throw e;
  }
  const failed = results.filter((r) => r.action === "failed").length;
  await recordRun(env, WEB_ENRICH_WORKFLOW_KEY, started, failed, ctx);
  const count = (a: string) => results.filter((r) => r.action === a).length;
  const withTech = results.filter((r) => r.technologies?.length).length;
  const noTool = results.filter((r) => r.technologies && !r.technologies.length).length;
  return {
    companies: results.length, updated: count("updated"), unchanged: count("unchanged"), conflicts: count("conflict"), failed,
    skipped_no_domain: count("skipped_no_domain"), sites_with_tools: withTech, sites_without_tools: noTool,
    sites_unreachable: results.filter((r) => r.action !== "skipped_no_domain" && r.technologies === undefined).length,
    funding_found: results.filter((r) => r.funding).length,
    funding: results.filter((r) => r.funding).map((r) => ({ domain: r.domain, title: r.funding })),
    errors: results.filter((r) => r.error).slice(0, 10).map((r) => ({ domain: r.domain, error: r.error })),
  };
}

/**
 * provider_event_ingestion_v1: a provider webhook. The shared secret travels in the
 * x-prodtus-webhook-token header (Brevo: "headers" on the webhook). Returns an HTTP status and body.
 */
export async function runProviderEvents(env: RuntimeEnv, item: { headers?: Record<string, unknown>; body?: unknown }): Promise<{ status: number; body: Record<string, unknown> }> {
  const expected = env.PROVIDER_WEBHOOK_TOKEN ?? "";
  const got = lowerHeaders(item.headers)["x-prodtus-webhook-token"] ?? "";
  if (expected.length < 24) return { status: 503, body: { status: "rejected", reason: "webhook_not_configured" } };
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { status: 401, body: { status: "rejected", reason: "bad_token" } };
  const provider = providerFrom(env);
  if (!provider) return { status: 503, body: { status: "rejected", reason: "no_provider" } };
  const events = provider.parseEvents(item.body);
  const res = await ingestProviderEvents(depsFrom(env), events);
  // Only after the events are stored does the provider get a 200; on error n8n answers 500 and the provider retries.
  return { status: 200, body: { status: "stored", ...res } };
}
