import { randomUUID } from "node:crypto";
import { redirectFetcher } from "./boomerangEnrich";
import { CAMPAIGN_SEEDS, fill } from "./gtmContent";
import { contactPages, emailBelongsTo, emailsOn, peopleOn } from "./gtmContacts";
import { ageSignal, categoriesOf, type Category, type SignalType } from "./gtmSignals";
import { HttpError, fetchHttp, parseJson, withRetry, type Http } from "./http";
import { suppressionFor } from "./icpScoring";
import { normaliseDomain, normaliseEmail } from "./identity";
import type { ProcessDeps } from "./intake";
import { OpenGtmClient, type OpenGtmConfig } from "./opengtm";
import type { Fetcher } from "./webEnrich";

/**
 * gtm_flow_v1 (ADR 0015). Every run reads the live state, does one small step and stops, so a run that dies
 * halfway is simply continued by the next. X3 holds campaigns, enrolments and tasks; Boomerang holds and
 * sends the mails. This module never starts a Boomerang sequence and never sends anything.
 *
 * Idempotency: tasks and enrolments carry a key built from their parents and are only created when no record
 * has it; everything else is written only when the value changes.
 */
export const GTM_FLOW_WORKFLOW_KEY = "gtm_flow_v1";

type Rec = Record<string, any> & { id: string };
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const url = (v: unknown) => s((v as { primaryLinkUrl?: string } | null)?.primaryLinkUrl);
const DAY = 86_400_000;
const plusDays = (date: string, n: number) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
const CRM_TOOL = /hubspot|salesforce|zoho|pipedrive|freshsales|freshworks|leadsquared|marketo|pardot|activecampaign|salesloft|outreach\.io|apollo|close\.com|attio|odoo/i;
const OPEN_ENROLMENT = new Set(["PLANNED", "ACTIVE", "PAUSED"]);

/** The X3 objects this flow uses, over the same REST API and key as TwentyClient. */
const ONE = { gtmCampaigns: "GtmCampaign", gtmCampaignSteps: "GtmCampaignStep", gtmEnrolments: "GtmEnrolment", signals: "Signal", companies: "Company", people: "Person", tasks: "Task", taskTargets: "TaskTarget" } as const;
type Plural = keyof typeof ONE;
export class X3 {
  writes = 0;
  constructor(private readonly deps: ProcessDeps, readonly limit: number, private readonly paceMs: number) {}
  private async call<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
    if (this.paceMs) await new Promise((r) => setTimeout(r, this.paceMs)); // X3 allows 100 requests a minute for all workflows together
    return this.deps.twenty["call"]<T>(method, path, body, method === "POST");
  }
  get full() { return this.writes >= this.limit; }
  async list(p: Plural, filter?: string): Promise<Rec[]> {
    const out: Rec[] = [];
    let cursor = "";
    for (let i = 0; i < 100; i++) {
      const q = [`limit=60`, filter ? `filter=${encodeURIComponent(filter)}` : "", cursor ? `starting_after=${encodeURIComponent(cursor)}` : ""].filter(Boolean).join("&");
      const j = await this.call<any>("GET", `/rest/${p}?${q}`);
      out.push(...(j.data[p] ?? []));
      if (!j.pageInfo?.hasNextPage || !j.pageInfo.endCursor) return out;
      cursor = j.pageInfo.endCursor;
    }
    throw new HttpError("twenty", 0, `More ${p} than this flow reads`, false); // never act on half a list
  }
  async get(p: "companies" | "people" | "gtmEnrolments", id: string): Promise<Rec | undefined> {
    const j = await this.call<any>("GET", `/rest/${p}/${id}`);
    const n = ONE[p];
    return j.data[n[0]!.toLowerCase() + n.slice(1)] ?? undefined;
  }
  async create(p: Plural, body: Record<string, unknown>): Promise<Rec> {
    this.writes++;
    const rec = (await this.call<any>("POST", `/rest/${p}`, body)).data[`create${ONE[p]}`] as Rec | undefined;
    if (!rec?.id) throw new HttpError("twenty", 0, `X3 did not return the new ${ONE[p]}`, false);
    return rec;
  }
  /** Writes only what differs, checks X3 kept it, and updates the copy in memory. */
  async patch(p: Plural, rec: Rec, want: Record<string, unknown>): Promise<boolean> {
    const diff = Object.fromEntries(Object.entries(want).filter(([k, v]) => JSON.stringify(rec[k] ?? null) !== JSON.stringify(v ?? null) && !(typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && s(rec[k]).startsWith(v))));
    if (!Object.keys(diff).length) return false;
    this.writes++;
    const after = (await this.call<any>("PATCH", `/rest/${p}/${rec.id}`, diff)).data[`update${ONE[p]}`] as Rec | undefined;
    for (const [k, v] of Object.entries(diff)) {
      if (after && k in after && ["string", "number"].includes(typeof v) && !s(after[k]).startsWith(s(v))) throw new HttpError("twenty", 0, `X3 did not keep ${ONE[p]}.${k}`, false);
    }
    Object.assign(rec, diff);
    return true;
  }
}

type Sequence = { id: string; name: string; description?: string; status: string };
export type BoomerangPerson = { sequence_id: string; email: string; status: string; reason: string; sent: number; opened: number; opened_at: string | null; replied_at: string | null; bounced_at: string | null };

/** Boomerang's outreach API. There is deliberately no method that starts a sequence. */
export interface BoomerangSequenceResult {
  id: string; status: string; enrolled: number; opened: number; replied: number;
  mails: Array<{ step_number: number; sent: number; opened: number; replied: number; bounced: number; failed: number }>;
}
export class BoomerangOutreach {
  private readonly client: OpenGtmClient;
  private readonly http: Http;
  constructor(private readonly cfg: OpenGtmConfig) {
    this.client = new OpenGtmClient(cfg);
    this.http = cfg.http ?? fetchHttp;
  }
  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${await this.client["login"]()}`, "content-type": "application/json" };
    if (this.cfg.workspaceId) headers["x-workspace-id"] = this.cfg.workspaceId;
    const req = { method, url: `${this.cfg.baseUrl.replace(/\/$/, "")}${path}`, headers, body: body === undefined ? undefined : JSON.stringify(body) };
    const res = method === "GET" ? await withRetry("opengtm", this.http, req) : await this.http(req);
    if (res.status < 200 || res.status >= 300) throw new HttpError("opengtm", res.status, `Boomerang ${method} ${path.split("?")[0]} failed with ${res.status}: ${res.text.slice(0, 160)}`, res.status >= 500);
    return parseJson<T>("opengtm", res);
  }
  async sequences(): Promise<Sequence[]> {
    const j = await this.call<Sequence[] | { sequences?: Sequence[] }>("GET", "/api/outreach/sequences");
    return Array.isArray(j) ? j : j.sequences ?? [];
  }
  createDraft(body: Record<string, unknown>) { return this.call<Sequence>("POST", "/api/outreach/sequences", body); }
  /** Undefined until the open-tracking patch is on the server. */
  /** Per sequence and mail. Undefined while this Boomerang build has no results page yet. */
  async performance(): Promise<BoomerangSequenceResult[] | undefined> {
    try {
      return (await this.call<{ sequences: BoomerangSequenceResult[] }>("GET", "/api/outreach/performance")).sequences;
    } catch (e) {
      if (e instanceof HttpError && [404, 405].includes(e.status)) return undefined;
      throw e;
    }
  }
  async people(): Promise<BoomerangPerson[] | undefined> {
    const out: BoomerangPerson[] = [];
    try {
      for (let after = 0, i = 0; i < 200; i++) {
        const j = await this.call<{ people: BoomerangPerson[]; next: number }>("GET", `/api/outreach/performance/people?after=${after}`);
        out.push(...j.people);
        if (!j.next) return out;
        after = j.next;
      }
    } catch (e) {
      if (e instanceof HttpError && [404, 405].includes(e.status)) return undefined;
      throw e;
    }
    return out;
  }
  savePerson(body: Record<string, unknown>) { return this.call<{ id: string }>("POST", "/api/records/person", body); }
  enrol(personId: string, sequenceId: string) {
    return this.call<{ enrolled: number; skipped: Array<{ reason: string }> }>("POST", "/api/records/person/enroll", { ids: [personId], sequence_id: sequenceId, consent_source: "business contact, verified work email", verified_only: true });
  }
  stop(sequenceId: string, email: string, reason: string) { return this.call<{ stopped: number }>("POST", `/api/outreach/sequences/${sequenceId}/stop-person`, { email, reason: reason.slice(0, 100) }); }
}

/** Marks our sequences, so renaming one in Boomerang does not make a second. */
const marker = (c: Category) => `[prodtus:${c}]`;

/** The 4-mail sequence as Boomerang takes it. Boomerang always creates it as a draft. */
export const draftSequence = (c: (typeof CAMPAIGN_SEEDS)[number]) => ({ name: c.name, description: `${c.who} ${marker(c.category)}`, steps: c.mails, daily_limit: 20, send_window_start: 9, send_window_end: 18, send_window_tz: "Asia/Kolkata", consent_basis: "legitimate_interest" });

const STATE_TYPE: Record<string, SignalType> = { funding: "FUNDING", hiring: "HIRING", leadership_change: "NEW_LEADER", expansion: "EXPANSION", product_launch: "LAUNCH" };

export type GtmFlowOptions = {
  /** Workspace member who gets tasks when a campaign has no "Tasks go to". */
  defaultOwnerId?: string;
  sender?: string;
  shelfLife?: Partial<Record<SignalType, number>>;
  /** Fit score a company needs, or this ICP score when it has no fit score. */
  minFit?: number; minIcp?: number;
  peoplePerCompany?: number; planPerRun?: number; contactChecksPerRun?: number; contactRecheckDays?: number;
  /** One person is not enrolled again before this many days. */
  restDays?: number;
  maxWrites?: number; paceMs?: number; budgetMs?: number;
  now?: () => Date; fetcher?: Fetcher; executionId?: string;
};

/** Verified by a checker, a person's own mailbox, and nobody asked us to stop. */
export function mailable(p: Rec): string | undefined {
  const e = normaliseEmail(p.emails?.primaryEmail);
  return e && /^(verified|valid|deliverable)$/i.test(s(p.prodtusEmailStatus)) && p.prodtusEmailType !== "SHARED_INBOX" ? e : undefined;
}
export const phoneOf = (p: Rec) => {
  const n = s(p.phones?.primaryPhoneNumber).replace(/[^\d+]/g, "");
  return n ? (n.startsWith("+") ? n : `${s(p.phones?.primaryPhoneCallingCode)}${n}`) : "";
};
const ROLE_RANK = ["FOUNDER_CEO", "SALES_LEADER", "TECH_PRODUCT", "OTHER_LEADER"];
const readerRole = (p: Rec) => (p.prodtusBuyingRole === "SALES_LEADER" ? "SALES" : p.prodtusBuyingRole === "TECH_PRODUCT" ? "TECH" : "FOUNDER");
const CHANNEL_LABEL: Record<string, string> = { LINKEDIN_CONNECT: "Send a LinkedIn request to", LINKEDIN_MESSAGE: "Message on LinkedIn:", WHATSAPP: "WhatsApp", CALL: "Call", RESEARCH: "Find out:" };

export async function runGtmFlow(deps: ProcessDeps, boomerang: OpenGtmConfig | undefined, opts: GtmFlowOptions = {}) {
  const t0 = Date.now();
  const now = (opts.now ?? (() => new Date()))();
  const ist = new Date(now.getTime() + 5.5 * 3_600_000);
  const today = ist.toISOString().slice(0, 10);
  const weekday = ist.getUTCDay() >= 1 && ist.getUTCDay() <= 5;
  const correlationId = randomUUID();
  const x3 = new X3(deps, opts.maxWrites ?? 120, opts.paceMs ?? 0);
  const spent = () => x3.full || Date.now() - t0 > (opts.budgetMs ?? 230_000);
  // Preparing new companies and people stops earlier, so a big backlog never holds up people already in a campaign.
  const backlogDone = () => x3.writes >= x3.limit * 0.7 || Date.now() - t0 > (opts.budgetMs ?? 230_000) * 0.65;
  const done: Record<string, number> = {};
  const count = (k: string, n = 1) => { if (n) done[k] = (done[k] ?? 0) + n; };
  const failures: string[] = [];
  const attempt = async (what: string, f: () => Promise<unknown>) => {
    try { await f(); } catch (e) { failures.push(`${what}: ${(e as Error).message.slice(0, 140)}`); }
  };

  const inMarket = `prodtusMarket[eq]:"CURRENT_TARGET"`;
  const campaigns = await x3.list("gtmCampaigns");
  const steps = await x3.list("gtmCampaignSteps");
  const enrolments = await x3.list("gtmEnrolments");
  const tasks = await x3.list("tasks", `prodtusFlowKey[ilike]:"gtm:%"`);
  const signals = await x3.list("signals", `market[eq]:"CURRENT_TARGET"`);
  const companies = await x3.list("companies", inMarket);
  const people = await x3.list("people", inMarket);
  const state = await deps.store.tabs(["signals", "suppression"] as const);

  // ── Content that is missing: campaigns and manual steps in X3, draft sequences in Boomerang ──
  for (const c of CAMPAIGN_SEEDS) {
    let rec = campaigns.find((r) => r.category === c.category);
    if (!rec) {
      rec = await x3.create("gtmCampaigns", { name: c.name, category: c.category, campaignStatus: "DRAFT", priority: c.priority, dailyNewPeople: c.daily, whoItIsFor: c.who });
      campaigns.push(rec);
      count("campaigns_created");
    }
    if (steps.some((r) => r.campaignId === rec!.id)) continue;
    for (const [i, st] of c.steps.entries()) {
      steps.push(await x3.create("gtmCampaignSteps", { name: `Day ${st.day}: ${st.label}`, campaignId: rec.id, stepNumber: i + 1, dayOffset: st.day, channel: st.channel, contentStatus: "PLACEHOLDER", messageFounder: st.founder, messageSales: st.sales, messageTech: st.tech }));
      count("steps_created");
    }
  }
  const mail = boomerang ? new BoomerangOutreach(boomerang) : undefined;
  const sequenceOf = new Map<string, Sequence>();
  let mailPeople: BoomerangPerson[] | undefined;
  let note = "";
  if (mail) await attempt("Boomerang", async () => {
    const all = await mail.sequences();
    for (const c of CAMPAIGN_SEEDS) {
      let q = all.find((x) => s(x.description).includes(marker(c.category)));
      if (!q) try {
        q = await mail.createDraft(draftSequence(c));
        count("sequences_created");
      } catch (e) {
        if (!(e instanceof HttpError) || e.status !== 403) throw e;
        note = "The sync user needs the admin role in Boomerang to create the draft sequences";
        return;
      }
      sequenceOf.set(c.category, q);
    }
  });
  if (mail) await attempt("Boomerang results", async () => { mailPeople = await mail.people(); });
  // The Campaigns page reads these from X3, so opening it never uses up Boomerang's five sign-ins a minute.
  if (mail && mailPeople) await attempt("Email results", async () => {
    const results = await mail.performance();
    for (const c of campaigns) {
      const q = results?.find((x) => x.id === sequenceOf.get(s(c.category))?.id);
      if (!q) continue;
      const want = JSON.stringify({ id: q.id, status: q.status, enrolled: q.enrolled, opened: q.opened, replied: q.replied, mails: q.mails });
      if (s(c.emailResults) === want && now.getTime() - Date.parse(s(c.emailResultsAt)) < 3_600_000) continue;
      await x3.patch("gtmCampaigns", c, { emailResults: want, emailResultsAt: now.toISOString() });
    }
  });

  const companyById = new Map(companies.map((c) => [c.id, c]));
  const personById = new Map(people.map((p) => [p.id, p]));
  const campaignById = new Map(campaigns.map((c) => [c.id, c]));
  const seedOf = (c: Rec | undefined) => sequenceOf.get(s(c?.category));

  // ── Signals: copy reviewed ones in, link or create the company, age them all ──
  const seenSignal = new Set(signals.map((g) => `${g.companyId}|${url(g.sourceLink) || s(g.name)}`));
  for (const r of state.signals) {
    const type = STATE_TYPE[r.category ?? ""], c = companyById.get(r.company_id ?? "");
    // News search finds companies by name, so a namesake's headline can be filed under this one: a person confirms first.
    const byName = /\/\/news\.google\./.test(r.source_url ?? "");
    if (backlogDone() || !type || !c || !(r.status === "confirmed" || (r.status === "new" && !byName))) continue;
    const name = `${s(c.name)}: ${s(r.title)}`.slice(0, 200), key = `${c.id}|${s(r.source_url) || name}`;
    if (seenSignal.has(key)) continue;
    seenSignal.add(key);
    await attempt(name, async () => {
      signals.push(await x3.create("signals", { name, market: "CURRENT_TARGET", signalType: [type], strength: type === "FUNDING" ? "FRESH" : "MEDIUM", signalStatus: "ACTIVE", summary: s(r.title), signalDate: s(r.observed_at).slice(0, 10), ...(r.source_url ? { sourceLink: { primaryLinkUrl: r.source_url, primaryLinkLabel: "" } } : {}), companyId: c.id, flowStatus: "LINKED" }));
      count("signals_added");
    });
  }
  for (const g of signals) {
    if (backlogDone()) break;
    if (g.companyId || !s(g.foundCompanyName) || g.flowStatus === "IGNORED") continue;
    await attempt(s(g.name), async () => {
      const domain = normaliseDomain(url(g.foundWebsite) || s(typeof g.foundWebsite === "string" ? g.foundWebsite : ""));
      if (!domain) { await x3.patch("signals", g, { flowStatus: "NEEDS_WEBSITE" }); return; }
      const hits = await deps.twenty.findCompaniesByDomain(domain);
      if (hits.length > 1) throw new Error(`${hits.length} companies share ${domain}`);
      let c = hits[0] as Rec | undefined;
      const existed = !!c;
      if (!c) {
        c = await deps.twenty.createCompany({ name: s(g.foundCompanyName), domain, extra: { prodtusMarket: "CURRENT_TARGET", prodtusProspectStage: "NEW", prodtusSource: "signal", prodtusSourceRef: url(g.sourceLink) || s(g.name), prodtusFlowStage: "NEEDS_ENRICHMENT" } }) as Rec;
        x3.writes++;
        if (!(await deps.twenty.getCompany(c.id))) throw new Error("X3 did not keep the new company");
        companies.push(c); companyById.set(c.id, c);
        count("companies_created");
      }
      await x3.patch("signals", g, { companyId: c.id, flowStatus: existed ? "LINKED" : "COMPANY_CREATED" });
      count("signals_linked");
    });
  }
  const liveSignals = new Map<string, Rec[]>();
  for (const g of signals) {
    const { dated, ...a } = ageSignal(g, today, opts.shelfLife);
    if (g.companyId && a.signalScore > 0 && s(g.signalStatus) !== "CLOSED") liveSignals.set(g.companyId, [...(liveSignals.get(g.companyId) ?? []), Object.assign(g, { _score: a.signalScore, _age: a.ageDays, _dated: dated })]);
    if (!backlogDone()) await attempt(s(g.name), async () => count("signals_aged", Number(await x3.patch("signals", g, a))));
  }

  // ── What the person did: outcomes set on tasks, and results from Boomerang ──
  const tasksOf = (e: Rec) => tasks.filter((t) => s(t.prodtusFlowKey).startsWith(`gtm:${e.id}:`));
  const isOpen = (t: Rec) => s(t.status) !== "DONE";
  const blocked = (p: Rec | undefined, c: Rec | undefined) => !p || !!s(p.prodtusDoNotContact) || !!suppressionFor(state.suppression, normaliseDomain(url(c?.domainName)) ?? "", [normaliseEmail(p.emails?.primaryEmail) ?? ""]);
  const addTask = async (e: Rec, key: string, channel: string, title: string, body: string, due: string) => {
    const flowKey = `gtm:${e.id}:${key}`;
    if (tasks.some((t) => t.prodtusFlowKey === flowKey)) return;
    const p = personById.get(e.personId), owner = s(campaignById.get(e.campaignId)?.ownerId) || s(opts.defaultOwnerId);
    const t = await x3.create("tasks", { title: title.slice(0, 200), status: "TODO", dueAt: `${due}T04:30:00.000Z`, bodyV2: { markdown: body, blocknote: null }, prodtusChannel: channel, prodtusFlowKey: flowKey, ...(owner ? { assigneeId: owner } : {}) });
    tasks.push(t);
    if (p) await x3.create("taskTargets", { taskId: t.id, targetPersonId: p.id });
    if (e.companyId) await x3.create("taskTargets", { taskId: t.id, targetCompanyId: e.companyId });
    count("tasks_created");
  };
  const nameOf = (p: Rec | undefined) => [s(p?.name?.firstName), s(p?.name?.lastName)].filter(Boolean).join(" ");
  const context = (e: Rec) => {
    const p = personById.get(e.personId), li = url(p?.linkedinLink), tel = p ? phoneOf(p) : "";
    return [`**Why now:** ${s(e.reason)}`, [li && `[LinkedIn profile](${li})`, tel && `[WhatsApp](https://wa.me/${tel.replace("+", "")})`, tel && `[Call ${tel}](tel:${tel})`].filter(Boolean).join(" · ")].filter(Boolean);
  };
  const finish = async (e: Rec, status: string, event: string, contact?: string) => {
    const p = personById.get(e.personId);
    for (const t of tasksOf(e).filter(isOpen)) await x3.patch("tasks", t, { status: "DONE", ...(s(t.prodtusOutcome) ? {} : { prodtusOutcome: "SKIPPED" }) });
    if (p && contact) await x3.patch("people", p, { prodtusContactStatus: contact });
    if (["REPLIED", "MEETING_BOOKED"].includes(status)) {
      for (const o of enrolments) if (o.id !== e.id && o.companyId === e.companyId && ["PLANNED", "ACTIVE"].includes(o.enrolmentStatus)) {
        await x3.patch("gtmEnrolments", o, { enrolmentStatus: "PAUSED", lastEvent: `${today}: paused, ${nameOf(p)} at the same company answered` });
      }
    }
    await x3.patch("gtmEnrolments", e, { enrolmentStatus: status, lastEvent: `${today}: ${event}`, nextStepOn: null });
    count(`ended_${status.toLowerCase()}`);
  };
  for (const e of enrolments) {
    if (spent() || !["PLANNED", "ACTIVE", "PAUSED", "FINISHED"].includes(e.enrolmentStatus)) continue;
    const p = personById.get(e.personId), c = companyById.get(e.companyId), who = nameOf(p) || s(e.name);
    await attempt(who, async () => {
      const mine = tasksOf(e), has = (o: string) => mine.find((t) => t.prodtusOutcome === o);
      const q = seedOf(campaignById.get(e.campaignId)), addr = p && normaliseEmail(p.emails?.primaryEmail);
      const m = q && addr ? mailPeople?.find((x) => x.sequence_id === q.id && x.email === addr) : undefined;
      if (has("MEETING_BOOKED")) return finish(e, "MEETING_BOOKED", "meeting booked", "MEETING_BOOKED");
      if (has("REPLIED")) return finish(e, "REPLIED", `replied (${s(has("REPLIED")!.prodtusChannel).toLowerCase().replace(/_/g, " ")})`, "REPLIED");
      if (m?.replied_at) return finish(e, "REPLIED", "replied to an email", "REPLIED");
      if (has("NOT_INTERESTED")) return finish(e, "NOT_INTERESTED", "said they are not interested", "NOT_INTERESTED");
      if (e.enrolmentStatus === "FINISHED") return;
      if (p && blocked(p, c) || m?.status === "suppressed") return finish(e, "STOPPED", "asked not to be contacted");
      if (has("WRONG_PERSON")) {
        await addTask(e, "wrong", "RESEARCH", `Find the right person at ${s(c?.name)}`, `${who} is not the right person. Add the right one to X3 and the flow will line them up.`, today);
        for (const t of tasksOf(e)) if (s(t.prodtusFlowKey).endsWith(":wrong") && isOpen(t)) t.status = "DONE"; // keep this one open in X3
        return finish(e, "STOPPED", "wrong person");
      }
      if (e.enrolmentStatus !== "ACTIVE") return;
      for (const t of mine) if (isOpen(t) && s(t.prodtusOutcome) && t.prodtusOutcome !== "NO_REPLY_YET") await x3.patch("tasks", t, { status: "DONE" });
      const role = readerRole(p!), sig = { signal: s(e.reason), signal_line: s(e.reason), first_name: s(p?.name?.firstName), company: s(c?.name), sender: s(opts.sender) };
      const text = (ch: string) => { const st = steps.find((x) => x.campaignId === e.campaignId && x.channel === ch); return st ? fill(s(role === "SALES" ? st.messageSales : role === "TECH" ? st.messageTech : st.messageFounder), sig) : ""; };
      const missed = has("NO_ANSWER");
      if (missed && !s(missed.prodtusFlowKey).endsWith(":retry")) await addTask(e, "retry", "CALL", `Call ${who} again (${s(c?.name)})`, [...context(e), "They did not answer last time. This is the last try.", text("CALL")].join("\n\n"), plusDays(today, 2));
      if (m?.bounced_at) await addTask(e, "bounce", "RESEARCH", `Find a working email for ${who}`, [...context(e), `The email to ${addr} bounced. Update it in X3.`].join("\n\n"), today);
      if (m && m.opened >= 2) await addTask(e, "opened", phoneOf(p!) ? "CALL" : "LINKEDIN_MESSAGE", `${who} opened ${m.opened} emails (${s(c?.name)})`, [...context(e), "Opens are an estimate, but two or more is a good moment to reach out.", text(phoneOf(p!) ? "CALL" : "LINKEDIN_MESSAGE")].join("\n\n"), today);
      const fresh = (liveSignals.get(e.companyId) ?? []).find((g) => g._dated && g._age <= 7 && s(g.createdAt).slice(0, 10) > s(e.startedOn).slice(0, 10));
      if (fresh && url(p!.linkedinLink)) await addTask(e, `signal-${fresh.id}`, "LINKEDIN_MESSAGE", `New signal at ${s(c?.name)}: message ${who}`, [...context(e), `**New:** ${s(fresh.summary) || s(fresh.name)}`].join("\n\n"), today);
    });
  }

  // ── People and addresses the company publishes itself ──
  const peopleAt = (id: string) => people.filter((p) => p.companyId === id);
  const reachable = (p: Rec) => !!mailable(p) || !!url(p.linkedinLink);
  const fetcher = opts.fetcher ?? redirectFetcher();
  const checkDue = companies.filter((c) => c.prodtusProspectStage !== "NOT_A_FIT" && normaliseDomain(url(c.domainName)) && !peopleAt(c.id).some(mailable) && (!s(c.prodtusContactCheckOn) || s(c.prodtusContactCheckOn).slice(0, 10) <= plusDays(today, -(opts.contactRecheckDays ?? 30))));
  for (const c of checkDue.slice(0, opts.contactChecksPerRun ?? 6)) {
    if (backlogDone()) break;
    await attempt(s(c.name), async () => {
      const domain = normaliseDomain(url(c.domainName))!;
      const home = await fetcher(`https://${domain}/`).catch(() => ({ status: 0, text: "" }));
      let html = home.status === 200 ? home.text : "";
      const found = peopleOn(html);
      if (html) for (const page of contactPages(html, domain)) {
        const r = await fetcher(page).catch(() => ({ status: 0, text: "" }));
        if (r.status === 200) { found.push(...peopleOn(r.text)); html += r.text; }
      }
      const slug = (u: string) => u.toLowerCase().match(/linkedin\.com\/in\/([^/?#]+)/)?.[1] ?? "";
      const same = (a: string, b: string) => !!a && a.toLowerCase() === b.toLowerCase();
      for (const f of found) {
        const known = people.some((p) => (slug(url(p.linkedinLink)) && slug(url(p.linkedinLink)) === slug(f.linkedin ?? "")) || (p.companyId === c.id && same(s(p.name?.firstName), f.firstName) && same(s(p.name?.lastName), f.lastName)));
        if (known) continue;
        const p = await x3.create("people", { name: { firstName: f.firstName, lastName: f.lastName }, jobTitle: f.title, companyId: c.id, prodtusMarket: "CURRENT_TARGET", prodtusBuyingRole: f.role, prodtusEmailType: "NONE_FOUND", prodtusContactStatus: "NOT_CONTACTED", linkedinLink: { primaryLinkUrl: f.linkedin, primaryLinkLabel: "" }, prodtusProfileSource: { primaryLinkUrl: `https://${domain}`, primaryLinkLabel: "" } });
        people.push(p); personById.set(p.id, p);
        count("people_added");
      }
      const taken = new Set(people.map((p) => normaliseEmail(p.emails?.primaryEmail)).filter(Boolean));
      for (const p of peopleAt(c.id)) {
        if (normaliseEmail(p.emails?.primaryEmail)) continue;
        const hits = emailsOn(html, domain).filter((e) => !taken.has(e) && emailBelongsTo(e, s(p.name?.firstName), s(p.name?.lastName)));
        if (hits.length !== 1) continue;
        const fresh = await x3.get("people", p.id); // somebody may have filled it since the list was read
        if (!fresh || normaliseEmail(fresh.emails?.primaryEmail)) continue;
        await x3.patch("people", p, { emails: { ...(fresh.emails ?? {}), primaryEmail: hits[0] }, prodtusEmailStatus: "published, not verified", prodtusEmailType: "PERSONAL_WORK" });
        taken.add(hits[0]!);
        count("emails_found");
      }
      await x3.patch("companies", c, { prodtusContactCheckOn: today });
      count("sites_checked");
    });
  }

  // ── Where each company stands, and who to line up ──
  const byPriority = [...campaigns].sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
  const live = enrolments.filter((e) => OPEN_ENROLMENT.has(e.enrolmentStatus));
  let planned = 0;
  for (const c of companies) {
    const sigs = (liveSignals.get(c.id) ?? []).sort((a, b) => b._score - a._score);
    const cats = new Map<string, Rec>();
    for (const g of sigs) if (g._dated) for (const k of categoriesOf(g)) if (!cats.has(k)) cats.set(k, g);
    const score = Math.round(sigs.reduce((n, g) => n + g._score, 0) * 10) / 10;
    const fits = c.prodtusFitScore === null || c.prodtusFitScore === undefined ? Number(c.prodtusIcpScore ?? 0) >= (opts.minIcp ?? 50) : Number(c.prodtusFitScore) >= (opts.minFit ?? 6);
    const tools = `${s(c.prodtusTechnologies)} ${s(c.prodtusToolsSeen)}`;
    const noTool = !!s(c.prodtusLastEnrichedAt) && !CRM_TOOL.test(tools);
    const category = (byPriority.find((k) => cats.has(s(k.category)))?.category ?? (noTool ? "NO_TOOL" : "GOOD_FIT")) as Category;
    const candidates = peopleAt(c.id).filter((p) => reachable(p) && !blocked(p, c) && ROLE_RANK.includes(s(p.prodtusBuyingRole))).sort((a, b) => ROLE_RANK.indexOf(a.prodtusBuyingRole) - ROLE_RANK.indexOf(b.prodtusBuyingRole) || Number(!!mailable(b)) - Number(!!mailable(a)));
    const mine = enrolments.filter((e) => e.companyId === c.id), st = (x: string) => mine.some((e) => e.enrolmentStatus === x);
    const eligible = c.prodtusProspectStage !== "NOT_A_FIT" && fits && !["CONTACTED", "IN_CONVERSATION", "DEAL_OPENED", "LATER"].includes(s(c.prodtusProspectStage));
    const camp = byPriority.find((k) => k.category === category);
    if (eligible && camp && !st("REPLIED") && !st("MEETING_BOOKED")) {
      const g = cats.get(category);
      const reason = g ? (s(g.summary) || s(g.name)).slice(0, 400) : category === "NO_TOOL" ? "No CRM or sales tool was seen on their website" : (s(c.prodtusWhatTheySell) || s(c.prodtusFitReason) || "Good fit").slice(0, 400);
      for (const e of mine.filter((x) => x.enrolmentStatus === "PLANNED" && x.campaignId !== camp.id)) if (!backlogDone()) await attempt(s(e.name), async () => {
        await x3.patch("gtmEnrolments", e, { campaignId: camp.id, reason, lastEvent: `${today}: moved to "${s(camp.name)}"` });
        count("moved_campaign");
      });
      for (const p of candidates) {
        if (backlogDone() || planned >= (opts.planPerRun ?? 25) || live.filter((e) => e.companyId === c.id).length >= (opts.peoplePerCompany ?? 2)) break;
        const past = enrolments.filter((e) => e.personId === p.id);
        if (past.some((e) => OPEN_ENROLMENT.has(e.enrolmentStatus) || e.enrolmentStatus === "NOT_INTERESTED" || s(e.startedOn || e.createdAt).slice(0, 10) > plusDays(today, -(opts.restDays ?? 90)))) continue;
        await attempt(nameOf(p), async () => {
          const e = await x3.create("gtmEnrolments", { name: `${nameOf(p)}, ${s(c.name)}`, campaignId: camp.id, personId: p.id, companyId: c.id, enrolmentStatus: "PLANNED", currentStep: 0, readerRole: readerRole(p), reason, flowKey: `enrol:${p.id}:${past.length + 1}`, lastEvent: `${today}: lined up` });
          enrolments.push(e); live.push(e); mine.push(e); planned++;
          count("lined_up");
        });
      }
    }
    const stage = !eligible && !mine.length ? "PARKED"
      : st("REPLIED") || st("MEETING_BOOKED") || ["IN_CONVERSATION", "DEAL_OPENED"].includes(s(c.prodtusProspectStage)) ? "IN_CONVERSATION"
      : st("ACTIVE") || st("PAUSED") ? "IN_CAMPAIGN" : st("PLANNED") ? "READY"
      : mine.length ? "FINISHED"
      : !s(c.prodtusLastEnrichedAt) ? "NEEDS_ENRICHMENT" : !peopleAt(c.id).length ? "NEEDS_PEOPLE" : !candidates.length ? "NEEDS_CONTACT_INFO" : "READY";
    if (!backlogDone()) await attempt(s(c.name), async () => count("companies_updated", Number(await x3.patch("companies", c, { prodtusFlowStage: stage, prodtusCampaignCategory: category, prodtusSignalScore: score }))));
  }

  // ── Start people in campaigns a person has switched on, then hand out the next manual step ──
  for (const camp of campaigns) {
    if (!weekday || camp.campaignStatus !== "ACTIVE") continue;
    const startedToday = enrolments.filter((e) => e.campaignId === camp.id && s(e.startedOn).slice(0, 10) === today).length;
    const scoreOf = (e: Rec) => Number(companyById.get(e.companyId)?.prodtusSignalScore ?? 0);
    const queue = enrolments.filter((e) => e.campaignId === camp.id && e.enrolmentStatus === "PLANNED").sort((a, b) => scoreOf(b) - scoreOf(a));
    for (const e of queue.slice(0, Math.max(0, Number(camp.dailyNewPeople ?? 5) - startedToday))) {
      if (spent()) break;
      await attempt(s(e.name), async () => {
        const first = steps.filter((x) => x.campaignId === camp.id).sort((a, b) => a.dayOffset - b.dayOffset)[0];
        await x3.patch("gtmEnrolments", e, { enrolmentStatus: "ACTIVE", startedOn: today, currentStep: 0, nextStepOn: plusDays(today, Number(first?.dayOffset ?? 0)), lastEvent: `${today}: started` });
        count("started");
      });
    }
  }
  for (const e of enrolments) {
    if (spent() || e.enrolmentStatus !== "ACTIVE" || campaignById.get(e.campaignId)?.campaignStatus !== "ACTIVE") continue;
    const p = personById.get(e.personId), c = companyById.get(e.companyId), q = seedOf(campaignById.get(e.campaignId));
    if (!p) continue;
    await attempt(nameOf(p), async () => {
      const addr = mailable(p);
      if (mail && q && addr && mailPeople && !mailPeople.some((m) => m.sequence_id === q.id && m.email === addr)) {
        const domain = normaliseDomain(url(c?.domainName));
        const saved = await mail.savePerson({
          person: { full_name: nameOf(p), first_name: s(p.name?.firstName), last_name: s(p.name?.lastName), email: addr, email_verify_status: "verified", signal_line: s(e.reason), ...(url(p.linkedinLink) ? { linkedin_url: url(p.linkedinLink) } : {}) },
          company: { name: s(c?.name), ...(domain ? { domain } : {}) }, employment: { title: s(p.jobTitle) },
        });
        const r = await mail.enrol(saved.id, q.id);
        if (r.enrolled) count("added_to_boomerang");
        else if (r.skipped[0] && r.skipped[0].reason !== "already_enrolled") throw new Error(`Boomerang did not take ${nameOf(p)}: ${r.skipped[0].reason}`);
        mailPeople.push({ sequence_id: q.id, email: addr, status: "pending", reason: "", sent: 0, opened: 0, opened_at: null, replied_at: null, bounced_at: null });
      }
      const mine = tasksOf(e);
      const plan = steps.filter((x) => x.campaignId === e.campaignId && s(x.channel) !== "EMAIL").sort((a, b) => a.dayOffset - b.dayOffset || a.stepNumber - b.stepNumber);
      const connected = mine.some((t) => t.prodtusOutcome === "CONNECTED");
      const role = readerRole(p), li = url(p.linkedinLink), tel = phoneOf(p);
      if (mine.some(isOpen)) return; // one open task per person: nothing piles up
      const bodyFor = (stp: Rec) => [...context(e), `**Text to use${s(stp.contentStatus) === "FINAL" ? "" : " (placeholder)"}:**`,
        fill(s(role === "SALES" ? stp.messageSales : role === "TECH" ? stp.messageTech : stp.messageFounder), { first_name: s(p.name?.firstName), company: s(c?.name), signal: s(e.reason), signal_line: s(e.reason), what_they_sell: s(c?.prodtusWhatTheySell), sender: s(opts.sender) }),
        "When done, set **Outcome** and mark the task Done. The outcome decides what happens next."].join("\n\n");
      const title = (ch: string) => `${CHANNEL_LABEL[ch] ?? ch} ${nameOf(p)} (${s(c?.name)})`;
      let i = Number(e.currentStep ?? 0);
      // They accepted after the message step had passed: the message is still worth sending.
      const late = connected && !mine.some((t) => t.prodtusChannel === "LINKEDIN_MESSAGE") && plan.slice(0, i).find((x) => x.channel === "LINKEDIN_MESSAGE");
      if (late && weekday) return addTask(e, `step-${late.id}`, "LINKEDIN_MESSAGE", title("LINKEDIN_MESSAGE"), bodyFor(late), today);
      for (; i < plan.length; i++) {
        const stp = plan[i]!, ch = s(stp.channel);
        const early = ch === "LINKEDIN_MESSAGE" && connected;
        if (!early && plusDays(s(e.startedOn).slice(0, 10), Number(stp.dayOffset)) > today) break;
        const possible = ch === "LINKEDIN_CONNECT" ? !!li && !connected : ch === "LINKEDIN_MESSAGE" ? connected && !mine.some((t) => t.prodtusChannel === ch) : !!tel;
        if (!possible) { count("steps_skipped"); continue; }
        if (!weekday) break;
        await addTask(e, `step-${stp.id}`, ch, title(ch), bodyFor(stp), today);
        i++;
        break;
      }
      const next = plan[i], over = !next && !tasksOf(e).some(isOpen);
      const m = q && addr ? mailPeople?.find((x) => x.sequence_id === q.id && x.email === addr) : undefined;
      const mailsLeft = m && q?.status === "active" && ["pending", "scheduled"].includes(m.status);
      const last = plusDays(s(e.startedOn).slice(0, 10), Number(plan[plan.length - 1]?.dayOffset ?? 0) + 7);
      if (over && !mailsLeft && today >= last) await finish(e, "FINISHED", "finished without a reply");
      else await x3.patch("gtmEnrolments", e, { currentStep: i, nextStepOn: next ? [plusDays(s(e.startedOn).slice(0, 10), Number(next.dayOffset)), today].sort()[1]! : null });
    });
  }

  // ── Mails stop for everyone whose enrolment ended or paused, however that happened. Checked on every run,
  // so a stop that could not reach Boomerang is simply made by the next one. ──
  for (const m of mailPeople ?? []) {
    if (!["pending", "scheduled"].includes(m.status)) continue;
    const mine = enrolments.filter((e) => seedOf(campaignById.get(e.campaignId))?.id === m.sequence_id && normaliseEmail(personById.get(e.personId)?.emails?.primaryEmail) === m.email);
    if (!mine.length || mine.some((e) => ["PLANNED", "ACTIVE"].includes(e.enrolmentStatus))) continue; // not ours, or still running
    const e = mine[mine.length - 1]!;
    await attempt(m.email.replace(/^(..).*@/, "$1…@"), async () => {
      await mail!.stop(m.sequence_id, m.email, s(e.lastEvent).replace(/^\d{4}-\d\d-\d\d: /, "") || s(e.enrolmentStatus).toLowerCase());
      m.status = "completed";
      count("mails_stopped");
    });
  }

  if (x3.writes || done.mails_stopped || failures.length) await deps.store.append("workflow_runs", {
    run_id: randomUUID(), workflow_key: GTM_FLOW_WORKFLOW_KEY, workflow_version: "1.0.0", trigger_source: "schedule", entity_ref: "",
    status: failures.length ? "failed" : "succeeded", started_at: now.toISOString(), finished_at: new Date(now.getTime() + Date.now() - t0).toISOString(),
    duration_ms: Date.now() - t0, correlation_id: correlationId, n8n_execution_id: opts.executionId ?? "", error_summary: failures.join("; ").slice(0, 300),
  });
  return {
    companies: companies.length, people: people.length, signals: signals.length, enrolments: enrolments.length, writes: x3.writes, more_to_do: backlogDone() || spent(),
    boomerang_results: mailPeople !== undefined, sequences: sequenceOf.size, ...(note ? { boomerang_note: note } : {}), ...done, failed: failures.length, failures: failures.slice(0, 20),
  };
}
