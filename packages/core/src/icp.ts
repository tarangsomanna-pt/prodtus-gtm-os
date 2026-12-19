import { createHash } from "node:crypto";
import { z } from "zod";
import { issuesOf } from "./http";

/**
 * Deterministic, explainable ICP scoring (master spec §9.3, ADR 0008).
 *
 * - 100 points across seven components with versioned weights and thresholds.
 * - Missing data is "unknown", never zero: an unknown component scores 0 points but is excluded from
 *   coverage, and a company whose known components cover less than `minCoverage` of the weight gets
 *   the band "insufficient_data" instead of a misleading low letter.
 * - Hard disqualifiers are separate from the score: the score is still shown, the band says why.
 * - Suppression overrides everything (band "suppressed").
 * - Every component returns a reason a person can read.
 */

const Range = z.tuple([z.number(), z.number()]);
const List = z.array(z.string().min(1));

export const IcpRules = z.object({
  version: z.string().min(1),
  description: z.string().optional(),
  minCoverage: z.number().min(0).max(1),
  bands: z.object({ A: z.number(), B: z.number(), C: z.number() }),
  firmographic: z.object({ weight: z.number().min(0), employeesIdeal: Range, employeesAcceptable: Range }),
  industry: z.object({ weight: z.number().min(0), ideal: List, acceptable: List }),
  geography: z.object({ weight: z.number().min(0), ideal: List, acceptable: List }),
  revenueGrowth: z.object({ weight: z.number().min(0), revenueIdealUsd: Range, revenueAcceptableUsd: Range, growthStrongPct: z.number(), growthPositivePct: z.number() }),
  /**
   * mode "uses" (default) rewards companies on the `ideal` tools. mode "lacks" rewards the opposite:
   * a known stack with none of the `ideal` (category) tools is a fit, `acceptable` tools are a partial
   * fit (light or starter tools), and any `ideal` tool is a miss.
   */
  technology: z.object({ weight: z.number().min(0), mode: z.enum(["uses", "lacks"]).optional(), ideal: List, acceptable: List }),
  signals: z.object({ weight: z.number().min(0), windowDays: z.number().int().positive(), categoryPoints: z.record(z.string(), z.number().min(0)) }),
  contactCoverage: z.object({ weight: z.number().min(0), titleKeywords: List, minContacts: z.number().int().positive() }),
  disqualifiers: z.object({ industries: List, countries: List, domains: List, maxEmployees: z.number().optional() }),
}).strict();
export type IcpRules = z.infer<typeof IcpRules>;

/**
 * Rule set v1: the placeholder targets used before the owner defined the ICP. Kept so scores tagged
 * icp-v1 stay explainable; the default is now ICP_RULES_V2.
 */
export const ICP_RULES_V1: IcpRules = {
  version: "icp-v1",
  description: "Placeholder targets: B2B software and services, 20-500 staff, English-speaking markets and India.",
  minCoverage: 0.6,
  bands: { A: 75, B: 55, C: 35 },
  firmographic: { weight: 25, employeesIdeal: [20, 500], employeesAcceptable: [10, 2000] },
  industry: {
    weight: 15,
    ideal: ["software", "saas", "computer software", "information technology", "internet", "technology"],
    acceptable: ["professional services", "marketing", "advertising", "financial services", "fintech", "consulting", "e-commerce", "renewables", "energy"],
  },
  geography: {
    weight: 10,
    ideal: ["united states", "usa", "us", "united kingdom", "uk", "india", "canada", "australia"],
    acceptable: ["germany", "netherlands", "ireland", "france", "sweden", "denmark", "norway", "finland", "singapore", "united arab emirates", "new zealand", "spain"],
  },
  revenueGrowth: { weight: 10, revenueIdealUsd: [2_000_000, 100_000_000], revenueAcceptableUsd: [500_000, 500_000_000], growthStrongPct: 20, growthPositivePct: 5 },
  technology: {
    weight: 15,
    ideal: ["hubspot", "salesforce", "segment", "apollo", "outreach", "salesloft", "clay"],
    acceptable: ["pipedrive", "zoho", "intercom", "marketo", "pardot", "google workspace", "slack", "stripe"],
  },
  signals: {
    weight: 20,
    windowDays: 90,
    categoryPoints: { funding: 10, hiring: 8, leadership_change: 8, expansion: 6, technology_change: 6, product_launch: 4, partnership: 4, intent: 10, news: 2, other: 1 },
  },
  contactCoverage: { weight: 5, titleKeywords: ["founder", "ceo", "chief", "head of", "vp", "vice president", "director", "revenue", "growth", "sales", "marketing"], minContacts: 2 },
  disqualifiers: { industries: ["government", "gambling", "tobacco"], countries: [], domains: [], maxEmployees: 10000 },
};

/**
 * Rule set v2: the owner's ICP (confirmed 2026-12-19, docs/plan/open-questions.md).
 * Niche B2B SaaS in the UAE or India, 10-30 staff, recently funded, not yet on a GTM/CRM tool.
 * Prodtus is tool-neutral, so a company without a tool in the category is the fit, not one with it.
 */
export const ICP_RULES_V2: IcpRules = {
  version: "icp-v2",
  description: "Niche B2B SaaS in the UAE or India, 10-30 staff, recently funded, not yet using a GTM/CRM tool.",
  minCoverage: 0.6,
  bands: { A: 75, B: 55, C: 35 },
  firmographic: { weight: 25, employeesIdeal: [10, 30], employeesAcceptable: [5, 50] },
  industry: {
    weight: 15,
    ideal: ["saas", "b2b saas", "software", "computer software", "b2b software", "software development"],
    acceptable: ["information technology", "it services", "internet", "technology", "fintech", "healthtech", "edtech", "hrtech", "proptech", "martech", "legaltech", "logistics technology"],
  },
  geography: {
    weight: 15,
    ideal: ["united arab emirates", "uae", "dubai", "abu dhabi", "sharjah", "india"],
    acceptable: [],
  },
  revenueGrowth: { weight: 5, revenueIdealUsd: [300_000, 5_000_000], revenueAcceptableUsd: [100_000, 15_000_000], growthStrongPct: 20, growthPositivePct: 5 },
  technology: {
    weight: 15,
    mode: "lacks",
    ideal: ["hubspot", "salesforce", "zoho crm", "pipedrive", "freshsales", "apollo", "outreach", "salesloft", "clay", "marketo", "pardot", "close", "copper"],
    acceptable: ["zoho", "freshworks", "mailchimp", "brevo", "sendinblue", "intercom"],
  },
  signals: {
    weight: 20,
    windowDays: 180,
    categoryPoints: { funding: 16, leadership_change: 8, hiring: 6, expansion: 5, technology_change: 4, product_launch: 3, partnership: 3, intent: 8, news: 1, other: 1 },
  },
  contactCoverage: {
    weight: 5,
    titleKeywords: ["founder", "ceo", "chief executive", "cto", "chief technology", "cpo", "chief product", "head of it", "head of business", "vp", "vice president", "director"],
    minContacts: 1,
  },
  disqualifiers: { industries: ["government", "gambling", "tobacco"], countries: [], domains: [], maxEmployees: 250 },
};

/** The rules used when ICP_RULES_JSON is empty. */
export const DEFAULT_ICP_RULES = ICP_RULES_V2;

/** Rules from ICP_RULES_JSON when set and valid, else the built-in default (icp-v2). Invalid JSON is an error, not a silent fallback. */
export function icpRulesFrom(raw: string | undefined): IcpRules {
  if (!raw || !raw.trim()) return DEFAULT_ICP_RULES;
  const parsed = IcpRules.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error(`ICP_RULES_JSON is invalid: ${issuesOf(parsed).slice(0, 3).join("; ")}`);
  return parsed.data;
}

export type IcpInput = {
  domain: string;
  employees?: number;
  /** Headcount band such as [10, 30] when only a range is known (e.g. from a prospect list). Used when `employees` is missing. */
  employeesRange?: [number, number];
  industry?: string;
  country?: string;
  revenueUsd?: number;
  growthPct?: number;
  technologies?: string[];
  /** Active signals (already filtered for dismissed/duplicates). `undefined` = never checked. */
  signals?: Array<{ category: string; observedAt: string; confidence: number; title?: string }>;
  /** People linked to the company in the CRM. `undefined` = not looked up. */
  contacts?: Array<{ title?: string; hasEmail: boolean }>;
  suppressed?: { reason: string };
};

export type ComponentStatus = "met" | "partial" | "miss" | "unknown";
export type IcpComponent = { key: string; label: string; weight: number; points: number; status: ComponentStatus; reason: string };
export type IcpBand = "A" | "B" | "C" | "D" | "insufficient_data" | "disqualified" | "suppressed";
export type IcpResult = {
  score: number;
  band: IcpBand;
  coverage: number;
  ruleVersion: string;
  components: IcpComponent[];
  disqualifiers: string[];
  reasons: string[];
  inputHash: string;
};

const lc = (s: string | undefined) => (s ?? "").trim().toLowerCase();
/** Technologies value meaning "website checked, no known tool found" (web enrichment). */
export const NO_TOOL_FOUND = "none detected on website";
const inRange = (n: number, [lo, hi]: [number, number]) => n >= lo && n <= hi;
const fmtNum = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/** Whole-word, case-insensitive containment, so "us" never matches "russia". */
function matches(value: string, terms: string[]): string | undefined {
  const v = ` ${lc(value).replace(/[^a-z0-9&+.]+/g, " ")} `;
  return terms.find((t) => v.includes(` ${lc(t).replace(/[^a-z0-9&+.]+/g, " ")} `));
}

function component(key: string, label: string, weight: number, status: ComponentStatus, reason: string, fraction?: number): IcpComponent {
  const f = fraction ?? (status === "met" ? 1 : status === "partial" ? 0.5 : 0);
  return { key, label, weight, points: Math.round(weight * f * 10) / 10, status, reason };
}

export function scoreIcp(input: IcpInput, rules: IcpRules, now: Date): IcpResult {
  const c: IcpComponent[] = [];

  // Firmographic: company size.
  const f = rules.firmographic;
  const sizeBand = input.employeesRange;
  if ((input.employees === undefined || !Number.isFinite(input.employees)) && sizeBand) {
    const label = `${sizeBand[0]}-${sizeBand[1]} employees (sizeBand)`;
    const within = (r: [number, number]) => sizeBand[0] >= r[0] && sizeBand[1] <= r[1];
    const overlaps = (r: [number, number]) => sizeBand[0] <= r[1] && sizeBand[1] >= r[0];
    if (within(f.employeesIdeal)) c.push(component("firmographic", "Company size", f.weight, "met", `${label} is inside the ideal ${f.employeesIdeal[0]}-${f.employeesIdeal[1]}`));
    else if (overlaps(f.employeesIdeal) || within(f.employeesAcceptable)) c.push(component("firmographic", "Company size", f.weight, "partial", `${label} is partly outside the ideal ${f.employeesIdeal[0]}-${f.employeesIdeal[1]}`));
    else if (overlaps(f.employeesAcceptable)) c.push(component("firmographic", "Company size", f.weight, "partial", `${label} overlaps the acceptable ${f.employeesAcceptable[0]}-${f.employeesAcceptable[1]}`, 0.25));
    else c.push(component("firmographic", "Company size", f.weight, "miss", `${label} is outside the acceptable ${f.employeesAcceptable[0]}-${f.employeesAcceptable[1]}`));
  } else if (input.employees === undefined || !Number.isFinite(input.employees)) c.push(component("firmographic", "Company size", f.weight, "unknown", "Employee count unknown"));
  else if (inRange(input.employees, f.employeesIdeal)) c.push(component("firmographic", "Company size", f.weight, "met", `${input.employees} employees is inside the ideal ${f.employeesIdeal[0]}-${f.employeesIdeal[1]}`));
  else if (inRange(input.employees, f.employeesAcceptable)) c.push(component("firmographic", "Company size", f.weight, "partial", `${input.employees} employees is outside the ideal ${f.employeesIdeal[0]}-${f.employeesIdeal[1]} but acceptable`));
  else c.push(component("firmographic", "Company size", f.weight, "miss", `${input.employees} employees is outside the acceptable ${f.employeesAcceptable[0]}-${f.employeesAcceptable[1]}`));

  // Industry.
  const ind = rules.industry;
  if (!lc(input.industry)) c.push(component("industry", "Industry", ind.weight, "unknown", "Industry unknown"));
  else if (matches(input.industry!, ind.ideal)) c.push(component("industry", "Industry", ind.weight, "met", `"${input.industry}" is a target industry`));
  else if (matches(input.industry!, ind.acceptable)) c.push(component("industry", "Industry", ind.weight, "partial", `"${input.industry}" is an adjacent industry`));
  else c.push(component("industry", "Industry", ind.weight, "miss", `"${input.industry}" is not a target industry`));

  // Geography.
  const g = rules.geography;
  if (!lc(input.country)) c.push(component("geography", "Geography", g.weight, "unknown", "Headquarters country unknown"));
  else if (matches(input.country!, g.ideal)) c.push(component("geography", "Geography", g.weight, "met", `Based in ${input.country}, a core market`));
  else if (matches(input.country!, g.acceptable)) c.push(component("geography", "Geography", g.weight, "partial", `Based in ${input.country}, a secondary market`));
  else c.push(component("geography", "Geography", g.weight, "miss", `Based in ${input.country}, outside target markets`));

  // Revenue and growth: half each; unknown only when both are unknown.
  const rg = rules.revenueGrowth;
  const rev = input.revenueUsd;
  const gr = input.growthPct;
  if (rev === undefined && gr === undefined) c.push(component("revenue_growth", "Revenue and growth", rg.weight, "unknown", "Revenue and headcount growth unknown"));
  else {
    const parts: string[] = [];
    let frac = 0;
    if (rev !== undefined) {
      if (inRange(rev, rg.revenueIdealUsd)) { frac += 0.5; parts.push(`revenue ~$${fmtNum(rev)} in the ideal range`); }
      else if (inRange(rev, rg.revenueAcceptableUsd)) { frac += 0.25; parts.push(`revenue ~$${fmtNum(rev)} acceptable`); }
      else parts.push(`revenue ~$${fmtNum(rev)} outside range`);
    } else parts.push("revenue unknown");
    if (gr !== undefined) {
      if (gr >= rg.growthStrongPct) { frac += 0.5; parts.push(`headcount growth ${gr}% is strong`); }
      else if (gr >= rg.growthPositivePct) { frac += 0.25; parts.push(`headcount growth ${gr}% is positive`); }
      else parts.push(`headcount growth ${gr}% is flat or falling`);
    } else parts.push("growth unknown");
    const status: ComponentStatus = frac >= 1 ? "met" : frac > 0 ? "partial" : "miss";
    const text = parts.join("; ");
    c.push(component("revenue_growth", "Revenue and growth", rg.weight, status, text.charAt(0).toUpperCase() + text.slice(1), frac));
  }

  // Technology.
  const t = rules.technology;
  const raw = (input.technologies ?? []).map((x) => x.trim()).filter(Boolean);
  const tech = raw.filter((x) => lc(x) !== NO_TOOL_FOUND);
  if (!raw.length) c.push(component("technology", "Technology", t.weight, "unknown", "Tech stack unknown"));
  else if (!tech.length) c.push(component("technology", "Technology", t.weight, t.mode === "lacks" ? "met" : "miss", t.mode === "lacks" ? "No CRM or marketing tool found on the website" : "No target tools found on the website"));
  else if (t.mode === "lacks") {
    const has = tech.filter((x) => matches(x, t.ideal));
    const light = tech.filter((x) => !has.includes(x) && matches(x, t.acceptable));
    if (has.length) c.push(component("technology", "Technology", t.weight, "miss", `Already uses ${has.slice(0, 3).join(", ")}`));
    else if (light.length) c.push(component("technology", "Technology", t.weight, "partial", `Only light tools so far (${light.slice(0, 3).join(", ")})`));
    else c.push(component("technology", "Technology", t.weight, "met", `No tool in the category yet (stack: ${tech.slice(0, 3).join(", ")}${tech.length > 3 ? "…" : ""})`));
  } else {
    const ideal = tech.filter((x) => matches(x, t.ideal));
    const ok = tech.filter((x) => !ideal.includes(x) && matches(x, t.acceptable));
    if (ideal.length) c.push(component("technology", "Technology", t.weight, "met", `Uses ${ideal.slice(0, 3).join(", ")}`));
    else if (ok.length) c.push(component("technology", "Technology", t.weight, "partial", `Uses ${ok.slice(0, 3).join(", ")} (adjacent tools)`));
    else c.push(component("technology", "Technology", t.weight, "miss", `No target tools in ${tech.slice(0, 3).join(", ")}${tech.length > 3 ? "…" : ""}`));
  }

  // Signals: sum of category points × confidence, capped at the weight. Each category counts once (its best signal).
  const s = rules.signals;
  if (input.signals === undefined) c.push(component("signals", "Buying signals", s.weight, "unknown", "Signals not checked yet"));
  else {
    const since = now.getTime() - s.windowDays * 86_400_000;
    const best = new Map<string, { pts: number; title?: string }>();
    for (const sig of input.signals) {
      if ((Date.parse(sig.observedAt) || 0) < since) continue;
      const pts = (s.categoryPoints[sig.category] ?? 0) * sig.confidence;
      if (pts > (best.get(sig.category)?.pts ?? 0)) best.set(sig.category, { pts, title: sig.title });
    }
    const total = Math.min(s.weight, [...best.values()].reduce((a, b) => a + b.pts, 0));
    const cats = [...best.keys()].map((k) => k.replace(/_/g, " "));
    if (!best.size) c.push(component("signals", "Buying signals", s.weight, "miss", `No buying signals in the last ${s.windowDays} days`));
    else c.push(component("signals", "Buying signals", s.weight, total >= s.weight * 0.75 ? "met" : "partial", `Recent ${cats.join(", ")} signal${cats.length > 1 ? "s" : ""}`, total / (s.weight || 1)));
  }

  // Contact coverage: enough reachable people, at least one decision-maker title.
  const cc = rules.contactCoverage;
  if (input.contacts === undefined) c.push(component("contact_coverage", "Contact coverage", cc.weight, "unknown", "Contacts not looked up"));
  else {
    const reachable = input.contacts.filter((p) => p.hasEmail);
    const dm = reachable.filter((p) => p.title && matches(p.title, cc.titleKeywords));
    if (reachable.length >= cc.minContacts && dm.length) c.push(component("contact_coverage", "Contact coverage", cc.weight, "met", `${reachable.length} reachable contacts including ${dm.length} decision-maker${dm.length > 1 ? "s" : ""}`));
    else if (reachable.length) c.push(component("contact_coverage", "Contact coverage", cc.weight, "partial", `${reachable.length} reachable contact${reachable.length > 1 ? "s" : ""}${dm.length ? "" : ", no decision-maker yet"}`));
    else c.push(component("contact_coverage", "Contact coverage", cc.weight, "miss", "No reachable contacts in the CRM"));
  }

  // Hard disqualifiers.
  const dq: string[] = [];
  const d = rules.disqualifiers;
  const hitInd = input.industry ? matches(input.industry, d.industries) : undefined;
  if (hitInd) dq.push(`Excluded industry: ${input.industry}`);
  const hitCountry = input.country ? matches(input.country, d.countries) : undefined;
  if (hitCountry) dq.push(`Excluded country: ${input.country}`);
  if (d.domains.map(lc).includes(lc(input.domain))) dq.push(`Excluded domain: ${input.domain}`);
  if (d.maxEmployees !== undefined && input.employees !== undefined && input.employees > d.maxEmployees) dq.push(`Over ${d.maxEmployees} employees`);

  const totalWeight = c.reduce((a, x) => a + x.weight, 0) || 1;
  const known = c.filter((x) => x.status !== "unknown").reduce((a, x) => a + x.weight, 0);
  const coverage = Math.round((known / totalWeight) * 100) / 100;
  const score = Math.round((c.reduce((a, x) => a + x.points, 0) / totalWeight) * 100);

  let band: IcpBand;
  if (input.suppressed) band = "suppressed";
  else if (dq.length) band = "disqualified";
  else if (coverage < rules.minCoverage) band = "insufficient_data";
  else band = score >= rules.bands.A ? "A" : score >= rules.bands.B ? "B" : score >= rules.bands.C ? "C" : "D";

  const reasons = [
    ...(input.suppressed ? [`Suppressed: ${input.suppressed.reason}`] : []),
    ...dq,
    ...(band === "insufficient_data" ? [`Only ${Math.round(coverage * 100)}% of the score has data; enrich before judging fit`] : []),
    ...c.map((x) => `${x.label}: ${x.reason} (${x.points}/${x.weight})`),
  ];

  return { score, band, coverage, ruleVersion: rules.version, components: c, disqualifiers: dq, reasons, inputHash: icpInputHash(input, rules.version, now, rules.signals.windowDays) };
}

/**
 * Hash of what the score depends on. Signals are reduced to those inside the window so the hash
 * changes when a signal ages out (the score changes then too).
 */
export function icpInputHash(input: IcpInput, ruleVersion: string, now: Date, windowDays: number): string {
  const since = now.getTime() - windowDays * 86_400_000;
  const basis = {
    v: ruleVersion,
    d: lc(input.domain),
    e: input.employees ?? null,
    ...(input.employeesRange ? { er: input.employeesRange } : {}),
    i: lc(input.industry),
    c: lc(input.country),
    r: input.revenueUsd ?? null,
    g: input.growthPct ?? null,
    t: (input.technologies ?? []).map(lc).sort(),
    s: input.signals === undefined ? null : input.signals.filter((x) => (Date.parse(x.observedAt) || 0) >= since).map((x) => `${x.category}:${x.confidence}:${x.observedAt}`).sort(),
    p: input.contacts === undefined ? null : input.contacts.map((x) => `${lc(x.title)}:${x.hasEmail}`).sort(),
    x: input.suppressed?.reason ?? null,
  };
  return createHash("sha256").update(JSON.stringify(basis)).digest("hex").slice(0, 32);
}
