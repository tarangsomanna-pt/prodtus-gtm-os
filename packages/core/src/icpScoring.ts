import { randomUUID } from "node:crypto";
import { type IcpInput, type IcpResult, type IcpRules, scoreIcp } from "./icp";
import { normaliseDomain, normaliseEmail } from "./identity";
import type { ProcessDeps } from "./intake";
import type { Row } from "./sheets";
import { activeSignals } from "./signals";
import { parseEmployeesRange } from "./webEnrich";
import type { TwentyCompany, TwentyPerson } from "./twenty";

export const ICP_WORKFLOW_KEY = "icp_scoring_v1";

const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function companyDomain(c: TwentyCompany): string {
  return normaliseDomain(c.domainName?.primaryLinkUrl) ?? "";
}

/** Active suppression for a company domain or any of the given emails. */
export function suppressionFor(rows: Row[], domain: string, emails: string[] = []): Row | undefined {
  const d = normaliseDomain(domain);
  const es = new Set(emails.map((e) => normaliseEmail(e)).filter(Boolean));
  return rows.find((r) => r.status === "active" && ((r.kind === "domain" && d && normaliseDomain(r.value) === d) || (r.kind === "email" && es.has(normaliseEmail(r.value)))));
}

/**
 * ICP input from what the CRM knows. Signals count as "checked" once the company came through
 * OpenGTM or has any stored signal; otherwise the signals component is unknown, not zero.
 */
export function icpInputFor(c: TwentyCompany, people: TwentyPerson[], signalRows: Row[], suppressionRows: Row[], now: Date): IcpInput {
  const domain = companyDomain(c);
  const address = (c.address ?? {}) as { addressCountry?: string };
  const tech = str(c.prodtusTechnologies);
  const mine = signalRows.filter((r) => r.company_id === c.id);
  const checked = c.prodtusSource === "opengtm" || Boolean(c.prodtusLastEnrichedAt) || mine.length > 0;
  const sup = suppressionFor(suppressionRows, domain);
  return {
    domain,
    employees: num(c.employees),
    employeesRange: parseEmployeesRange(c.prodtusEmployeesRange),
    industry: str(c.industry),
    country: str(address.addressCountry) ?? str(c.prodtusHqCountry),
    revenueUsd: num(c.prodtusAnnualRevenueUsd),
    growthPct: num(c.prodtusHeadcountGrowthPct),
    technologies: tech ? tech.split(/[,;|\n]/).map((x) => x.trim()).filter(Boolean) : undefined,
    signals: checked ? activeSignals(signalRows, c.id, now).map((r) => ({ category: r.category ?? "other", observedAt: r.observed_at ?? "", confidence: Number(r.confidence) || 0, title: r.title })) : undefined,
    contacts: people.map((p) => ({ title: str(p.jobTitle), hasEmail: Boolean(normaliseEmail(p.emails?.primaryEmail)) })),
    suppressed: sup ? { reason: sup.reason || `${sup.kind} on the do-not-contact list` } : undefined,
  };
}

/** Latest icp_scores row per company (rows are append-only; the last one wins). */
export function latestScores(rows: Row[]): Map<string, Row> {
  const m = new Map<string, Row>();
  for (const r of rows) if (r.company_id) m.set(r.company_id, r);
  return m;
}

export type IcpCompanyResult = {
  companyId: string;
  domain: string;
  action: "scored" | "unchanged" | "crm_repaired" | "failed" | "skipped_no_domain";
  score?: number;
  band?: string;
  error?: string;
};

const crmMatches = (c: TwentyCompany, r: IcpResult) => num(c.prodtusIcpScore) === r.score && c.prodtusIcpBand === r.band && c.prodtusIcpRuleVersion === r.ruleVersion;

/**
 * Scores companies and stores the result. Idempotent on (company, input hash):
 * - same hash as the latest stored score and the CRM agrees → unchanged, no writes;
 * - same hash but the CRM disagrees (an earlier write failed, or someone edited it) → CRM rewritten;
 * - new hash → icp_scores row appended, then the CRM written.
 * A CRM write counts only after a re-read shows the new values.
 */
export async function scoreCompanies(
  deps: ProcessDeps,
  rules: IcpRules,
  ctx: { now?: Date; companyIds?: string[]; maxCompanies?: number; correlationId?: string },
): Promise<IcpCompanyResult[]> {
  const now = ctx.now ?? new Date();
  const correlationId = ctx.correlationId ?? randomUUID();
  const tabs = await deps.store.tabs(["signals", "icp_scores", "suppression"] as const);
  const latest = latestScores(tabs.icp_scores);

  let companies: TwentyCompany[];
  let peopleBy: Map<string, TwentyPerson[]>;
  if (ctx.companyIds?.length) {
    companies = [];
    peopleBy = new Map();
    for (const id of ctx.companyIds) {
      const c = await deps.twenty.getCompany(id);
      if (!c || c.deletedAt) continue;
      companies.push(c);
      peopleBy.set(id, await deps.twenty.listPeopleByCompany(id));
    }
  } else {
    companies = (await deps.twenty.listAllCompanies()).filter((c) => !c.deletedAt).slice(0, ctx.maxCompanies ?? 500);
    peopleBy = new Map();
    for (const p of await deps.twenty.listAllPeople()) {
      if (!p.companyId || p.deletedAt) continue;
      const list = peopleBy.get(p.companyId) ?? [];
      list.push(p);
      peopleBy.set(p.companyId, list);
    }
  }

  const out: IcpCompanyResult[] = [];
  for (const c of companies) {
    const domain = companyDomain(c);
    if (!domain) {
      out.push({ companyId: c.id, domain: "", action: "skipped_no_domain" });
      continue;
    }
    const people = peopleBy.get(c.id) ?? [];
    const input = icpInputFor(c, people, tabs.signals, tabs.suppression, now);
    // Person-level suppression also suppresses the account view, so nobody drafts to it by accident.
    if (!input.suppressed && people.length && people.every((p) => suppressionFor(tabs.suppression, "", [p.emails?.primaryEmail ?? ""]))) {
      input.suppressed = { reason: "every contact is on the do-not-contact list" };
    }
    const result = scoreIcp(input, rules, now);
    const prev = latest.get(c.id);
    const sameInput = prev?.input_hash === result.inputHash;
    if (sameInput && (!deps.twentyCustomFields || crmMatches(c, result))) {
      out.push({ companyId: c.id, domain, action: "unchanged", score: result.score, band: result.band });
      continue;
    }
    try {
      if (!sameInput) {
        await deps.store.append("icp_scores", {
          company_id: c.id, domain, score: result.score, band: result.band, rule_version: result.ruleVersion,
          disqualified: result.disqualifiers.length ? "true" : "false",
          reasons: JSON.stringify({ reasons: result.reasons, coverage: result.coverage, components: result.components.map((x) => ({ k: x.key, s: x.status, p: x.points, w: x.weight })) }),
          input_hash: result.inputHash, scored_at: now.toISOString(), correlation_id: correlationId,
        });
      }
      if (deps.twentyCustomFields) {
        await deps.twenty.updateCompany(c.id, {
          prodtusIcpScore: result.score, prodtusIcpBand: result.band, prodtusIcpRuleVersion: result.ruleVersion,
          prodtusIcpReasons: result.reasons.join("\n").slice(0, 4000), prodtusIcpScoredAt: now.toISOString(),
        });
        const check = await deps.twenty.getCompany(c.id);
        if (!check || !crmMatches(check, result)) throw new Error("CRM did not keep the ICP score");
      }
      out.push({ companyId: c.id, domain, action: sameInput ? "crm_repaired" : "scored", score: result.score, band: result.band });
    } catch (e) {
      out.push({ companyId: c.id, domain, action: "failed", error: (e as Error).message.slice(0, 200) });
    }
  }
  return out;
}

/** Reads icp_scores.reasons, which holds JSON written by scoreCompanies. */
export function parseIcpReasons(raw: string | undefined): { reasons: string[]; coverage?: number; components: Array<{ k: string; s: string; p: number; w: number }> } {
  try {
    const j = JSON.parse(raw ?? "");
    if (Array.isArray(j)) return { reasons: j.map(String), components: [] };
    return { reasons: (j.reasons ?? []).map(String), coverage: typeof j.coverage === "number" ? j.coverage : undefined, components: Array.isArray(j.components) ? j.components : [] };
  } catch {
    return { reasons: raw ? [raw] : [], components: [] };
  }
}
