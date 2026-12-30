import type { ProcessDeps } from "./intake";
import { X3 } from "./gtmFlow";

/**
 * The Campaigns page in Prodtus One (ADR 0015): one place for results. Email numbers were copied from Boomerang
 * into X3 by gtm_flow_v1; LinkedIn, WhatsApp and call numbers come from the outcomes people set on X3 tasks.
 */
type Rec = Record<string, any>;
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const CHANNELS = ["LINKEDIN_CONNECT", "LINKEDIN_MESSAGE", "WHATSAPP", "CALL", "RESEARCH"];
const link = (base: string, object: string, id: string) => `${base.replace(/\/$/, "")}/object/${object}/${id}`;

export interface MailRow { mail: number; sent: number; opened: number; replied: number; bounced: number }

/** Always four rows, so a mail that has not gone out yet shows as zero and not as missing. */
export function mailRows(raw: unknown): { enrolled: number; opened: number; replied: number; status: string; mails: MailRow[] } | null {
  let r: Rec;
  try {
    r = JSON.parse(s(raw) || "null");
  } catch {
    return null;
  }
  if (!r || !Array.isArray(r.mails)) return null;
  const last = Math.max(3, ...r.mails.map((m: Rec) => Number(m.step_number)));
  return {
    enrolled: Number(r.enrolled ?? 0), opened: Number(r.opened ?? 0), replied: Number(r.replied ?? 0), status: s(r.status),
    mails: Array.from({ length: last + 1 }, (_, i) => {
      const m = r.mails.find((x: Rec) => Number(x.step_number) === i) ?? {};
      return { mail: i + 1, sent: Number(m.sent ?? 0), opened: Number(m.opened ?? 0), replied: Number(m.replied ?? 0), bounced: Number(m.bounced ?? 0) };
    }),
  };
}

export async function campaignsView(deps: ProcessDeps, params: Record<string, unknown>) {
  const x3 = new X3(deps, 0, 0);
  let campaigns: Rec[];
  try {
    campaigns = await x3.list("gtmCampaigns");
  } catch (e) {
    if (/\b(400|404)\b/.test((e as Error).message)) return { available: false, message: "The campaign records do not exist in X3 yet.", campaigns: [] };
    throw e;
  }
  const [enrolments, tasks] = await Promise.all([x3.list("gtmEnrolments"), x3.list("tasks", 'prodtusFlowKey[ilike]:"gtm:%"')]);
  const today = new Date().toISOString().slice(0, 10);
  const campaignOf = new Map(enrolments.map((e) => [e.id, e.campaignId as string]));
  const tasksOf = (id: string) => tasks.filter((t) => campaignOf.get(s(t.prodtusFlowKey).split(":")[1] ?? "") === id);

  const items = campaigns.sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99)).map((c) => {
    const mine = enrolments.filter((e) => e.campaignId === c.id);
    const n = (...st: string[]) => mine.filter((e) => st.includes(e.enrolmentStatus)).length;
    const work = tasksOf(c.id);
    return {
      id: c.id, name: s(c.name), who: s(c.whoItIsFor), status: s(c.campaignStatus) || "DRAFT",
      dailyNewPeople: Number(c.dailyNewPeople ?? 0), url: link(deps.twentyPublicUrl, "gtmCampaign", c.id),
      people: { linedUp: n("PLANNED"), active: n("ACTIVE"), paused: n("PAUSED"), replied: n("REPLIED"), meetings: n("MEETING_BOOKED"), notInterested: n("NOT_INTERESTED"), finished: n("FINISHED", "STOPPED"), started: mine.filter((e) => s(e.startedOn)).length },
      email: mailRows(c.emailResults), emailReadAt: s(c.emailResultsAt),
      channels: CHANNELS.map((channel) => {
        const t = work.filter((x) => x.prodtusChannel === channel);
        const got = (...o: string[]) => t.filter((x) => o.includes(x.prodtusOutcome)).length;
        return {
          channel, open: t.filter((x) => x.status !== "DONE").length, done: t.filter((x) => x.status === "DONE" && x.prodtusOutcome !== "SKIPPED").length,
          connected: got("CONNECTED"), replied: got("REPLIED", "MEETING_BOOKED"), meetings: got("MEETING_BOOKED"),
        };
      }),
    };
  });
  const selected = items.find((c) => c.id === s(params.id)) ?? items[0];
  const people = selected
    ? enrolments.filter((e) => e.campaignId === selected.id && s(e.startedOn)).sort((a, b) => s(b.updatedAt).localeCompare(s(a.updatedAt))).slice(0, 50).map((e) => ({
        id: e.id, name: s(e.name), status: s(e.enrolmentStatus), lastEvent: s(e.lastEvent), nextStepOn: s(e.nextStepOn).slice(0, 10), url: link(deps.twentyPublicUrl, "gtmEnrolment", e.id),
      }))
    : [];
  const sum = (f: (c: (typeof items)[number]) => number) => items.reduce((a, c) => a + f(c), 0);
  const mailSum = (k: "sent" | "opened" | "bounced") => sum((c) => c.email?.mails.reduce((a, m) => a + m[k], 0) ?? 0);
  return {
    available: true, selected: selected?.id ?? "", campaigns: items, people,
    totals: {
      linedUp: sum((c) => c.people.linedUp), active: sum((c) => c.people.active), replied: sum((c) => c.people.replied + c.people.meetings), meetings: sum((c) => c.people.meetings),
      sent: mailSum("sent"), opened: mailSum("opened"), bounced: mailSum("bounced"),
      tasksDue: tasks.filter((t) => t.status !== "DONE" && s(t.dueAt).slice(0, 10) <= today).length, tasksOpen: tasks.filter((t) => t.status !== "DONE").length,
    },
    tasksUrl: `${deps.twentyPublicUrl.replace(/\/$/, "")}/objects/tasks`,
    siteVisits: null, // Google Analytics is not connected yet
  };
}
