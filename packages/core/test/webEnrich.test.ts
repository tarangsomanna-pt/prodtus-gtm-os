import { describe, expect, it } from "vitest";
import {
  ICP_RULES_V2, NO_TOOL_FOUND, isFundingHeadline, STATE_TABS, SheetsClient, StateStore, TwentyClient, coreName, detectTechnologies,
  fundingFromNews, parseEmployeesRange, parseRss, scoreIcp, webEnrichCompany, type Fetcher, type ProcessDeps,
} from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";

// Synthetic data only.
const NOW = new Date("2026-12-19T09:00:00.000Z");
const STATE_ID = "state-1";

function world() {
  const emu = createSheetsEmulator();
  for (const [tab, cols] of Object.entries(STATE_TABS)) emu.seed(STATE_ID, tab, [...cols]);
  const tw = createTwentyFake();
  const deps: ProcessDeps = {
    store: new StateStore(new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http }), STATE_ID),
    twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http }),
    twentyPublicUrl: "https://x3.example.test",
    twentyCustomFields: true,
  };
  return { emu, tw, deps };
}

const rss = (items: Array<{ title: string; date: string }>) =>
  `<rss><channel>${items.map((i) => `<item><title><![CDATA[${i.title}]]></title><link>https://news.example/${encodeURIComponent(i.title)}</link><pubDate>${i.date}</pubDate></item>`).join("")}</channel></rss>`;

describe("web enrichment helpers", () => {
  it("detects CRM and marketing scripts", () => {
    expect(detectTechnologies('<script src="//js.hs-scripts.com/123.js"></script><script src="https://widget.intercom.io/w/x"></script>')).toEqual(["HubSpot", "Intercom"]);
    expect(detectTechnologies("<html><body>plain site</body></html>")).toEqual([]);
  });

  it("parses headcount bands without inventing a number", () => {
    expect(parseEmployeesRange("10-30 (Apollo band)")).toEqual([10, 30]);
    expect(parseEmployeesRange("11 to 50")).toEqual([11, 50]);
    expect(parseEmployeesRange("about 20")).toBeUndefined();
  });

  it("rejects headlines where the name is a common word or another company", () => {
    expect(isFundingHeadline("Northwind raises $2M seed round", "Northwind")).toBe(true);
    expect(isFundingHeadline("AI platform Northwind Labs bags Rs 16 Cr in pre-seed round", "Northwind Labs")).toBe(true);
    expect(isFundingHeadline("Northwind Energy secures $600 million for solar project", "Northwind")).toBe(false);
    expect(isFundingHeadline("Third Northwind Partners raises $750 million fund", "Northwind")).toBe(false);
    expect(isFundingHeadline("Northwind raises alarm over fake ads", "Northwind")).toBe(false);
    expect(isFundingHeadline("Northwind raises the alarm over a fake investment advert", "Northwind")).toBe(false);
    expect(isFundingHeadline("Northwind closes funding for 1 GW solar project", "Northwind")).toBe(false);
    expect(isFundingHeadline("Northwind secures central bank approval", "Northwind")).toBe(false);
    expect(isFundingHeadline("Fans raised money with a northwind kite", "Northwind")).toBe(false);
  });

  it("matches funding headlines on the distinctive name, inside the window", () => {
    expect(coreName("Northwind Technologies Pvt Ltd")).toBe("northwind");
    const items = parseRss(rss([
      { title: "Northwind raises $2M seed round led by Example Ventures", date: "Mon, 02 Nov 2026 10:00:00 GMT" },
      { title: "Northwinder Inc raises Series A", date: "Mon, 02 Nov 2026 10:00:00 GMT" },
      { title: "Northwind bags funding", date: "Mon, 01 Jan 2024 10:00:00 GMT" },
    ]));
    const sig = fundingFromNews(items, "Northwind Technologies Pvt Ltd", NOW);
    expect(sig).toMatchObject({ category: "funding", confidence: 0.6, observedAt: "2026-11-02T10:00:00.000Z" });
    expect(sig?.title).toMatch(/^Seed round: Northwind raises/);
    expect(fundingFromNews(parseRss(rss([{ title: "Northwind opens Dubai office", date: "Mon, 02 Nov 2026 10:00:00 GMT" }])), "Northwind", NOW)).toBeUndefined();
  });
});

describe("ICP with bands and checked-empty tech", () => {
  it("scores a 10-30 band as the right size and 'no tool found' as a fit", () => {
    const r = scoreIcp({ domain: "x.example", employeesRange: [10, 30], industry: "B2B SaaS", country: "India", technologies: [NO_TOOL_FOUND], signals: [], contacts: [] }, ICP_RULES_V2, NOW);
    const size = r.components.find((c) => c.key === "firmographic")!;
    const tech = r.components.find((c) => c.key === "technology")!;
    expect(size.status).toBe("met");
    expect(tech).toMatchObject({ status: "met", reason: "No CRM or marketing tool found on the website" });
    expect(r.band).not.toBe("insufficient_data");
  });

  it("keeps the old hash when no band is given", () => {
    const base = { domain: "x.example", employees: 20, industry: "SaaS" };
    expect(scoreIcp(base, ICP_RULES_V2, NOW).inputHash).toBe(scoreIcp({ ...base, employeesRange: undefined }, ICP_RULES_V2, NOW).inputHash);
  });
});

describe("webEnrichCompany", () => {
  const site: Fetcher = async (url) =>
    url.startsWith("https://news.google.com")
      ? { status: 200, text: rss([{ title: "Northwind raises $2M seed round", date: "Mon, 02 Nov 2026 10:00:00 GMT" }]) }
      : { status: 200, text: `<html>${"x".repeat(300)}<script src="//js.hs-scripts.com/1.js"></script></html>` };

  it("fills empty fields, writes provenance and a funding signal", async () => {
    const w = world();
    const c = await w.deps.twenty.createCompany({ name: "Northwind", domain: "northwind.example" });
    const r = await webEnrichCompany(w.deps, site, c, { ranges: { "northwind.example": "10-30 (band)" }, signalRows: [], now: NOW, correlationId: "c1" });
    expect(r).toMatchObject({ action: "updated", technologies: ["HubSpot"], employeesRange: "10-30" });
    const after = await w.deps.twenty.getCompany(c.id);
    expect(after).toMatchObject({ prodtusTechnologies: "HubSpot", prodtusEmployeesRange: "10-30" });
    expect((await w.deps.store.all("field_provenance")).map((x) => x.field).sort()).toEqual(["prodtusEmployeesRange", "prodtusTechnologies"]);
    expect(await w.deps.store.all("signals")).toHaveLength(1);
  });

  it("never overwrites a different value: records a conflict instead", async () => {
    const w = world();
    const c = await w.deps.twenty.createCompany({ name: "Northwind", domain: "northwind.example", extra: { prodtusEmployeesRange: "50-100" } });
    const r = await webEnrichCompany(w.deps, site, c, { ranges: { "northwind.example": "10-30" }, signalRows: [], now: NOW, correlationId: "c1", skipNews: true });
    expect((await w.deps.twenty.getCompany(c.id))?.prodtusEmployeesRange).toBe("50-100");
    const conflicts = await w.deps.store.all("conflicts");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ field: "prodtusEmployeesRange", current_value: "50-100", proposed_value: "10-30" });
    expect(r.action).toBe("updated"); // technologies was empty and got filled
  });

  it("leaves technology unknown when the site cannot be loaded", async () => {
    const w = world();
    const c = await w.deps.twenty.createCompany({ name: "Gone", domain: "gone.example" });
    const down: Fetcher = async () => { throw new Error("ENOTFOUND"); };
    const r = await webEnrichCompany(w.deps, down, c, { signalRows: [], now: NOW, correlationId: "c1" });
    expect(r.action).toBe("unchanged");
    expect((await w.deps.twenty.getCompany(c.id))?.prodtusTechnologies ?? "").toBe("");
  });
});
