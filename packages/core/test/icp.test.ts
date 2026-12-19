import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ICP_RULES,
  ICP_RULES_V1,
  ICP_RULES_V2,
  OpenGtmClient,
  STATE_TABS,
  SheetsClient,
  StateStore,
  TwentyClient,
  canonicalUrl,
  dedupeSignals,
  extractSignals,
  icpRulesFrom,
  parseMoney,
  parsePercent,
  scoreCompanies,
  scoreIcp,
  syncOpenGtm,
  titleSimilarity,
  workbenchAction,
  workbenchView,
  type IcpInput,
  type ProcessDeps,
} from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";
// @ts-expect-error plain JS test support
import { createOpenGtmFake } from "./support/opengtm-fake.mjs";

const NOW = new Date("2026-12-18T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

// Synthetic fixtures (spec §9.3): high fit, low fit, missing data, conflicting, disqualified.
const highFit: IcpInput = {
  domain: "heliogrid.example",
  employees: 120,
  industry: "Computer Software",
  country: "United Kingdom",
  revenueUsd: 15_000_000,
  growthPct: 32,
  technologies: ["HubSpot", "Slack"],
  signals: [
    { category: "funding", observedAt: daysAgo(10), confidence: 0.9 },
    { category: "hiring", observedAt: daysAgo(5), confidence: 0.8 },
    { category: "intent", observedAt: daysAgo(3), confidence: 0.7 },
  ],
  contacts: [{ title: "VP Sales", hasEmail: true }, { title: "Engineer", hasEmail: true }],
};

describe("ICP scoring", () => {
  it("high fit scores A with a reason for every component", () => {
    const r = scoreIcp(highFit, ICP_RULES_V1, NOW);
    expect(r.band).toBe("A");
    expect(r.score).toBeGreaterThanOrEqual(90);
    expect(r.coverage).toBe(1);
    expect(r.components).toHaveLength(7);
    expect(r.components.every((c) => c.reason.length > 5)).toBe(true);
    expect(r.reasons.join("\n")).toMatch(/Company size: 120 employees is inside the ideal 20-500 \(25\/25\)/);
  });

  it("low fit scores D, still explained", () => {
    const r = scoreIcp({ domain: "x.example", employees: 3, industry: "Restaurants", country: "Brazil", revenueUsd: 100_000, growthPct: -10, technologies: ["Wix"], signals: [], contacts: [] }, ICP_RULES_V1, NOW);
    expect(r.band).toBe("D");
    expect(r.score).toBe(0);
    expect(r.components.every((c) => c.status === "miss")).toBe(true);
  });

  it("missing data is unknown, not zero, and low coverage is insufficient_data rather than a bad letter", () => {
    const r = scoreIcp({ domain: "x.example", employees: 100, industry: "SaaS" }, ICP_RULES_V1, NOW);
    expect(r.components.filter((c) => c.status === "unknown").map((c) => c.key)).toEqual(["geography", "revenue_growth", "technology", "signals", "contact_coverage"]);
    expect(r.coverage).toBe(0.4);
    expect(r.band).toBe("insufficient_data");
    expect(r.reasons[0]).toMatch(/Only 40% of the score has data/);
  });

  it("conflicting evidence lands in the middle with both sides in the reasons", () => {
    const r = scoreIcp({ ...highFit, employees: 1500, industry: "Retail", signals: [], growthPct: -5 }, ICP_RULES_V1, NOW);
    expect(["C", "D"]).toContain(r.band);
    const text = r.reasons.join("\n");
    expect(text).toMatch(/1500 employees is outside the ideal 20-500 but acceptable/);
    expect(text).toMatch(/Uses HubSpot/);
    expect(text).toMatch(/flat or falling/);
  });

  it("disqualifiers are separate from the score; suppression overrides everything", () => {
    const dq = scoreIcp({ ...highFit, industry: "Government Administration" }, ICP_RULES_V1, NOW);
    expect(dq.band).toBe("disqualified");
    expect(dq.score).toBeGreaterThan(50); // the score still shows
    expect(dq.disqualifiers).toEqual(["Excluded industry: Government Administration"]);
    const sup = scoreIcp({ ...highFit, industry: "Government Administration", suppressed: { reason: "asked not to be contacted" } }, ICP_RULES_V1, NOW);
    expect(sup.band).toBe("suppressed");
    expect(sup.reasons[0]).toBe("Suppressed: asked not to be contacted");
  });

  it("matches whole words only (\"us\" is not \"Russia\") and ignores signals outside the window", () => {
    expect(scoreIcp({ ...highFit, country: "Russia" }, ICP_RULES_V1, NOW).components.find((c) => c.key === "geography")!.status).toBe("miss");
    const old = scoreIcp({ ...highFit, signals: [{ category: "funding", observedAt: daysAgo(200), confidence: 1 }] }, ICP_RULES_V1, NOW);
    expect(old.components.find((c) => c.key === "signals")).toMatchObject({ status: "miss", points: 0 });
  });

  it("the input hash changes with inputs, rule version and signals ageing out, and nothing else", () => {
    const a = scoreIcp(highFit, ICP_RULES_V1, NOW).inputHash;
    expect(scoreIcp({ ...highFit }, ICP_RULES_V1, NOW).inputHash).toBe(a);
    expect(scoreIcp({ ...highFit, employees: 121 }, ICP_RULES_V1, NOW).inputHash).not.toBe(a);
    expect(scoreIcp(highFit, { ...ICP_RULES_V1, version: "icp-v2" }, NOW).inputHash).not.toBe(a);
    expect(scoreIcp(highFit, ICP_RULES_V1, new Date(NOW.getTime() + 85 * 86_400_000)).inputHash).not.toBe(a);
  });

  it("rules can be replaced with validated JSON; bad JSON is an error, not a silent fallback", () => {
    expect(icpRulesFrom(undefined)).toBe(DEFAULT_ICP_RULES);
    expect(icpRulesFrom("  ")).toBe(ICP_RULES_V2);
    expect(icpRulesFrom(JSON.stringify({ ...ICP_RULES_V1, version: "custom-1" })).version).toBe("custom-1");
    expect(() => icpRulesFrom(JSON.stringify({ ...ICP_RULES_V1, bands: { A: 1 } }))).toThrow(/ICP_RULES_JSON is invalid/);
    expect(() => icpRulesFrom(JSON.stringify({ ...ICP_RULES_V1, extra: 1 }))).toThrow(/invalid/);
  });

  describe("owner ICP (icp-v2)", () => {
    // Synthetic: a 22-person B2B SaaS in Dubai, funded 2 months ago, no CRM yet, CEO reachable.
    const fit: IcpInput = {
      domain: "ledgerly.example",
      employees: 22,
      industry: "B2B SaaS",
      country: "United Arab Emirates",
      revenueUsd: 1_200_000,
      growthPct: 30,
      technologies: ["Google Workspace", "Slack", "Stripe"],
      signals: [{ category: "funding", observedAt: daysAgo(60), confidence: 1 }, { category: "leadership_change", observedAt: daysAgo(20), confidence: 0.8 }],
      contacts: [{ title: "Co-Founder & CEO", hasEmail: true }],
    };

    it("scores a funded 10-30 person SaaS in the UAE with no GTM tool as A", () => {
      const r = scoreIcp(fit, ICP_RULES_V2, NOW);
      expect(r.band).toBe("A");
      expect(r.ruleVersion).toBe("icp-v2");
      expect(r.reasons.join("\n")).toMatch(/Technology: No tool in the category yet/);
      expect(r.reasons.join("\n")).toMatch(/Geography: Based in United Arab Emirates, a core market/);
      expect(scoreIcp({ ...fit, country: "India" }, ICP_RULES_V2, NOW).band).toBe("A");
    });

    it("treats an existing CRM as a miss and starter tools as partial (Prodtus is tool-neutral)", () => {
      const tech = (t: string[]) => scoreIcp({ ...fit, technologies: t }, ICP_RULES_V2, NOW).components.find((c) => c.key === "technology")!;
      expect(tech(["HubSpot", "Slack"])).toMatchObject({ status: "miss", reason: "Already uses HubSpot" });
      expect(tech(["Mailchimp"]).status).toBe("partial");
      expect(tech([]).status).toBe("unknown");
    });

    it("drops the UK and other markets, and sizes outside 5-50 staff", () => {
      const r = scoreIcp({ ...fit, country: "United Kingdom" }, ICP_RULES_V2, NOW);
      expect(r.components.find((c) => c.key === "geography")!.status).toBe("miss");
      expect(scoreIcp({ ...fit, employees: 40 }, ICP_RULES_V2, NOW).components.find((c) => c.key === "firmographic")!.status).toBe("partial");
      expect(scoreIcp({ ...fit, employees: 120 }, ICP_RULES_V2, NOW).components.find((c) => c.key === "firmographic")!.status).toBe("miss");
      expect(scoreIcp({ ...fit, employees: 400 }, ICP_RULES_V2, NOW).band).toBe("disqualified");
    });

    it("counts a funding round from the last six months and the owner's decision-maker titles", () => {
      const sig = (days: number) => scoreIcp({ ...fit, signals: [{ category: "funding", observedAt: daysAgo(days), confidence: 1 }] }, ICP_RULES_V2, NOW).components.find((c) => c.key === "signals")!;
      expect(sig(150).status).toBe("met");
      expect(sig(200).status).toBe("miss");
      const cov = (title: string) => scoreIcp({ ...fit, contacts: [{ title, hasEmail: true }] }, ICP_RULES_V2, NOW).components.find((c) => c.key === "contact_coverage")!.status;
      for (const t of ["CTO", "Chief Product Officer", "Head of IT", "Head of Business Development", "VP Engineering", "Director of Operations"]) expect(cov(t)).toBe("met");
      expect(cov("Account Executive")).toBe("partial");
    });
  });

  it("parses money and percentages without guessing", () => {
    expect(parseMoney("$12.5M")).toBe(12_500_000);
    expect(parseMoney("1,200,000")).toBe(1_200_000);
    expect(parseMoney("800k")).toBe(800_000);
    expect(parseMoney("about 5 million")).toBeUndefined();
    expect(parsePercent("15%")).toBe(15);
    expect(parsePercent("-3.5")).toBe(-3.5);
    expect(parsePercent("fast")).toBeUndefined();
  });
});

describe("signals", () => {
  it("extracts typed signals from category columns, siblings, objects and a JSON list", () => {
    const s = extractSignals({
      data: { Company: "Acme", Funding: "Series B, $20M", funding_url: "https://www.news.example/acme-b?utm=x", funding_date: "2026-12-01", hiring: "no" },
      enrichments: {
        recent_news: { value: "Acme opens Berlin office", url: "https://acme.example/blog/berlin/", confidence: "high" },
        signals: JSON.stringify([{ category: "leadership_change", title: "New CRO", date: "2026-12-10", confidence: 80 }]),
        signal_intent: "Researching CRM migration",
      },
    }, NOW);
    expect(s).toHaveLength(4);
    expect(s.find((x) => x.category === "funding")).toMatchObject({ title: "Series B, $20M", url: "https://news.example/acme-b", observedAt: "2026-12-01T00:00:00.000Z", confidence: 0.7 });
    expect(s.find((x) => x.category === "news")).toMatchObject({ url: "https://acme.example/blog/berlin", confidence: 0.9, observedAt: NOW.toISOString() });
    expect(s.find((x) => x.category === "leadership_change")).toMatchObject({ title: "New CRO", confidence: 0.8 });
    expect(s.find((x) => x.category === "intent")).toBeTruthy();
  });

  it("drops non-http URLs and clamps future dates to now", () => {
    expect(canonicalUrl("javascript:alert(1)")).toBeUndefined();
    const [s] = extractSignals({ data: { funding: "Seed", funding_date: "2030-01-01" } }, NOW);
    expect(s!.observedAt).toBe(NOW.toISOString());
  });

  it("skips exact duplicates in the window, flags near duplicates, keeps distinct ones", () => {
    const existing = [{ _row: "2", signal_id: "s1", dedupe_key: "", domain: "acme.example", category: "funding", title: "Acme raises $20M Series B", source_url: "https://a.example/1", observed_at: daysAgo(3), status: "new" }] as any;
    const first = dedupeSignals("acme.example", [{ category: "funding", title: "Acme raises $20M Series B", url: "https://a.example/1", observedAt: daysAgo(3), confidence: 0.7 }], [], 30)[0]!;
    existing[0].dedupe_key = first.dedupeKey;
    const out = dedupeSignals("https://www.acme.example", [
      { category: "funding", title: "Acme raises $20M Series B", url: "https://a.example/1", observedAt: daysAgo(1), confidence: 0.7 },
      { category: "funding", title: "Acme raises $20M in Series B round", url: "https://b.example/2", observedAt: daysAgo(2), confidence: 0.7 },
      { category: "hiring", title: "12 open sales roles", observedAt: daysAgo(1), confidence: 0.7 },
      { category: "funding", title: "Acme raises $20M Series B", url: "https://a.example/1", observedAt: daysAgo(80), confidence: 0.7 },
    ], existing, 30);
    expect(out.map((d) => d.action)).toEqual(["duplicate", "possible_duplicate", "new", "new"]);
    expect(out[1]!.similarTo).toBe("s1");
    expect(titleSimilarity("a b c", "x y z")).toBe(0);
  });
});

function world(rows: any[]) {
  const emu = createSheetsEmulator();
  for (const [tab, cols] of Object.entries(STATE_TABS)) emu.seed("S", tab, [...cols]);
  const tw = createTwentyFake();
  const og = createOpenGtmFake({ workbooks: { wb: { name: "Approved", rows } } });
  const sheets = new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http });
  const deps: ProcessDeps = {
    store: new StateStore(sheets, "S"),
    twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http }),
    twentyPublicUrl: "https://crm.prodtus.test",
    twentyCustomFields: true,
  };
  const client = new OpenGtmClient({ baseUrl: "http://og.test", username: "svc", password: "pw", http: og.http });
  const sync = () => syncOpenGtm(deps, client, [{ workbookId: "wb" }], { now: () => NOW });
  return { emu, tw, og, deps, sync };
}
const ogRow = (row_id: number, data: Record<string, unknown>) => ({ row_id, lead_id: null, data, enrichments: {} });
const helio = {
  company: "Heliogrid", website: "heliogrid.example", work_email: "ana@heliogrid.example", full_name: "Ana Test", title: "VP Sales",
  industry: "Software", employees: "120", country: "United Kingdom", technologies: "HubSpot, Slack", annual_revenue: "$15M", headcount_growth: "32%",
  funding: "Series B, $20M", funding_url: "https://news.example/helio-b", funding_date: "2026-12-10",
};

describe("ICP and signals end to end (fakes)", () => {
  it("OpenGTM sync fills ICP inputs and stores signals once; scoring writes the CRM and is idempotent", async () => {
    const w = world([ogRow(1, helio)]);
    const r1 = await w.sync();
    expect(r1[0]).toMatchObject({ action: "processed", status: "succeeded", signalsAdded: 1 });
    const company = [...w.tw.companies.values()][0];
    expect(company).toMatchObject({ prodtusHqCountry: "United Kingdom", prodtusTechnologies: "HubSpot, Slack", prodtusAnnualRevenueUsd: 15_000_000, prodtusHeadcountGrowthPct: 32 });
    const r2 = await w.sync();
    expect(r2[0]).toMatchObject({ action: "already_synced", signalsAdded: 0 });
    expect(w.emu.rows("S", "signals")).toHaveLength(1);

    const s1 = await scoreCompanies(w.deps, ICP_RULES_V1, { now: NOW });
    expect(s1).toHaveLength(1);
    expect(s1[0]).toMatchObject({ action: "scored", band: "A" });
    expect(company.prodtusIcpBand).toBe("A");
    expect(company.prodtusIcpReasons).toMatch(/Buying signals: Recent funding signal/);
    expect(w.emu.rows("S", "icp_scores")).toHaveLength(1);

    const s2 = await scoreCompanies(w.deps, ICP_RULES_V1, { now: NOW });
    expect(s2[0]!.action).toBe("unchanged");
    expect(w.emu.rows("S", "icp_scores")).toHaveLength(1);

    // Someone overwrote the score in Twenty: the next run puts it back without a new score row.
    company.prodtusIcpScore = 1;
    const s3 = await scoreCompanies(w.deps, ICP_RULES_V1, { now: NOW });
    expect(s3[0]!.action).toBe("crm_repaired");
    expect(w.emu.rows("S", "icp_scores")).toHaveLength(1);

    const o: any = await workbenchView(w.deps, { view: "overview" }, { now: NOW });
    expect(o.kpis.find((k: any) => k.id === "icp")).toMatchObject({ value: 1, available: true });
    const acct: any = await workbenchView(w.deps, { view: "account", params: { id: company.id } }, { now: NOW });
    expect(acct.icp).toMatchObject({ band: "A", ruleVersion: "icp-v1", coverage: 1 });
    expect(acct.icp.components).toHaveLength(7);
  });

  it("a domain suppression makes the band suppressed; a CRM write that does not stick is a failure", async () => {
    const w = world([ogRow(1, helio)]);
    await w.sync();
    await w.deps.store.append("suppression", { suppression_id: "x", kind: "domain", value: "https://www.heliogrid.example", reason: "Asked not to be contacted", status: "active" });
    const [r] = await scoreCompanies(w.deps, ICP_RULES_V1, { now: NOW });
    expect(r).toMatchObject({ action: "scored", band: "suppressed" });

    const w2 = world([ogRow(1, helio)]);
    await w2.sync();
    const c = [...w2.tw.companies.values()][0];
    const orig = w2.tw.http;
    w2.deps.twenty = new TwentyClient({
      baseUrl: "http://twenty.test", apiKey: "k",
      http: async (req: any) => (req.method === "PATCH" ? { status: 200, text: JSON.stringify({ data: { updateCompany: c } }), headers: {} } : orig(req)),
    });
    const [f] = await scoreCompanies(w2.deps, ICP_RULES_V1, { now: NOW });
    expect(f).toMatchObject({ action: "failed", error: "CRM did not keep the ICP score" });
  });

  it("workbench: rescore an account, keep or dismiss a possible duplicate signal, idempotent on request_id", async () => {
    const w = world([ogRow(1, helio)]);
    await w.sync();
    const company = [...w.tw.companies.values()][0];
    const act = (action: string, entity_ref: string, payload = {}, request_id = randomUUID()) =>
      workbenchAction(w.deps, { request_id, actor: "ops@example.com", action, entity_ref, payload }, { now: () => NOW, icpRules: ICP_RULES_V1 });
    const rid = randomUUID();
    const a = await act("icp.rescore", company.id, {}, rid);
    expect(a).toMatchObject({ ok: true, status: "done" });
    expect(a.message).toMatch(/^Scored \d+ \(A\)\.$/);
    expect((await act("icp.rescore", company.id, {}, rid)).status).toBe("duplicate");
    expect((await act("icp.rescore", company.id)).message).toMatch(/^Score unchanged/);

    await w.deps.store.append("signals", { signal_id: "dup1", company_id: company.id, domain: "heliogrid.example", category: "funding", title: "Heliogrid raises", observed_at: daysAgo(1), status: "possible_duplicate" });
    const sv: any = await workbenchView(w.deps, { view: "signals" }, { now: NOW });
    expect(sv.possibleDuplicates).toBe(1);
    expect((await act("signal.review", "dup1", { decision: "maybe" })).status).toBe("rejected");
    expect(await act("signal.review", "dup1", { decision: "keep" })).toMatchObject({ ok: true, status: "done" });
    expect(w.emu.rows("S", "signals").find((r: any) => r.signal_id === "dup1").status).toBe("confirmed");
    expect(await act("signal.review", "dup1", { decision: "dismiss" })).toMatchObject({ ok: true });
    expect((await act("signal.review", "dup1", { decision: "dismiss" })).status).toBe("rejected");
  });
});
