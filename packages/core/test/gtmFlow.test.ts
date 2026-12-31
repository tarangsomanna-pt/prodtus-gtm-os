import { describe, expect, it } from "vitest";
import { STATE_TABS, SheetsClient, StateStore, TwentyClient, ageSignal, categoriesOf, companySiteInArticle, emailBelongsTo, eventDate, mailsFor, peopleOn, runGtmFlow, runGtmSignalFinder, signalFromNews, workbenchView, type Fetcher, type ProcessDeps } from "../src/index";
// @ts-expect-error plain JS test support
import { createSheetsEmulator } from "./support/sheets-emulator.mjs";
// @ts-expect-error plain JS test support
import { createTwentyFake } from "./support/twenty-fake.mjs";

// Synthetic data only.
const news = (title: string) => ({ title, link: "https://paper.example/a", pubDate: "Mon, 28 Dec 2026 08:00:00 GMT" });

describe("signals", () => {
  it("ages from the event, not from the day somebody looked", () => {
    expect(eventDate("Raised $2M, announced 9 Nov 2026. Seen 21 Dec 2026.", "2026-12-21")).toBe("2026-11-09");
    expect(eventDate("Founded 3 Mar 2020. Hiring an SDR.", "2026-12-21")).toBe("2026-12-21");
    const at = (signalDate: string) => ageSignal({ signalType: ["FUNDING"], strength: "STRONG", signalDate }, "2026-12-31");
    expect(at("2026-12-31")).toEqual({ ageDays: 0, freshness: "NEW", signalScore: 10, dated: true, expiresOn: "2027-06-29" });
    expect(at("2026-07-04")).toMatchObject({ ageDays: 180, freshness: "AGEING", signalScore: 5 });
    expect(at("2026-07-03")).toMatchObject({ freshness: "EXPIRED", signalScore: 0 });
    expect(ageSignal({ signalType: ["HIRING"], signalDate: "2026-12-01" }, "2026-12-31", { HIRING: 20 }).freshness).toBe("EXPIRED");
  });
  it("reads a month or a year, and does not call an undated item news", () => {
    const at = (summary: string, type = "EXPANSION") => ageSignal({ signalType: [type as any], strength: "LIGHTER", summary, createdAt: "2026-12-30T10:00:00Z" }, "2026-12-31");
    expect(eventDate("Announced an alliance in July 2026.", "")).toBe("2026-07-15");
    expect(eventDate("Opened an office (seen 30 December 2026).", "")).toBe("");
    expect(eventDate("Founded in March 2024.", "")).toBe("");
    expect(at("In 2025 Acme opened a US office.")).toMatchObject({ freshness: "EXPIRED", dated: true });
    expect(at("Lists a Dubai office on its contact page.")).toMatchObject({ signalScore: 1, dated: false });
    expect(at("Careers page lists a sales role.", "HIRING")).toMatchObject({ signalScore: 2, dated: true });
  });
  it("sorts signals into campaign categories", () => {
    expect(categoriesOf({ signalType: ["HIRING"], summary: "Hiring a Head of Sales" })).toEqual(["HIRING"]);
    expect(categoriesOf({ signalType: ["HIRING"], summary: "Hiring a backend engineer" })).toEqual([]);
    expect(categoriesOf({ signalType: ["LAUNCH", "FUNDING"] })).toEqual(["LAUNCH_EXPANSION", "FUNDED"]);
  });
  it("reads who did what from a headline, or says nothing", () => {
    expect(signalFromNews(news("Dubai-based SaaS startup Acme Labs raises $3M seed round"), {})).toMatchObject({ company: "Acme Labs", type: "FUNDING", country: "United Arab Emirates", software: true });
    expect(signalFromNews(news("Zentrix appoints Asha Rao as Chief Revenue Officer to grow its software sales in India"), {})).toMatchObject({ company: "Zentrix", type: "NEW_LEADER", country: "India" });
    expect(signalFromNews(news("Roots Ventures leads $2.5 Mn seed round in SaaS startup Zentrix"), { country: "India" })).toMatchObject({ company: "Zentrix", type: "FUNDING" });
    expect(signalFromNews(news("Big Group-Backed Zentrix raises Rs 12 crore for its AI platform"), {})).toMatchObject({ company: "Zentrix" });
    for (const t of ["Acme Capital raises $20 million for second fund backing SaaS startups", "Acme Labs set to raise $6 Mn for its AI platform", "Acme Labs closes $5M IPO for its software"]) expect(signalFromNews(news(t), {})).toBeUndefined();
    // A country search also returns other countries' news and rounds far too big for us.
    const search = { search: true };
    expect(signalFromNews(news("Dubai’s Zentrix unveils $2M pre-seed for AI agents"), search)).toMatchObject({ company: "Zentrix", type: "FUNDING", country: "United Arab Emirates" });
    expect(signalFromNews(news("Zentrix raises ₹15 Cr for its AI platform"), search)).toMatchObject({ company: "Zentrix", country: "India" });
    expect(signalFromNews(news("Zentrix raises $4M for its AI platform"), search)?.country).toBeUndefined();
    for (const t of ["Saudi startup Zentrix raises $4M for AI agents in the UAE", "Zentrix lands $1.3B for AI data centres in Abu Dhabi", "Zentrix secures $400M for AI in India", "19-year-old raises Rs 23 crore for his AI startup", "Meet the Indian Entrepreneur Who Raised ₹26 Crore For His AI Startup", "He left college to build an AI startup and raised over Rs 10 crore"]) expect(signalFromNews(news(t), search)).toBeUndefined();
    expect(signalFromNews(news("Why SaaS valuations are changing"), {})).toBeUndefined();
    expect(signalFromNews(news("Minister raises concerns about software exports"), {})).toBeUndefined();
  });
  it("takes a website only when it carries the company's name, once", () => {
    const page = (...h: string[]) => h.map((x) => `<a href="${x}">x</a>`).join("");
    const at = "https://paper.example/a";
    expect(companySiteInArticle(page("https://acmelabs.example/", "https://investor.example/"), "Acme Labs", at)).toBe("acmelabs.example");
    expect(companySiteInArticle(page("https://investor.example/"), "Acme Labs", at)).toBeUndefined();
    expect(companySiteInArticle(page("https://zentrix.example/", "https://zentrix-news.example/"), "Zentrix", at)).toBeUndefined();
  });
});

describe("contacts on the company's own site", () => {
  it("needs a name, a leadership title and a matching LinkedIn link", () => {
    const html = '<h3>Asha Rao</h3><p>Co-founder &amp; CEO</p><a href="https://www.linkedin.com/in/asha-rao-1">in</a><h3>Ben Iyer</h3><p>Intern</p><a href="https://www.linkedin.com/in/ben-iyer">in</a>';
    expect(peopleOn(html)).toEqual([{ firstName: "Asha", lastName: "Rao", title: "Co-founder & CEO", role: "FOUNDER_CEO", linkedin: "https://www.linkedin.com/in/asha-rao-1" }]);
    expect(emailBelongsTo("asha.rao@acme.example", "Asha", "Rao")).toBe(true);
    expect(emailBelongsTo("info@acme.example", "Asha", "Rao")).toBe(false);
  });
});

function mailFake() {
  const sequences: any[] = [], people: any[] = [], saved: any[] = [], stops: any[] = [], paths: string[] = [], perf: Record<string, any> = {};
  const opt = { patched: true, admin: true, down: false };
  const json = (status: number, b: unknown) => ({ status, text: JSON.stringify(b), headers: {} });
  const http = async (req: any) => {
    const u = new URL(req.url), p = u.pathname;
    paths.push(`${req.method} ${p}`);
    if (opt.down) return json(429, {});
    if (p === "/auth/token") return json(200, { access_token: "t" });
    const b = req.body ? JSON.parse(req.body) : undefined;
    if (p === "/api/outreach/sequences" && req.method === "GET") return json(200, sequences);
    if (p === "/api/outreach/sequences") { if (!opt.admin) return json(403, {}); const q = { id: `q${sequences.length + 1}`, status: "draft", ...b }; sequences.push(q); return json(201, q); }
    if (p === "/api/outreach/performance") return json(200, { sequences: sequences.map((q) => ({ id: q.id, name: q.name, status: q.status, steps: 4, ...(perf[q.id] ?? { enrolled: 0, opened: 0, replied: 0, mails: [] }) })) });
    if (p === "/api/outreach/performance/people") return opt.patched ? json(200, { people, next: 0 }) : json(404, {});
    if (p === "/api/records/person") { saved.push(b); return json(201, { id: `bp${saved.length}` }); }
    if (p === "/api/records/person/enroll") { people.push({ sequence_id: b.sequence_id, email: saved[Number(b.ids[0].slice(2)) - 1].person.email, status: "pending", reason: "", sent: 0, opened: 0, opened_at: null, replied_at: null, bounced_at: null }); return json(200, { enrolled: 1, skipped: [] }); }
    if (p.endsWith("/stop-person")) { stops.push(b); for (const x of people) if (x.email === b.email) x.status = "completed"; return json(200, { stopped: 1 }); }
    return json(500, {});
  };
  return { http, perf, sequences, people, saved, stops, paths, opt };
}

function world() {
  const emu = createSheetsEmulator();
  for (const [tab, cols] of Object.entries(STATE_TABS)) emu.seed("s1", tab, [...cols]);
  const tw = createTwentyFake(), b = mailFake();
  const deps: ProcessDeps = {
    store: new StateStore(new SheetsClient({ accessToken: "t", baseUrl: "http://emulator", http: emu.http }), "s1"),
    twenty: new TwentyClient({ baseUrl: "http://twenty.test", apiKey: "k", http: tw.http }), twentyPublicUrl: "https://x3.example.test", twentyCustomFields: true,
  };
  const pages: Record<string, string> = {};
  const fetcher: Fetcher = async (u) => (pages[u] ? { status: 200, text: pages[u]! } : { status: 404, text: "" });
  const clock = { at: "2026-12-31" }; // a Thursday
  const run = (over = {}) => runGtmFlow(deps, { baseUrl: "http://b.test", username: "u", password: "p", http: b.http as any }, { now: () => new Date(`${clock.at}T06:00:00.000Z`), fetcher, defaultOwnerId: "me", sender: "Sam", ...over });
  const company = (name: string, over: Record<string, unknown> = {}) => deps.twenty.createCompany({ name, domain: `${name.toLowerCase()}.example`, extra: { prodtusMarket: "CURRENT_TARGET", prodtusFitScore: 8, prodtusLastEnrichedAt: "2026-12-30T00:00:00Z", prodtusTechnologies: "HubSpot", ...over } });
  const person = (first: string, companyId: string, over: Record<string, unknown> = {}) => deps.twenty.createPerson({ firstName: first, lastName: "Test", email: `${first.toLowerCase()}@mail.example`, companyId, extra: { prodtusMarket: "CURRENT_TARGET", prodtusBuyingRole: "FOUNDER_CEO", prodtusEmailStatus: "verified", linkedinLink: { primaryLinkUrl: `https://www.linkedin.com/in/${first.toLowerCase()}` }, phones: { primaryPhoneNumber: "5550100", primaryPhoneCallingCode: "+971" }, ...over } });
  const put = (store: Map<string, any>, rec: any) => { store.set(rec.id, { deletedAt: null, ...rec }); return store.get(rec.id); };
  const signal = (id: string, over: Record<string, unknown>) => put(tw.signals, { id, name: id, market: "CURRENT_TARGET", signalStatus: "ACTIVE", strength: "FRESH", signalType: ["FUNDING"], signalDate: "2026-12-20", summary: "Raised a seed round", createdAt: "2026-12-20", ...over });
  const all = (m: Map<string, any>) => [...m.values()];
  const activate = (category: string) => { all(tw.gtmCampaigns).find((c) => c.category === category)!.campaignStatus = "ACTIVE"; };
  return { tw, b, deps, run, company, person, signal, all, activate, clock, pages };
}

describe("gtm flow", () => {
  it("seeds drafts once and starts nothing by itself", async () => {
    const w = world();
    const c = await w.company("Acme"); await w.person("Asha", c.id); w.signal("s1", { companyId: c.id });
    const r = await w.run({ maxWrites: 500 });
    expect(r).toMatchObject({ campaigns_created: 6, sequences_created: 6, lined_up: 1, failed: 0 });
    expect(w.tw.companies.get(c.id)).toMatchObject({ prodtusFlowStage: "READY", prodtusCampaignCategory: "FUNDED" });
    expect(w.all(w.tw.gtmEnrolments)[0]).toMatchObject({ enrolmentStatus: "PLANNED", reason: "Raised a seed round" });
    expect(w.tw.tasks.size).toBe(0);
    expect(w.b.saved).toEqual([]);
    const again = await w.run({ maxWrites: 500 });
    expect(again.writes).toBe(0);
    expect(w.tw.gtmCampaigns.size).toBe(6);
    expect(w.b.paths.some((p) => /start|execute/.test(p))).toBe(false);
    for (const q of w.b.sequences) { expect(q.steps.map((x: any) => x.step_number)).toEqual([0, 1, 2, 3]); expect(q.steps.every((x: any) => x.subject.includes("[Placeholder"))).toBe(true); }
    expect(mailsFor("FUNDED").map((m) => m.delay_hours)).toEqual([0, 72, 96, 168]);
  });

  it("serves people already in a campaign even while a big backlog waits", async () => {
    const w = world(), c = await w.company("Acme"); await w.person("Asha", c.id); w.signal("s1", { companyId: c.id });
    await w.run({ maxWrites: 500 }); w.activate("FUNDED"); await w.run();
    for (let i = 0; i < 30; i++) w.signal(`x${i}`, { companyId: (await w.company(`Other${i}`)).id });
    w.clock.at = "2027-01-01";
    const r = await w.run({ maxWrites: 20 });
    expect(r.more_to_do).toBe(true);
    expect(w.all(w.tw.tasks).map((t) => t.prodtusChannel)).toEqual(["LINKEDIN_CONNECT"]);
  });

  it("takes news filed by company name only after a person confirmed it", async () => {
    const w = world(), c = await w.company("Acme");
    const row = (signal_id: string, status: string, source_url: string) => w.deps.store.append("signals", { signal_id, company_id: c.id, category: "funding", title: `${signal_id} raises $5M`, status, source_url, observed_at: "2026-12-28T00:00:00Z" } as any);
    await row("a", "new", "https://news.google.com/rss/articles/a"); await row("b", "confirmed", "https://news.google.com/rss/articles/b"); await row("c", "new", "https://acme.example/news");
    await w.run({ maxWrites: 500 });
    expect(w.all(w.tw.signals).map((g) => g.summary).sort()).toEqual(["b raises $5M", "c raises $5M"]);
  });

  it("runs an active campaign: Boomerang person, one task at a time, events decide the next", async () => {
    const w = world();
    const c = await w.company("Acme"); const p = await w.person("Asha", c.id); await w.person("Ben", c.id, { prodtusBuyingRole: "TECH_PRODUCT" });
    w.signal("s1", { companyId: c.id });
    await w.run({ maxWrites: 500 }); w.activate("FUNDED");
    expect(await w.run()).toMatchObject({ started: 2, added_to_boomerang: 2 });
    expect(w.b.saved[0]).toMatchObject({ person: { email: "asha@mail.example", email_verify_status: "verified", signal_line: "Raised a seed round" }, company: { domain: "acme.example" } });
    expect(w.tw.tasks.size).toBe(0); // first manual step is day 1
    w.clock.at = "2027-01-01";
    await w.run(); await w.run();
    const mine = () => w.all(w.tw.tasks).filter((t) => t.title.includes("Asha"));
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toMatchObject({ prodtusChannel: "LINKEDIN_CONNECT", assigneeId: "me", dueAt: "2027-01-01T04:30:00.000Z" });
    expect(mine()[0].bodyV2.markdown).toContain("Hi Asha");
    expect(mine()[0].bodyV2.markdown).not.toContain("{{");
    // Accepted on the next working day: the message task comes at once, days before its planned day.
    w.clock.at = "2027-01-04";
    Object.assign(mine()[0], { prodtusOutcome: "CONNECTED" });
    await w.run();
    expect(mine().map((t) => t.prodtusChannel)).toEqual(["LINKEDIN_CONNECT", "LINKEDIN_MESSAGE"]);
    expect(mine()[0].status).toBe("DONE");
    // Two opened mails suggest a call.
    w.b.people.find((x) => x.email.startsWith("asha")).opened = 2;
    await w.run();
    expect(mine().map((t) => t.prodtusChannel)).toEqual(["LINKEDIN_CONNECT", "LINKEDIN_MESSAGE", "CALL"]);
    // A reply by email ends everything for this person and pauses the colleague.
    w.b.people.find((x) => x.email.startsWith("asha")).replied_at = "2027-01-04T05:00:00Z";
    expect(await w.run()).toMatchObject({ ended_replied: 1, failed: 0 });
    expect(mine().every((t) => t.status === "DONE")).toBe(true);
    expect(w.tw.people.get(p.id).prodtusContactStatus).toBe("REPLIED");
    expect(w.all(w.tw.gtmEnrolments).map((e) => e.enrolmentStatus).sort()).toEqual(["PAUSED", "REPLIED"]);
    expect(w.b.stops.map((x) => x.email).sort()).toEqual(["asha@mail.example", "ben@mail.example"]);
    expect(w.tw.companies.get(c.id).prodtusFlowStage).toBe("IN_CONVERSATION");
    const size = w.tw.tasks.size;
    await w.run();
    expect(w.tw.tasks.size).toBe(size);
  });

  it("retries a missed call once, asks for the right person, and never mails unverified or stopped people", async () => {
    const w = world();
    const c = await w.company("Acme"); await w.person("Asha", c.id, { prodtusEmailStatus: "published, not verified" });
    const d = await w.company("Zentrix"); await w.person("Dev", d.id, { prodtusDoNotContact: "unsubscribed" });
    w.signal("s1", { companyId: c.id, signalType: ["HIRING"], summary: "Hiring a Head of Sales" });
    await w.run({ maxWrites: 500 }); w.activate("HIRING"); w.activate("GOOD_FIT"); await w.run();
    expect(w.b.saved).toEqual([]);
    expect(w.tw.gtmEnrolments.size).toBe(1);
    w.clock.at = "2027-01-01"; await w.run();
    const t = () => w.all(w.tw.tasks);
    Object.assign(t()[0], { status: "DONE" });
    w.clock.at = "2027-01-04"; await w.run();
    expect(t()[1].prodtusChannel).toBe("CALL");
    Object.assign(t()[1], { prodtusOutcome: "NO_ANSWER", status: "DONE" });
    await w.run(); await w.run();
    expect(t().filter((x) => x.prodtusChannel === "CALL")).toHaveLength(2);
    Object.assign(t()[2], { prodtusOutcome: "WRONG_PERSON", status: "DONE" });
    expect(await w.run()).toMatchObject({ ended_stopped: 1 });
    expect(t()[3]).toMatchObject({ prodtusChannel: "RESEARCH", status: "TODO" });
  });

  it("stops the mails on a later run when Boomerang was down", async () => {
    const w = world();
    const c = await w.company("Acme"); const p = await w.person("Asha", c.id); w.signal("s1", { companyId: c.id });
    await w.run({ maxWrites: 500 }); w.activate("FUNDED"); await w.run();
    w.tw.people.get(p.id).prodtusDoNotContact = "asked by phone";
    w.b.opt.down = true;
    expect(await w.run()).toMatchObject({ ended_stopped: 1, failed: 2 });
    expect(w.b.stops).toEqual([]);
    w.b.opt.down = false;
    expect(await w.run()).toMatchObject({ mails_stopped: 1, failed: 0 });
    expect(w.b.stops).toEqual([{ email: "asha@mail.example", reason: "asked not to be contacted" }]);
  });

  it("signals first: creates the company from its website, and waits for a person without one", async () => {
    const w = world();
    w.signal("s1", { foundCompanyName: "Nimbus", foundWebsite: { primaryLinkUrl: "https://nimbus.example" } });
    w.signal("s2", { foundCompanyName: "Nowhere" });
    expect(await w.run({ maxWrites: 500 })).toMatchObject({ companies_created: 1, signals_linked: 1 });
    expect(w.all(w.tw.companies)).toHaveLength(1);
    expect(w.all(w.tw.companies)[0]).toMatchObject({ name: "Nimbus", prodtusSource: "signal" });
    expect(w.tw.signals.get("s1").flowStatus).toBe("COMPANY_CREATED");
    expect(w.tw.signals.get("s2").flowStatus).toBe("NEEDS_WEBSITE");
    await w.run({ maxWrites: 500 });
    expect(w.all(w.tw.companies)).toHaveLength(1);
  });

  it("finds people and their published address on the company site, and never replaces one", async () => {
    const w = world();
    const c = await w.company("Acme");
    const kept = await w.person("Kim", c.id, { prodtusEmailStatus: "guess_unverified" });
    w.pages["https://acme.example/"] = '<a href="/team">Team</a>';
    w.pages["https://acme.example/team"] = '<h3>Asha Rao</h3><p>CEO</p><a href="https://linkedin.com/in/asharao">in</a> asha@acme.example kim@acme.example';
    expect(await w.run({ maxWrites: 500 })).toMatchObject({ people_added: 1, emails_found: 1, sites_checked: 1 });
    const asha = w.all(w.tw.people).find((p) => p.name.firstName === "Asha");
    expect(asha).toMatchObject({ emails: { primaryEmail: "asha@acme.example" }, prodtusEmailStatus: "published, not verified" });
    expect(w.tw.people.get(kept.id).emails.primaryEmail).toBe("kim@mail.example");
  });

  it("works without the Boomerang patch or admin role, and stays inside the write limit", async () => {
    const w = world(); w.b.opt.patched = false; w.b.opt.admin = false;
    const c = await w.company("Acme"); await w.person("Asha", c.id);
    const r = await w.run({ maxWrites: 500 });
    expect(r).toMatchObject({ failed: 0, boomerang_results: false, lined_up: 1 });
    expect(r.boomerang_note).toContain("admin");
    w.activate("GOOD_FIT");
    expect(await w.run()).toMatchObject({ started: 1, failed: 0 });
    expect(w.b.saved).toEqual([]);
    for (let i = 0; i < 9; i++) await w.company(`Co${i}`);
    expect((await w.run({ maxWrites: 4 })).writes).toBeLessThanOrEqual(5);
  });
});

describe("signal finder", () => {
  it("files each event once, with the site only when the article gives it", async () => {
    const w = world();
    const item = (t: string, l: string) => `<item><title>${t}</title><link>${l}</link><pubDate>Mon, 28 Dec 2026 08:00:00 GMT</pubDate></item>`;
    w.pages["https://feed.example/"] = `<rss>${item("Dubai SaaS startup Nimbus raises $2M", "https://paper.example/1")}${item("Nimbus raises $2M for its software", "https://paper.example/2")}${item("Bengaluru software firm Zentrix secures $5M", "https://paper.example/3")}${item("Paris SaaS firm Autre raises $5M", "https://paper.example/4")}</rss>`;
    w.pages["https://paper.example/1"] = '<a href="https://nimbus.example">Nimbus</a>';
    const fetcher: Fetcher = async (u) => (w.pages[u] ? { status: 200, text: w.pages[u]! } : { status: 404, text: "" });
    const run = () => runGtmSignalFinder(w.deps, { feeds: [{ name: "Feed", url: "https://feed.example/" }], fetcher, now: () => new Date("2026-12-31T06:00:00Z") });
    expect((await run()).signals).toEqual(["Nimbus (FUNDING, nimbus.example)", "Zentrix (FUNDING, website needed)"]);
    expect((await run()).created).toBe(0);
  });

  it("shows one page of results: emails per mail, manual tasks and people", async () => {
    const w = world();
    const c = await w.company("Acme"); await w.person("Asha", c.id); w.signal("s1", { companyId: c.id });
    await w.run({ maxWrites: 500 }); w.activate("FUNDED"); await w.run();
    w.clock.at = "2027-01-01"; await w.run();
    const q = w.b.sequences.find((x) => x.description.includes("FUNDED"));
    w.b.perf[q.id] = { enrolled: 1, opened: 1, replied: 0, mails: [{ step_number: 1, sent: 4, opened: 2, replied: 1, bounced: 1, failed: 0 }] };
    w.all(w.tw.tasks)[0].prodtusOutcome = "CONNECTED"; w.all(w.tw.tasks)[0].status = "DONE";
    await w.run();
    const logins = w.b.paths.length;
    const v: any = await workbenchView(w.deps, { view: "campaigns" });
    expect(w.b.paths.length).toBe(logins); // read from X3 only
    expect(v).toMatchObject({ ok: true, available: true, siteVisits: null, totals: { active: 1, sent: 4, opened: 2, bounced: 1 } });
    const f = v.campaigns[0];
    expect(f).toMatchObject({ name: "Recently funded", status: "ACTIVE", people: { started: 1, active: 1 }, url: expect.stringMatching(/^https:\/\/x3\.example\.test\/object\/gtmCampaign\//) });
    expect(f.email.mails).toEqual([{ mail: 1, sent: 0, opened: 0, replied: 0, bounced: 0 }, { mail: 2, sent: 4, opened: 2, replied: 1, bounced: 1 }, { mail: 3, sent: 0, opened: 0, replied: 0, bounced: 0 }, { mail: 4, sent: 0, opened: 0, replied: 0, bounced: 0 }]);
    expect(f.channels[0]).toMatchObject({ channel: "LINKEDIN_CONNECT", done: 1, connected: 1 });
    expect(v.people).toMatchObject([{ name: "Asha Test, Acme", status: "ACTIVE" }]);
  });
});
