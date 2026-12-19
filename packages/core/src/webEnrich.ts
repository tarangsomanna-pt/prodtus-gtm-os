import { randomUUID } from "node:crypto";
import { normaliseDomain } from "./identity";
import type { ProcessDeps } from "./intake";
import { ingestSignals, type Signal } from "./signals";
import type { TwentyCompany } from "./twenty";
import type { Row } from "./sheets";

/**
 * Free web enrichment (ADR 0011): no paid data provider.
 * - Tech stack: CRM / marketing script signatures on the company's own homepage.
 * - Funding: Google News RSS headlines that name the company and a funding word.
 * - Headcount band: a range such as "10-30" from the prospect list, kept as a range (never a made-up number).
 *
 * Fill-empty only: a non-empty X3 value that differs is left alone and recorded as a conflict.
 */

export const WEB_ENRICH_WORKFLOW_KEY = "web_enrichment_v1";
import { NO_TOOL_FOUND } from "./icp";

export const TECH_SIGNATURES: Array<{ name: string; patterns: RegExp[] }> = [
  { name: "HubSpot", patterns: [/js\.hs-scripts\.com/i, /js\.hsforms\.net/i, /js\.hs-analytics\.net/i, /hubspot\.com\/__ptq/i, /hbspt\.forms/i] },
  { name: "Salesforce", patterns: [/force\.com\/servlet\/servlet\.WebToLead/i, /\.my\.salesforce\.com/i, /salesforceliveagent/i] },
  { name: "Pardot", patterns: [/pi\.pardot\.com/i, /go\.pardot\.com/i, /piAId\s*=/i] },
  { name: "Zoho CRM", patterns: [/crm\.zoho\.(com|in|eu)/i, /zcrm/i, /forms\.zohopublic/i] },
  { name: "Zoho SalesIQ", patterns: [/salesiq\.zoho/i, /\$zoho\.salesiq/i] },
  { name: "Freshsales", patterns: [/freshsales/i, /myfreshworks\.com\/crm/i] },
  { name: "Freshworks", patterns: [/freshchat/i, /freshdesk/i, /wchat\.freshchat\.com/i] },
  { name: "Pipedrive", patterns: [/leadbooster-chat\.pipedrive\.com/i, /webforms\.pipedrive\.com/i] },
  { name: "Intercom", patterns: [/widget\.intercom\.io/i, /js\.intercomcdn\.com/i] },
  { name: "Drift", patterns: [/js\.driftt\.com/i, /drift\.com\/include/i] },
  { name: "Apollo", patterns: [/assets\.apollo\.io/i, /apollo\.io\/micro\/website-tracker/i] },
  { name: "Mailchimp", patterns: [/chimpstatic\.com/i, /list-manage\.com/i] },
  { name: "Brevo", patterns: [/sibforms\.com/i, /sendinblue\.com/i, /brevo\.com\/js/i, /sibautomation\.com/i] },
  { name: "LeadSquared", patterns: [/leadsquared\.com/i, /lsqbot/i] },
  { name: "Marketo", patterns: [/munchkin\.marketo\.net/i, /mktoForms/i] },
];

export function detectTechnologies(html: string): string[] {
  return TECH_SIGNATURES.filter((t) => t.patterns.some((p) => p.test(html))).map((t) => t.name);
}

/** "10-30", "10-30 (Apollo band)", "11 to 50" → [10, 30]. */
export function parseEmployeesRange(raw: unknown): [number, number] | undefined {
  const m = String(raw ?? "").match(/(\d[\d,]*)\s*(?:-|–|to)\s*(\d[\d,]*)/i);
  if (!m) return undefined;
  const a = Number((m[1] ?? "").replace(/,/g, "")), b = Number((m[2] ?? "").replace(/,/g, ""));
  return Number.isFinite(a) && Number.isFinite(b) && a <= b ? [a, b] : undefined;
}

export type NewsItem = { title: string; link: string; pubDate: string };

const unescape = (s: string) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

export function parseRss(xml: string): NewsItem[] {
  const out: NewsItem[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const tag = (t: string) => unescape((m[1] ?? "").match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1] ?? "");
    out.push({ title: tag("title"), link: tag("link"), pubDate: tag("pubDate") });
  }
  return out;
}

const LEGAL = /\b(private|pvt|ltd|limited|llc|fz|fze|fzco|fz-llc|dmcc|inc|technologies|technology|solutions|software|labs|india|uae|ai)\b\.?/gi;

/** The distinctive part of a company name, for headline matching ("Acme Technologies Pvt Ltd" → "acme"). */
export function coreName(name: string): string {
  const c = name.replace(/[()]/g, " ").replace(LEGAL, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return c.length >= 3 ? c : name.trim().toLowerCase();
}

const VERB = "raises|raised|secures|secured|bags|bagged|closes|closed|lands|landed|nabs|receives|gets";
const MONEY = /(\$|₹|\brs\.?\s?\d|\binr\b|\busd\b|\baed\b|\d+(\.\d+)?\s?(k|m|mn|million|cr|crore|lakh|bn|billion)\b|\bseed\b|\bseries [a-e]\b|\bpre-series\b|\bfunding\b|\bround\b|\binvestment\b)/i;
const NOT_FUNDING = /\braise[sd]? (the )?(alarm|concerns?|questions?|awareness|money for|targets?|prices?|rates?)\b|\b(solar|power|wind|energy|infrastructure|real estate) project\b/i;
const ROUND = /\b(pre-seed|seed|pre-series [a-e]|series [a-e]|bridge|angel)\b/i;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A headline counts only when the company's distinctive name is followed directly by a funding verb
 * (words in between must belong to the company's own name, so "Acme Energy raises" does not match "Acme"),
 * and the rest names money or a round. Precision over recall: a miss leaves the signal unknown.
 */
export function isFundingHeadline(title: string, companyName: string): boolean {
  const name = coreName(companyName);
  const own = new Set(companyName.toLowerCase().split(/[^a-z0-9&.-]+/).filter(Boolean));
  const re = new RegExp(`(^|[^a-z0-9])${escapeRe(name)}((?:\\s+[\\w&.-]+){0,3}?)\\s+(${VERB})\\b(.*)$`, "i");
  const m = title.match(re);
  if (!m) return false;
  const between = (m[2] ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (between.some((w) => !own.has(w))) return false;
  const rest = `${m[3]} ${m[4] ?? ""}`;
  return MONEY.test(m[4] ?? "") && !NOT_FUNDING.test(rest);
}

/** Best funding headline inside the window that names the company; undefined when none. */
export function fundingFromNews(items: NewsItem[], companyName: string, now: Date, windowDays = 180): Signal | undefined {
  const since = now.getTime() - windowDays * 86_400_000;
  const hits = items
    .map((i) => ({ i, t: Date.parse(i.pubDate) }))
    .filter(({ i, t }) => Number.isFinite(t) && t >= since && t <= now.getTime() + 86_400_000 && isFundingHeadline(i.title.split("\n")[0] ?? "", companyName))
    .sort((a, b) => b.t - a.t);
  const top = hits[0];
  if (!top) return undefined;
  const { i, t } = top;
  const headline = (i.title.split("\n")[0] ?? "").slice(0, 300);
  const round = headline.match(ROUND)?.[1];
  return {
    category: "funding",
    title: round ? `${round.replace(/\b\w/g, (c: string) => c.toUpperCase())} round: ${headline}` : headline,
    url: i.link || undefined,
    observedAt: new Date(t).toISOString(),
    // A headline match, not a verified filing.
    confidence: 0.6,
  };
}

export function newsQueryUrl(companyName: string, windowDays = 180): string {
  const q = `"${companyName}" (raised OR raises OR funding OR seed OR series) when:${windowDays}d`;
  return `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`;
}

export type Fetcher = (url: string) => Promise<{ status: number; text: string }>;

export type WebEnrichResult = {
  companyId: string;
  domain: string;
  technologies?: string[];
  employeesRange?: string;
  funding?: string;
  action: "updated" | "unchanged" | "conflict" | "failed" | "skipped_no_domain";
  /** True when the homepage was requested this run (technology was empty). */
  siteChecked?: boolean;
  error?: string;
};

const s = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

export async function webEnrichCompany(
  deps: ProcessDeps,
  fetcher: Fetcher,
  c: TwentyCompany,
  opts: { ranges?: Record<string, string>; signalRows: Row[]; now: Date; correlationId: string; skipNews?: boolean },
): Promise<WebEnrichResult> {
  const domain = normaliseDomain(c.domainName?.primaryLinkUrl) ?? "";
  if (!domain) return { companyId: c.id, domain, action: "skipped_no_domain" };
  const res: WebEnrichResult = { companyId: c.id, domain, action: "unchanged" };
  const want: Record<string, string> = {};

  if (!s(c.prodtusTechnologies)) {
    res.siteChecked = true;
    try {
      const page = await fetcher(`https://${domain}/`);
      if (page.status >= 200 && page.status < 400 && page.text.length > 200) {
        const tech = detectTechnologies(page.text);
        res.technologies = tech;
        want.prodtusTechnologies = tech.length ? tech.join(", ") : NO_TOOL_FOUND;
      }
    } catch {
      /* unreachable site: technology stays unknown */
    }
  }
  const range = opts.ranges?.[domain];
  const parsed = parseEmployeesRange(range);
  if (parsed) {
    res.employeesRange = `${parsed[0]}-${parsed[1]}`;
    want.prodtusEmployeesRange = res.employeesRange;
  }

  const conflicts: Array<{ field: string; current: string; proposed: string }> = [];
  const patch: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(want)) {
    const current = s(c[field]);
    if (!current) patch[field] = value;
    else if (current !== value) conflicts.push({ field, current, proposed: value });
  }

  try {
    if (Object.keys(patch).length) {
      await deps.twenty.updateCompany(c.id, patch);
      const after = await deps.twenty.getCompany(c.id);
      const missed = Object.entries(patch).filter(([k, v]) => s(after?.[k]) !== s(v)).map(([k]) => k);
      if (missed.length) return { ...res, action: "failed", error: `X3 did not keep ${missed.join(", ")}` };
      const at = opts.now.toISOString();
      for (const field of Object.keys(patch)) {
        await deps.store.append("field_provenance", {
          entity_type: "company", canonical_record_id: c.id, field, source_system: "web_enrichment",
          source_ref: field === "prodtusEmployeesRange" ? "prospect list band" : `https://${domain}/`, observed_at: at, written_at: at, correlation_id: opts.correlationId,
        });
      }
      res.action = "updated";
    }
    for (const cf of conflicts) {
      await deps.store.append("conflicts", {
        conflict_id: randomUUID(), created_at: opts.now.toISOString(), entity_type: "company", canonical_record_id: c.id,
        field: cf.field, current_value: cf.current, proposed_value: cf.proposed, proposed_source: "web_enrichment", status: "open", correlation_id: opts.correlationId,
      });
    }
    if (conflicts.length && res.action === "unchanged") res.action = "conflict";

    if (!opts.skipNews && c.name) {
      try {
        const feed = await fetcher(newsQueryUrl(c.name));
        if (feed.status === 200) {
          const sig = fundingFromNews(parseRss(feed.text), c.name, opts.now);
          if (sig) {
            res.funding = sig.title;
            const r = await ingestSignals(deps.store, { id: c.id, name: c.name, domain }, [sig], opts.signalRows, {
              sourceSystem: "web_enrichment", sourceRef: "google_news_rss", correlationId: opts.correlationId, now: opts.now,
            });
            if (r.added || r.possibleDuplicates) res.action = res.action === "unchanged" ? "updated" : res.action;
          }
        }
      } catch {
        /* news is best effort */
      }
    }
    return res;
  } catch (e) {
    return { ...res, action: "failed", error: (e as Error).message.slice(0, 200) };
  }
}

/** Plain fetch with a timeout and a size cap; follows redirects. */
export const httpFetcher: Fetcher = async (url) => {
  const r = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(15_000),
    headers: { "user-agent": "Mozilla/5.0 (compatible; ProdtusResearch/1.0)", accept: "text/html,application/xhtml+xml,application/rss+xml;q=0.9,*/*;q=0.8" },
  });
  const text = (await r.text()).slice(0, 2_000_000);
  return { status: r.status, text };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs webEnrichCompany over X3 companies, politely (one company at a time, `delayMs` between requests). */
export async function webEnrichCompanies(
  deps: ProcessDeps,
  fetcher: Fetcher,
  opts: { ranges?: Record<string, string>; companyIds?: string[]; correlationId?: string; skipNews?: boolean; delayMs?: number; maxCompanies?: number; now?: () => Date },
): Promise<WebEnrichResult[]> {
  const correlationId = opts.correlationId ?? randomUUID();
  const all = await deps.twenty.listAllCompanies();
  const pick = opts.companyIds ? all.filter((c) => opts.companyIds!.includes(c.id)) : all;
  const signalRows = await deps.store.all("signals");
  const out: WebEnrichResult[] = [];
  const slow: Fetcher = async (u) => {
    const r = await fetcher(u);
    if (opts.delayMs) await sleep(opts.delayMs);
    return r;
  };
  for (const c of pick.slice(0, opts.maxCompanies ?? 500)) {
    out.push(await webEnrichCompany(deps, slow, c, { ranges: opts.ranges, signalRows, now: opts.now?.() ?? new Date(), correlationId, skipNews: opts.skipNews }));
  }
  return out;
}

/** Re-applies the current headline rule to stored web funding signals; dismisses those that no longer pass. */
export async function recheckWebFundingSignals(deps: ProcessDeps): Promise<{ checked: number; dismissed: number }> {
  const rows = await deps.store.all("signals");
  let checked = 0, dismissed = 0;
  for (const r of rows) {
    if (r.source_system !== "web_enrichment" || r.category !== "funding" || r.status === "dismissed") continue;
    checked++;
    const headline = (r.title ?? "").replace(/^[\w -]+ round: /, "");
    if (!isFundingHeadline(headline.split("\n")[0] ?? "", r.company_name ?? "")) {
      await deps.store.update("signals", Number(r._row), { status: "dismissed" });
      dismissed++;
    }
  }
  return { checked, dismissed };
}
