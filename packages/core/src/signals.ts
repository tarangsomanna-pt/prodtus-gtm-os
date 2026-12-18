import { createHash, randomUUID } from "node:crypto";
import type { Row } from "./sheets";
import type { StateStore } from "./state";
import { normaliseDomain } from "./identity";

/**
 * Buying signals (master spec §9.4). OpenGTM produces them as workbook columns; this module turns
 * those cells into typed signals, deduplicates them and stores them in the State `signals` tab.
 *
 * Dedupe (ADR 0008):
 * - Exact duplicate: same company domain + category + canonical URL (or normalised title when there
 *   is no URL) within the window. Skipped silently.
 * - Possible duplicate: same domain + category within the window, different URL, titles share most
 *   words. Stored with status `possible_duplicate` for an operator to keep or dismiss.
 * - Otherwise stored as `new`.
 */

export const SIGNAL_CATEGORIES = [
  "funding", "hiring", "leadership_change", "expansion", "technology_change", "product_launch",
  "partnership", "news", "intent", "other",
] as const;
export type SignalCategory = (typeof SIGNAL_CATEGORIES)[number];

/** Normalised OpenGTM column names → category. A column "signal_<category>" also works. */
export const SIGNAL_COLUMNS: Record<string, SignalCategory> = {
  funding: "funding", funding_round: "funding", recent_funding: "funding", latest_funding: "funding",
  hiring: "hiring", job_postings: "hiring", open_roles: "hiring", hiring_signal: "hiring",
  leadership_change: "leadership_change", new_executive: "leadership_change", exec_change: "leadership_change",
  expansion: "expansion", new_office: "expansion",
  technology_change: "technology_change", tech_change: "technology_change", technology_adoption: "technology_change",
  product_launch: "product_launch", partnership: "partnership",
  news: "news", recent_news: "news", company_news: "news",
  intent: "intent", intent_signal: "intent",
};

export type Signal = {
  category: SignalCategory;
  title: string;
  url?: string;
  observedAt: string; // ISO
  confidence: number; // 0..1
};

export const SIGNAL_WINDOW_DAYS = 30;
export const SIGNAL_STALE_DAYS = 90;
const DAY = 86_400_000;

const isCategory = (c: string): c is SignalCategory => (SIGNAL_CATEGORIES as readonly string[]).includes(c);

function text(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") return "";
  return String(v).trim();
}

function parseDate(v: unknown, fallback: string): string {
  const s = text(v);
  if (!s) return fallback;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback;
}

function parseConfidence(v: unknown, fallback: number): number {
  const s = text(v);
  if (!s) return fallback;
  let n = Number(s.replace(/%$/, ""));
  if (!Number.isFinite(n)) {
    const word = { high: 0.9, medium: 0.6, low: 0.3 }[s.toLowerCase() as "high" | "medium" | "low"];
    return word ?? fallback;
  }
  if (s.endsWith("%") || n > 1) n = n / 100;
  return Math.max(0, Math.min(1, n));
}

/** https, lowercase host, no www, no query/fragment, no trailing slash. Non-http URLs are dropped. */
export function canonicalUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    return `https://${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (t: string) => new Set(normTitle(t).split(" ").filter((w) => w.length > 2));

/** Share of words the two titles have in common (Jaccard). */
export function titleSimilarity(a: string, b: string): number {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}

type CellObject = { value?: unknown; title?: unknown; url?: unknown; source_url?: unknown; date?: unknown; observed_at?: unknown; confidence?: unknown; category?: unknown };

function fromCell(category: SignalCategory, cell: unknown, siblings: Record<string, unknown>, col: string, now: string): Signal[] {
  if (Array.isArray(cell)) return cell.flatMap((c) => fromCell(category, c, {}, col, now));
  if (cell && typeof cell === "object") {
    const o = cell as CellObject;
    const cat = text(o.category).toLowerCase();
    const title = text(o.title) || text(o.value);
    if (!title) return [];
    return [{
      category: isCategory(cat) ? cat : category,
      title: title.slice(0, 300),
      url: canonicalUrl(text(o.url) || text(o.source_url)),
      observedAt: parseDate(o.date ?? o.observed_at, now),
      confidence: parseConfidence(o.confidence, 0.7),
    }];
  }
  const title = text(cell);
  if (!title || /^(no|none|n\/a|false|0|-)$/i.test(title)) return [];
  return [{
    category,
    title: title.slice(0, 300),
    url: canonicalUrl(text(siblings[`${col}_url`]) || text(siblings[`${col}_source`])),
    observedAt: parseDate(siblings[`${col}_date`], now),
    confidence: parseConfidence(siblings[`${col}_confidence`], 0.7),
  }];
}

/**
 * Signals in one OpenGTM row. Reads category columns (see SIGNAL_COLUMNS, or "signal_<category>"),
 * their "<col>_url", "<col>_date" and "<col>_confidence" siblings, and a generic "signals" column
 * holding a list of {category, title, url, date, confidence}.
 */
export function extractSignals(row: { data?: Record<string, unknown>; enrichments?: Record<string, unknown> }, now: Date): Signal[] {
  const nowIso = now.toISOString();
  const flat: Record<string, unknown> = {};
  for (const src of [row.data ?? {}, row.enrichments ?? {}]) {
    for (const [k, v] of Object.entries(src)) {
      const key = k.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
      if (!(key in flat)) flat[key] = v;
    }
  }
  const out: Signal[] = [];
  for (const [col, cell] of Object.entries(flat)) {
    let category: SignalCategory | undefined = SIGNAL_COLUMNS[col];
    if (!category && col.startsWith("signal_")) {
      const c = col.slice(7);
      if (isCategory(c)) category = c;
    }
    if (col === "signals") {
      let list: unknown = cell;
      if (typeof cell === "string" && cell.trim().startsWith("[")) {
        try {
          list = JSON.parse(cell);
        } catch {
          list = [];
        }
      }
      if (Array.isArray(list)) out.push(...fromCell("other", list, {}, col, nowIso));
      continue;
    }
    if (category) out.push(...fromCell(category, cell, flat, col, nowIso));
  }
  // Signals dated in the future are clamped to now (bad source data must not dodge staleness).
  return out.map((s) => (Date.parse(s.observedAt) > now.getTime() ? { ...s, observedAt: nowIso } : s));
}

/** Window-independent identity of a signal: domain + category + URL (or title). */
export function signalIdentity(domain: string, s: Pick<Signal, "category" | "title" | "url">): string {
  const basis = [normaliseDomain(domain) ?? domain, s.category, s.url ?? `title:${normTitle(s.title)}`].join("|");
  return createHash("sha256").update(basis).digest("hex").slice(0, 32);
}

export type SignalDecision = { signal: Signal; action: "new" | "possible_duplicate" | "duplicate"; dedupeKey: string; similarTo?: string };

/** Decides what to do with each incoming signal given the stored ones (and earlier ones in the batch). */
export function dedupeSignals(domain: string, incoming: Signal[], existing: Row[], windowDays = SIGNAL_WINDOW_DAYS): SignalDecision[] {
  const d = normaliseDomain(domain) ?? domain;
  const seen = existing
    .filter((r) => (normaliseDomain(r.domain) ?? r.domain) === d && r.status !== "dismissed")
    .map((r) => ({ key: r.dedupe_key ?? "", category: r.category ?? "", title: r.title ?? "", url: r.source_url || undefined, at: Date.parse(r.observed_at ?? "") || 0, id: r.signal_id ?? "" }));
  const out: SignalDecision[] = [];
  const win = windowDays * DAY;
  for (const s of incoming) {
    const key = signalIdentity(d, s);
    const at = Date.parse(s.observedAt);
    const near = seen.filter((x) => x.category === s.category && Math.abs(x.at - at) <= win);
    if (near.some((x) => x.key === key)) {
      out.push({ signal: s, action: "duplicate", dedupeKey: key });
      continue;
    }
    const similar = near.find((x) => titleSimilarity(x.title, s.title) >= 0.6);
    const id = randomUUID();
    out.push({ signal: s, action: similar ? "possible_duplicate" : "new", dedupeKey: key, similarTo: similar?.id });
    seen.push({ key, category: s.category, title: s.title, url: s.url, at, id });
  }
  return out;
}

export type IngestResult = { added: number; possibleDuplicates: number; duplicates: number };

/**
 * Stores new signals for a company. `existing` is the signals tab as read at the start of the run;
 * it is extended in place so later rows of the same run see what this call added.
 */
export async function ingestSignals(
  store: StateStore,
  company: { id: string; name: string; domain: string },
  signals: Signal[],
  existing: Row[],
  ctx: { sourceSystem: string; sourceRef: string; correlationId: string; now: Date },
): Promise<IngestResult> {
  const res: IngestResult = { added: 0, possibleDuplicates: 0, duplicates: 0 };
  if (!signals.length) return res;
  for (const d of dedupeSignals(company.domain, signals, existing)) {
    if (d.action === "duplicate") {
      res.duplicates++;
      continue;
    }
    const row = {
      signal_id: randomUUID(), dedupe_key: d.dedupeKey, observed_at: d.signal.observedAt, company_id: company.id,
      company_name: company.name, domain: normaliseDomain(company.domain) ?? company.domain, category: d.signal.category,
      title: d.signal.title, source_url: d.signal.url ?? "", confidence: d.signal.confidence.toFixed(2),
      source_system: ctx.sourceSystem, source_ref: ctx.sourceRef,
      status: d.action === "possible_duplicate" ? "possible_duplicate" : "new",
      created_at: ctx.now.toISOString(), correlation_id: ctx.correlationId,
    };
    const n = await store.append("signals", row);
    existing.push({ ...row, _row: String(n) } as Row);
    if (d.action === "possible_duplicate") res.possibleDuplicates++;
    else res.added++;
  }
  return res;
}

/** Signals that count: not dismissed, not a pending possible duplicate, inside `days`. */
export function activeSignals(rows: Row[], companyId: string, now: Date, days = SIGNAL_STALE_DAYS): Row[] {
  const since = now.getTime() - days * DAY;
  return rows.filter((r) => r.company_id === companyId && (r.status === "new" || r.status === "confirmed") && (Date.parse(r.observed_at ?? "") || 0) >= since);
}
