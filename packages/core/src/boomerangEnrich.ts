import { randomUUID } from "node:crypto";
import { HttpError, fetchHttp, parseJson, withRetry, type Http, type HttpResponse } from "./http";
import { normaliseDomain } from "./identity";
import type { ProcessDeps } from "./intake";
import type { Row } from "./sheets";
import type { StateStore } from "./state";
import { cellText, OpenGtmClient, type OpenGtmConfig, type OpenGtmRow } from "./opengtm";
import type { TwentyCompany } from "./twenty";
import { webEnrichCompany, type Fetcher } from "./webEnrich";

/**
 * boomerang_enrichment_v1 (ADR 0014): X3 companies in the current target market go into one Boomerang
 * workbook, Boomerang enriches them from free public sources, and trusted values fill empty X3 fields.
 *
 * One run is one small step (add rows, start a Boomerang run, write back a few companies), so it can be
 * scheduled every few minutes and simply continues where the last one stopped. State lives in the
 * workbook (row present, cells settled) and in X3 (`prodtusLastEnrichedAt`), nowhere else.
 */
export const BOOMERANG_ENRICH_WORKFLOW_KEY = "boomerang_enrichment_v1";
export const ENRICH_WORKBOOK_NAME = "X3 enrichment (free sources)";

const waterfall = (id: string, name: string, target: string, chain: string[], width = 200) => ({
  id, name, type: "waterfall", target_field: target, waterfall: chain, width,
});

/**
 * Only providers that need no key. Headcount is left out on purpose: the free scraper guesses it from
 * words such as "200+" on the page. Founding year uses structured data only (the scraper reads the
 * copyright year).
 */
export const ENRICH_COLUMNS = [
  { id: "company", name: "Company", type: "lead_field", lead_field: "company", width: 200 },
  { id: "website", name: "Website", type: "lead_field", lead_field: "website", width: 200 },
  waterfall("about", "What they do", "description", ["deep_scraper", "jsonld_firmographics", "website_scraper"], 300),
  waterfall("company_linkedin", "Company LinkedIn", "linkedin_url", ["jsonld_firmographics", "deep_scraper", "website_scraper", "social_finder"], 220),
  waterfall("tech", "Tools on their site", "technologies", ["tech_stack"], 220),
  waterfall("city", "City", "city", ["jsonld_firmographics"], 140),
  waterfall("founded", "Founded", "founding_year", ["jsonld_firmographics"], 110),
  waterfall("company_email", "Company email", "email", ["deep_scraper", "jsonld_firmographics", "website_scraper"], 200),
  waterfall("company_phone", "Company phone", "phone", ["deep_scraper", "jsonld_firmographics", "website_scraper"], 160),
  // The job board is guessed from the company name, so it can belong to a namesake. Never written to X3.
  waterfall("open_roles", "Possible open roles (check)", "hiring_signals", ["ats_hiring"], 240),
];
const ENRICH_IDS = ENRICH_COLUMNS.filter((c) => c.type === "waterfall").map((c) => c.id);

/** Providers that read the company's own website. social_finder is a web search and may hit a namesake. */
const OWN_SITE = new Set(["deep_scraper", "website_scraper", "jsonld_firmographics"]);

const s = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const link = (v: unknown) => s((v as { primaryLinkUrl?: string } | null | undefined)?.primaryLinkUrl);

type Cell = { value: string; provider: string; status: string };
export function readCell(row: OpenGtmRow, id: string): Cell | undefined {
  const c = row.enrichments?.[id];
  if (!c || typeof c !== "object") return undefined;
  const o = c as Record<string, unknown>;
  return { value: cellText(o.value), provider: s(o.provider), status: s(o.status) };
}

/** Every enrichment column has a final cell. A row that was never run has none. */
export function isSettled(row: OpenGtmRow): boolean {
  return ENRICH_IDS.every((id) => {
    const st = readCell(row, id)?.status;
    return !!st && !["pending", "queued", "running"].includes(st);
  });
}

const JUNK_ABOUT = /default (web )?page|coming soon|under construction|domain (is )?for sale|just a moment|access denied|404|not found|lorem ipsum/i;

/** Values good enough for X3. Anything doubtful stays in Boomerang for a person to look at. */
export function trustedPatch(row: OpenGtmRow, current: TwentyCompany): Record<string, unknown> {
  const own = (id: string) => {
    const c = readCell(row, id);
    return c && c.value && OWN_SITE.has(c.provider) ? c.value : "";
  };
  const patch: Record<string, unknown> = {};
  const li = own("company_linkedin").match(/^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/company\/([^/?#\s]+)/i);
  if (li && !link(current.linkedinLink)) patch.linkedinLink = { primaryLinkUrl: `https://www.linkedin.com/company/${li[1]}`, primaryLinkLabel: "" };
  const about = own("about");
  if (about.length >= 40 && !JUNK_ABOUT.test(about.slice(0, 200)) && !s(current.prodtusDescription)) patch.prodtusDescription = about.slice(0, 2000);
  const address = (current.address ?? {}) as Record<string, unknown>;
  const city = own("city");
  if (city && city.length <= 60 && !s(address.addressCity)) patch.address = { ...address, addressCity: city };
  const year = Number(own("founded"));
  if (Number.isInteger(year) && year >= 1950 && year <= new Date().getUTCFullYear() && "prodtusFoundedYear" in current && !current.prodtusFoundedYear) patch.prodtusFoundedYear = year;
  return patch;
}

const TARGET_COUNTRY = /^(india|united arab emirates|uae)$/i;

/** prodtusMarket decides; records without one count only when their country is India or the UAE. */
export function inMarket(c: TwentyCompany, markets: string[]): boolean {
  if (s(c.prodtusProspectStage) === "NOT_A_FIT") return false;
  const m = s(c.prodtusMarket);
  if (m && m !== "UNKNOWN") return markets.includes(m);
  return markets.includes("CURRENT_TARGET") && TARGET_COUNTRY.test(s(c.prodtusHqCountry));
}

/** OpenGTM calls the sync client does not have: create a workbook, add rows, start a run. */
export class BoomerangWorkbooks {
  private readonly http: Http;
  constructor(private readonly cfg: OpenGtmConfig, private readonly client: OpenGtmClient) {
    this.http = cfg.http ?? fetchHttp;
  }
  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${await this.client["login"]()}`, "content-type": "application/json" };
    if (this.cfg.workspaceId) headers["x-workspace-id"] = this.cfg.workspaceId;
    const req = { method, url: `${this.cfg.baseUrl.replace(/\/$/, "")}${path}`, headers, body: body === undefined ? undefined : JSON.stringify(body) };
    const res: HttpResponse = method === "GET" ? await withRetry("opengtm", this.http, req) : await this.http(req);
    if (res.status < 200 || res.status >= 300) throw new HttpError("opengtm", res.status, `Boomerang ${method} ${path.split("?")[0]} failed with ${res.status}: ${res.text.slice(0, 200)}`, res.status >= 500);
    return parseJson<T>("opengtm", res);
  }
  async ensure(): Promise<{ id: string; status: string }> {
    type Wb = { id: string; name: string; status: string };
    const j = await this.call<Wb[] | { workbooks?: Wb[]; items?: Wb[] }>("GET", "/api/workbooks/");
    const found = (Array.isArray(j) ? j : j.workbooks ?? j.items ?? []).find((w) => w.name === ENRICH_WORKBOOK_NAME);
    if (found) return { id: found.id, status: found.status };
    const made = await this.call<Partial<Wb> & { workbook?: Wb }>("POST", "/api/workbooks/", {
      name: ENRICH_WORKBOOK_NAME, source: "empty", columns_config: ENRICH_COLUMNS,
      description: "Hive fills this with UAE and India companies from X3, enriches them from free public sources and writes empty fields back to X3. Keep the name: Hive finds the workbook by it.",
    });
    const id = made.id ?? made.workbook?.id;
    if (!id) throw new HttpError("opengtm", 0, "Boomerang did not return the new workbook's id", false);
    return { id, status: "draft" };
  }
  addRows(id: string, rows: Array<Record<string, unknown>>) {
    return this.call<{ added: number; row_ids: number[] }>("POST", `/api/v2/workbooks/${encodeURIComponent(id)}/rows/ingest`, { rows });
  }
  run(id: string, rowIds: number[]) {
    return this.call<{ status: string }>("POST", `/api/workbooks/${encodeURIComponent(id)}/run`, { row_ids: rowIds, expected_rows: rowIds.length });
  }
}

/** Location header against the current address. n8n's Code sandbox has no global URL. */
export function resolveUrl(loc: string, base: string): string {
  if (/^https?:\/\//i.test(loc)) return loc;
  const [, scheme = "https:", host = "", path = "/"] = base.match(/^(https?:)\/\/([^/?#]+)([^?#]*)/i) ?? [];
  if (loc.startsWith("//")) return scheme + loc;
  if (loc.startsWith("/")) return `${scheme}//${host}${loc}`;
  return `${scheme}//${host}${path.slice(0, path.lastIndexOf("/") + 1) || "/"}${loc}`;
}

/** node:http fetcher with redirects; global fetch breaks inside n8n's sandbox (see http.ts). */
export const redirectFetcher = (http: Http = fetchHttp): Fetcher => async (url) => {
  let at = url;
  for (let hop = 0; hop < 6; hop++) {
    const r = await http({
      method: "GET", url: at, timeoutMs: 12_000,
      headers: { "user-agent": "Mozilla/5.0 (compatible; ProdtusResearch/1.0)", accept: "text/html,application/xhtml+xml,application/rss+xml;q=0.9,*/*;q=0.8" },
    });
    const loc = r.headers.location;
    if (r.status < 300 || r.status >= 400 || !loc) return { status: r.status, text: r.text.slice(0, 2_000_000) };
    at = resolveUrl(loc, at);
  }
  return { status: 310, text: "" };
};

/**
 * News is matched on the company name, so a namesake's round can get in. The returned store files new
 * signals as `possible_duplicate`: Prodtus One > Signals offers Keep / Dismiss, and scoring ignores them
 * until kept. A headline somebody already dismissed is not filed again at the next refresh.
 */
export function holdSignals(store: StateStore, existing: Row[]): StateStore {
  const dismissed = new Set(existing.filter((r) => r.status === "dismissed").map((r) => r.dedupe_key));
  const held = Object.create(store) as StateStore;
  held.append = (async (tab: any, row: any) => {
    if (tab !== "signals") return store.append(tab, row);
    if (dismissed.has(row.dedupe_key)) return 0;
    return store.append(tab, { ...row, status: "possible_duplicate" });
  }) as StateStore["append"];
  return held;
}

export type BoomerangEnrichOptions = {
  /** File new funding news for review instead of counting it at once. Default true. */
  holdFundingNews?: boolean;
  markets?: string[]; addPerRun?: number; runPerRun?: number; writePerRun?: number; refreshDays?: number; budgetMs?: number; now?: () => Date; fetcher?: Fetcher; companyIds?: string[]; executionId?: string;
};

export async function runBoomerangEnrichment(deps: ProcessDeps, boomerang: OpenGtmConfig, opts: BoomerangEnrichOptions = {}) {
  const now = opts.now ?? (() => new Date());
  const t0 = Date.now();
  const correlationId = randomUUID();
  const client = new OpenGtmClient(boomerang);
  const books = new BoomerangWorkbooks(boomerang, client);
  const wb = await books.ensure();
  const [{ rows }, all] = await Promise.all([client.listWorkbookRows(wb.id), deps.twenty.listAllCompanies(100)]);
  const targets = all.filter((c) => inMarket(c, opts.markets ?? ["CURRENT_TARGET"]) && (!opts.companyIds || opts.companyIds.includes(c.id)));
  const rowOf = new Map<string, OpenGtmRow>();
  for (const r of rows) {
    const d = normaliseDomain(cellText(r.data.website));
    if (d) rowOf.set(d, r);
  }
  const domainOf = (c: TwentyCompany) => normaliseDomain(c.domainName?.primaryLinkUrl);

  // 1. Companies that are new in X3 (or newly in the market) get a row.
  const missing = [...new Map(targets.filter((c) => domainOf(c) && !rowOf.has(domainOf(c)!)).map((c) => [domainOf(c)!, c])).entries()].slice(0, opts.addPerRun ?? 100);
  let added = 0;
  const pending: number[] = [];
  if (missing.length) {
    const r = await books.addRows(wb.id, missing.map(([website, c]) => ({ company: s(c.name) || website, website, Country: s(c.prodtusHqCountry) })));
    added = r.added;
    pending.push(...(r.row_ids ?? []));
  }

  // 2. Rows Boomerang has not finished are run, one batch at a time.
  const targetRows = targets.map((c) => rowOf.get(domainOf(c) ?? "")).filter((r): r is OpenGtmRow => !!r);
  pending.push(...targetRows.filter((r) => !isSettled(r)).map((r) => r.row_id));
  const batch = [...new Set(pending)].slice(0, opts.runPerRun ?? 60);
  let started = 0;
  if (batch.length && !["running", "queued"].includes(wb.status)) {
    await books.run(wb.id, batch);
    started = batch.length;
  }

  // 3. Finished rows fill empty X3 fields; the homepage and news check runs with them.
  const due = (c: TwentyCompany) => {
    const t = Date.parse(s(c.prodtusLastEnrichedAt));
    return !Number.isFinite(t) || now().getTime() - t > (opts.refreshDays ?? 7) * 86_400_000;
  };
  const ready = targets.filter((c) => due(c) && rowOf.has(domainOf(c) ?? "") && isSettled(rowOf.get(domainOf(c)!)!));
  const fetcher = opts.fetcher ?? redirectFetcher(boomerang.http);
  const signalRows = ready.length ? await deps.store.all("signals") : [];
  const webDeps = opts.holdFundingNews === false ? deps : { ...deps, store: holdSignals(deps.store, signalRows) };
  const filled: Record<string, number> = {};
  const failures: Array<{ company: string; error: string }> = [];
  let written = 0, funding = 0;
  for (const c of ready.slice(0, opts.writePerRun ?? 12)) {
    if (Date.now() - t0 > (opts.budgetMs ?? 170_000)) break;
    try {
      const web = await webEnrichCompany(webDeps, fetcher, c, { signalRows, now: now(), correlationId });
      if (web.action === "failed") throw new Error(web.error ?? "website check failed");
      if (web.funding) funding++;
      if (web.technologies && !s(c.prodtusTechnologies)) filled.prodtusTechnologies = (filled.prodtusTechnologies ?? 0) + 1;
      // Read again: a person or the research run may have filled a field in the meantime.
      const fresh = await deps.twenty.getCompany(c.id);
      if (!fresh) continue;
      const patch = trustedPatch(rowOf.get(domainOf(c)!)!, fresh);
      const at = now().toISOString();
      await deps.twenty.updateCompany(c.id, { ...patch, prodtusLastEnrichedAt: at });
      const after = await deps.twenty.getCompany(c.id);
      if (Date.parse(s(after?.prodtusLastEnrichedAt)) !== Date.parse(at)) throw new Error("X3 did not keep the update");
      for (const field of Object.keys(patch)) {
        filled[field] = (filled[field] ?? 0) + 1;
        await deps.store.append("field_provenance", {
          entity_type: "company", canonical_record_id: c.id, field, source_system: "boomerang",
          source_ref: `https://${domainOf(c)}/`, observed_at: at, written_at: at, correlation_id: correlationId,
        });
      }
      written++;
    } catch (e) {
      failures.push({ company: s(c.name), error: (e as Error).message.slice(0, 160) });
    }
  }
  // Quiet runs leave no trace; every run that changed or failed something is in the Workflow Centre.
  if (added || started || written || failures.length) {
    const finished = now();
    await deps.store.append("workflow_runs", {
      run_id: randomUUID(), workflow_key: BOOMERANG_ENRICH_WORKFLOW_KEY, workflow_version: "1.0.0", trigger_source: "schedule", entity_ref: wb.id,
      status: failures.length ? "failed" : "succeeded", started_at: new Date(finished.getTime() - (Date.now() - t0)).toISOString(), finished_at: finished.toISOString(),
      duration_ms: Date.now() - t0, correlation_id: correlationId, n8n_execution_id: opts.executionId ?? "", error_summary: failures.map((f) => `${f.company}: ${f.error}`).join("; ").slice(0, 300),
    });
  }
  return {
    workbook: wb.id, in_market: targets.length, in_workbook: targetRows.length + added, rows_added: added, rows_started: started,
    waiting_for_boomerang: [...new Set(pending)].length, written, still_due: Math.max(ready.length - written, 0), fields_filled: filled, funding_news_found: funding, failed: failures.length, failures,
  };
}
