import { describe, expect, it } from "vitest";
import { ENRICH_COLUMNS, STATE_TABS, SheetsClient, StateStore, TwentyClient, activeSignals, inMarket, isSettled, resolveUrl, runBoomerangEnrichment, trustedPatch, type Fetcher, type ProcessDeps } from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";

// Synthetic data only.
const NOW = new Date("2026-12-30T09:00:00.000Z");
const IDS = ENRICH_COLUMNS.filter((c) => c.type === "waterfall").map((c) => c.id);
const cells = (over: Record<string, unknown> = {}) => ({ ...Object.fromEntries(IDS.map((i) => [i, { value: null, status: "error", provider: null }])), ...over });
const cell = (value: string, provider = "deep_scraper") => ({ value, status: "complete", provider });

function boomerangFake() {
  const wbs: Array<{ id: string; name: string; status: string; rows: any[] }> = [];
  const runs: number[][] = [];
  const json = (status: number, b: unknown) => ({ status, text: JSON.stringify(b), headers: {} });
  const http = async (req: any) => {
    const u = new URL(req.url);
    const body = req.body && req.headers["content-type"] === "application/json" ? JSON.parse(req.body) : undefined;
    if (u.pathname === "/auth/token") return json(200, { access_token: "tok" });
    if (u.pathname === "/api/workbooks/" && req.method === "GET") return json(200, { workbooks: wbs.map(({ rows, ...w }) => w) });
    if (u.pathname === "/api/workbooks/") { wbs.push({ id: "wb1", name: body.name, status: "draft", rows: [] }); return json(200, { id: "wb1" }); }
    const wb = wbs[0]!;
    if (u.pathname.endsWith("/rows/ingest")) {
      const ids = body.rows.map((data: any) => { const row_id = wb.rows.length + 1; wb.rows.push({ row_id, data, enrichments: {} }); return row_id; });
      return json(200, { added: ids.length, row_ids: ids });
    }
    if (u.pathname.endsWith("/run")) { runs.push(body.row_ids); wb.status = "running"; return json(200, { status: "started" }); }
    return json(200, { workbook: { name: wb.name }, rows: wb.rows, has_more: false });
  };
  return { http, wbs, runs };
}

function world(news = "<rss></rss>") {
  const emu = createSheetsEmulator();
  for (const [tab, cols] of Object.entries(STATE_TABS)) emu.seed("s1", tab, [...cols]);
  const tw = createTwentyFake();
  const deps: ProcessDeps = {
    store: new StateStore(new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http }), "s1"),
    twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http }), twentyPublicUrl: "https://x3.example.test", twentyCustomFields: true,
  };
  const add = (name: string, over: Record<string, unknown> = {}) =>
    deps.twenty.createCompany({ name, domain: `${name.toLowerCase()}.example`, extra: { prodtusHqCountry: "India", prodtusMarket: "CURRENT_TARGET", ...over } });
  const b = boomerangFake();
  const fetcher: Fetcher = async (u) => ({ status: 200, text: u.includes("news.google") ? news : `<html>${"x".repeat(300)}js.hs-scripts.com</html>` });
  const run = (over: Record<string, unknown> = {}) => runBoomerangEnrichment(deps, { baseUrl: "http://b.test", username: "u", password: "p", http: b.http as any }, { now: () => NOW, fetcher, ...over });
  return { tw, deps, add, b, run };
}

describe("boomerang enrichment", () => {
  it("adds only current-market companies, runs them, then fills empty X3 fields once", async () => {
    const w = world();
    const a = await w.add("Acme");
    await w.add("Later", { prodtusMarket: "LATER_MARKET" });
    const first = await w.run();
    expect(first).toMatchObject({ in_market: 1, rows_added: 1, rows_started: 1, written: 0 });
    expect(w.b.runs).toEqual([[1]]);

    // Still running: nothing is started twice and nothing is written.
    expect(await w.run()).toMatchObject({ rows_added: 0, rows_started: 0, written: 0 });

    const wb = w.b.wbs[0]!;
    wb.status = "completed";
    wb.rows[0].enrichments = cells({
      about: cell("Acme builds planning software for regional freight teams."),
      company_linkedin: cell("https://in.linkedin.com/company/acme-freight/about", "website_scraper"),
    });
    const done = await w.run();
    expect(done).toMatchObject({ written: 1, failed: 0, still_due: 0 });
    const rec = w.tw.companies.get(a.id);
    expect(rec.linkedinLink.primaryLinkUrl).toBe("https://www.linkedin.com/company/acme-freight");
    expect(rec.prodtusTechnologies).toBe("HubSpot");
    expect(rec.prodtusLastEnrichedAt).toBe(NOW.toISOString());
    expect(await w.run()).toMatchObject({ written: 0, rows_started: 0 });
  });

  it("holds funding news for review, and never files a dismissed headline again", async () => {
    const rss = "<rss><channel><item><title>Acme raises $5 million seed round - Example News</title><link>https://news.example/1</link><pubDate>Mon, 28 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>";
    const enrich = async (over: Record<string, unknown> = {}) => {
      const w = world(rss);
      const a = await w.add("Acme");
      await w.run(over);
      w.b.wbs[0]!.status = "completed";
      w.b.wbs[0]!.rows[0].enrichments = cells();
      expect(await w.run(over)).toMatchObject({ written: 1, funding_news_found: 1 });
      return { w, a, rows: await w.deps.store.all("signals") };
    };
    const held = await enrich();
    expect(held.rows.map((r) => r.status)).toEqual(["possible_duplicate"]);
    expect(activeSignals(held.rows, held.a.id, NOW)).toEqual([]);

    await held.w.deps.store.update("signals", Number(held.rows[0]!._row), { status: "dismissed" });
    const later = new Date(NOW.getTime() + 8 * 86_400_000);
    expect(await held.w.run({ now: () => later })).toMatchObject({ written: 1, funding_news_found: 1 });
    expect((await held.w.deps.store.all("signals")).map((r) => r.status)).toEqual(["dismissed"]);

    const open = await enrich({ holdFundingNews: false });
    expect(open.rows.map((r) => r.status)).toEqual(["new"]);
  });

  it("never replaces a value and never trusts guesses", () => {
    const row = { row_id: 1, data: {}, enrichments: cells({
      about: cell("Default page"), company_linkedin: cell("https://www.linkedin.com/company/namesake", "social_finder"), open_roles: cell("{\"open_roles\": 47}", "ats_hiring"),
    }) };
    expect(trustedPatch(row, { id: "1" })).toEqual({});
    const good = { row_id: 1, data: {}, enrichments: cells({ about: cell("A".repeat(60)), company_linkedin: cell("https://www.linkedin.com/company/acme") }) };
    expect(trustedPatch(good, { id: "1", prodtusDescription: "Kept", linkedinLink: { primaryLinkUrl: "https://www.linkedin.com/company/kept" } })).toEqual({});
  });

  it("resolves redirects without the URL global", () => {
    expect(resolveUrl("https://www.acme.example/x", "https://acme.example/")).toBe("https://www.acme.example/x");
    expect(resolveUrl("/en", "https://acme.example/a?b=1")).toBe("https://acme.example/en");
    expect(resolveUrl("//cdn.example/", "https://acme.example")).toBe("https://cdn.example/");
    expect(resolveUrl("home.html", "https://acme.example/a/b")).toBe("https://acme.example/a/home.html");
  });

  it("knows when a row is finished and which records are in the market", () => {
    expect(isSettled({ row_id: 1, data: {}, enrichments: {} })).toBe(false);
    expect(isSettled({ row_id: 1, data: {}, enrichments: cells({ tech: { status: "running" } }) })).toBe(false);
    expect(isSettled({ row_id: 1, data: {}, enrichments: cells() })).toBe(true);
    const m = ["CURRENT_TARGET"];
    expect(inMarket({ id: "1", prodtusHqCountry: "United States" }, m)).toBe(false);
    expect(inMarket({ id: "1", prodtusHqCountry: "India" }, m)).toBe(true);
    expect(inMarket({ id: "1", prodtusMarket: "LATER_MARKET", prodtusHqCountry: "India" }, m)).toBe(false);
    expect(inMarket({ id: "1", prodtusMarket: "LATER_MARKET" }, [...m, "LATER_MARKET"])).toBe(true);
    expect(inMarket({ id: "1", prodtusMarket: "CURRENT_TARGET", prodtusProspectStage: "NOT_A_FIT" }, m)).toBe(false);
  });
});
