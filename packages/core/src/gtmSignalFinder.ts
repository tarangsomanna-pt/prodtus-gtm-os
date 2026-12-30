import { redirectFetcher } from "./boomerangEnrich";
import { companySiteInArticle, signalFromNews } from "./gtmSignals";
import type { ProcessDeps } from "./intake";
import { HttpError } from "./http";
import { coreName, parseRss, type Fetcher } from "./webEnrich";

/**
 * gtm_signal_finder_v1 (ADR 0015): the signals-first start. Reads free news feeds, keeps items that clearly
 * say which UAE or India software company did what, and files them in X3 as signals without a company. The
 * flow then creates the company when the article itself links to a site carrying the company's name;
 * otherwise a person adds the website. Nothing is ever matched to an X3 company by name.
 */
export const GTM_SIGNAL_FINDER_WORKFLOW_KEY = "gtm_signal_finder_v1";
export type Feed = { name: string; url: string; country?: string; /** A news search: its country is what we asked for, not what the article is about. */ search?: boolean };

const google = (q: string, gl: "IN" | "AE") => `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:14d`)}&hl=en-${gl}&gl=${gl}&ceid=${gl}:en`;
export const DEFAULT_FEEDS: Feed[] = [
  { name: "Inc42", url: "https://inc42.com/feed/", country: "India" },
  { name: "Entrackr", url: "https://entrackr.com/rss", country: "India" },
  { name: "Wamda", url: "https://www.wamda.com/feed" },
  { name: "Google News UAE funding", url: google('(SaaS OR software OR AI OR platform) (raises OR secures) (Dubai OR "Abu Dhabi" OR UAE) startup', "AE"), search: true },
  { name: "Google News India funding", url: google("(B2B OR SaaS OR AI) startup (raises OR secures OR bags) India", "IN"), search: true },
  { name: "Google News India rounds", url: google("startup raises crore (AI OR SaaS OR software)", "IN"), search: true },
  { name: "Google News UAE leaders", url: google('(SaaS OR software OR AI) appoints ("chief revenue officer" OR "head of sales" OR CEO) (Dubai OR UAE)', "AE"), search: true },
  { name: "Google News India leaders", url: google("(SaaS OR software OR AI) appoints chief revenue officer India", "IN"), search: true },
];

export type FinderOptions = { feeds?: Feed[]; maxNew?: number; maxPerFeed?: number; maxAgeDays?: number; now?: () => Date; fetcher?: Fetcher; executionId?: string };

export async function runGtmSignalFinder(deps: ProcessDeps, opts: FinderOptions = {}) {
  const now = (opts.now ?? (() => new Date()))(), t0 = Date.now();
  const fetcher = opts.fetcher ?? redirectFetcher();
  const call = <T>(m: "GET" | "POST", p: string, b?: unknown) => deps.twenty["call"]<T>(m, p, b, m === "POST");
  const known: any[] = [];
  for (let cursor = "", i = 0; i < 100; i++) {
    const j = await call<any>("GET", `/rest/signals?limit=60${cursor ? `&starting_after=${encodeURIComponent(cursor)}` : ""}`);
    known.push(...(j.data.signals ?? []));
    if (!j.pageInfo?.hasNextPage) break;
    cursor = j.pageInfo.endCursor;
  }
  const nameKey = (n: string) => coreName(n).replace(/[^a-z0-9]/g, "");
  const links = new Set(known.map((g) => String(g.sourceLink?.primaryLinkUrl ?? "")).filter(Boolean));
  // The same round is reported by several papers: one signal per company name and type.
  const events = new Set(known.filter((g) => g.foundCompanyName).flatMap((g) => (g.signalType ?? []).map((t: string) => `${nameKey(g.foundCompanyName)}|${t}`)));
  const feeds: Record<string, string> = {};
  const failures: string[] = [];
  const created: string[] = [];
  let read = 0;
  for (const feed of opts.feeds ?? DEFAULT_FEEDS) {
    try {
      const res = await fetcher(feed.url);
      const items = res.status === 200 ? parseRss(res.text) : [];
      let kept = 0;
      for (const item of items) {
        read++;
        const f = signalFromNews(item, feed);
        if (!f || !f.software || !f.country || links.has(f.link) || events.has(`${nameKey(f.company)}|${f.type}`)) continue;
        if (now.getTime() - Date.parse(f.date) > (opts.maxAgeDays ?? 30) * 86_400_000 || created.length >= (opts.maxNew ?? 15) || kept >= (opts.maxPerFeed ?? 5)) continue;
        const article = /^https:\/\/news\.google\.com/.test(f.link) ? undefined : await fetcher(f.link).catch(() => undefined);
        const site = article?.status === 200 ? companySiteInArticle(article.text, f.company, f.link) : undefined;
        const j = await call<any>("POST", "/rest/signals", {
          name: `${f.company}: ${f.title}`.slice(0, 200), market: "CURRENT_TARGET", signalType: [f.type], strength: f.type === "FUNDING" ? "FRESH" : "MEDIUM",
          signalStatus: site ? "ACTIVE" : "RECHECK", summary: f.title, signalDate: f.date, sourceName: feed.name, sourceLink: { primaryLinkUrl: f.link, primaryLinkLabel: "" },
          foundCompanyName: f.company, ...(site ? { foundWebsite: `https://${site}` } : { flowStatus: "NEEDS_WEBSITE" }),
        });
        if (!j.data?.createSignal?.id) throw new HttpError("twenty", 0, "X3 did not return the new signal", false);
        links.add(f.link); events.add(`${nameKey(f.company)}|${f.type}`);
        created.push(`${f.company} (${f.type}${site ? `, ${site}` : ", website needed"})`);
        kept++;
      }
      feeds[feed.name] = res.status === 200 ? `${items.length} read, ${kept} kept` : `answered ${res.status}`;
      if (res.status !== 200) failures.push(`${feed.name}: ${res.status}`);
    } catch (e) {
      feeds[feed.name] = "failed";
      failures.push(`${feed.name}: ${(e as Error).message.slice(0, 100)}`);
    }
  }
  await deps.store.append("workflow_runs", {
    run_id: `finder-${now.toISOString()}`, workflow_key: GTM_SIGNAL_FINDER_WORKFLOW_KEY, workflow_version: "1.0.0", trigger_source: "schedule", entity_ref: "",
    status: failures.length ? "failed" : "succeeded", started_at: now.toISOString(), finished_at: new Date(now.getTime() + Date.now() - t0).toISOString(), duration_ms: Date.now() - t0,
    correlation_id: "", n8n_execution_id: opts.executionId ?? "", error_summary: failures.join("; ").slice(0, 300),
  });
  return { read, created: created.length, signals: created, feeds, failures };
}
