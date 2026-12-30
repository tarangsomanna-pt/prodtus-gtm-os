import type { Category } from "./gtmSignals";

/**
 * Starting content (ADR 0015). The 4 mails go to Boomerang as a draft sequence per category; the LinkedIn,
 * WhatsApp and call steps go to X3 as campaign steps. Each is written once, when missing. After that people
 * edit mails in Boomerang and steps in X3. Boomerang refuses to start a sequence that still says [Placeholder.
 */
export type ManualChannel = "LINKEDIN_CONNECT" | "LINKEDIN_MESSAGE" | "WHATSAPP" | "CALL";
export type StepSeed = { day: number; channel: ManualChannel; label: string; founder: string; sales: string; tech: string };
export type MailSeed = { step_number: number; subject: string; body_html: string; delay_hours: number };
export type CampaignSeed = { category: Category; name: string; who: string; priority: number; daily: number; steps: StepSeed[]; mails: MailSeed[] };

const HOOK: Record<Category, string> = {
  FUNDED: "mention the round",
  HIRING: "mention the role they are hiring for",
  NEW_LEADER: "mention the new leader",
  LAUNCH_EXPANSION: "mention the launch or new market",
  NO_TOOL: "mention that no CRM or sales tool was seen on their website",
  GOOD_FIT: "mention what they sell",
};
const ANGLE = {
  founder: "[Placeholder: why this matters to a founder now]",
  sales: "[Placeholder: why this matters to someone who owns the sales number]",
  tech: "[Placeholder: why this matters to someone who owns product or systems]",
};
const three = (f: (a: string) => string) => ({ founder: f(ANGLE.founder), sales: f(ANGLE.sales), tech: f(ANGLE.tech) });

/** Days between mails: 0, 3, 7 and 14 after the person starts. Fields in {{ }} are filled by Boomerang. */
export function mailsFor(c: Category): MailSeed[] {
  const p = (...lines: string[]) => lines.map((l) => `<p>${l}</p>`).join("");
  const link = '<a href="https://prodtus.com/">[Placeholder link text]</a>';
  return [
    { step_number: 0, delay_hours: 0, subject: "[Placeholder subject about {{company}}]", body_html: p("Hi {{first_name}},", `[Placeholder opening: ${HOOK[c]}] {{signal_line}}`, "[Placeholder: the one problem we solve]", "[Placeholder ask]") },
    { step_number: 1, delay_hours: 72, subject: "[Placeholder follow-up subject]", body_html: p("Hi {{first_name}},", "[Placeholder: one useful point or short example]", link) },
    { step_number: 2, delay_hours: 96, subject: "[Placeholder proof subject]", body_html: p("Hi {{first_name}},", "[Placeholder: a result from a similar company]", link) },
    { step_number: 3, delay_hours: 168, subject: "[Placeholder closing subject]", body_html: p("Hi {{first_name}},", "[Placeholder: polite close, leave the door open]") },
  ];
}

function steps(c: Category): StepSeed[] {
  const h = `[Placeholder: ${HOOK[c]}] {{signal_line}}`;
  const all: Record<ManualChannel, Omit<StepSeed, "day">> = {
    LINKEDIN_CONNECT: { channel: "LINKEDIN_CONNECT", label: "LinkedIn request", ...three(() => `Hi {{first_name}}, ${h}`) },
    LINKEDIN_MESSAGE: { channel: "LINKEDIN_MESSAGE", label: "LinkedIn message", ...three((a) => `Hi {{first_name}}, thanks for connecting. ${a}`) },
    WHATSAPP: { channel: "WHATSAPP", label: "WhatsApp", ...three(() => "Hi {{first_name}}, {{sender}} here. [Placeholder: short note that refers to the email]") },
    CALL: { channel: "CALL", label: "Call", ...three((a) => `Talking points:\n- ${h}\n- ${a}\n- [Placeholder question to open with]`) },
  };
  const plan: Array<[number, ManualChannel]> =
    c === "GOOD_FIT" ? [[1, "LINKEDIN_CONNECT"], [8, "LINKEDIN_MESSAGE"]]
    : c === "HIRING" ? [[1, "LINKEDIN_CONNECT"], [2, "CALL"], [5, "LINKEDIN_MESSAGE"], [10, "WHATSAPP"]]
    : [[1, "LINKEDIN_CONNECT"], [5, "LINKEDIN_MESSAGE"], [9, "WHATSAPP"], [11, "CALL"]];
  return plan.map(([day, k]) => ({ day, ...all[k] }));
}

export const CAMPAIGN_SEEDS: CampaignSeed[] = ([
  ["FUNDED", "Recently funded", "A funding round in the last 180 days, or a new Y Combinator batch."],
  ["HIRING", "Hiring for sales or RevOps", "An open sales, growth, customer success or RevOps role seen in the last 45 days."],
  ["NEW_LEADER", "New leader joined", "A new CEO, sales, product or technology leader in the last 90 days."],
  ["LAUNCH_EXPANSION", "Launch or expansion", "A launch in the last 60 days, or a new market in the last 90."],
  ["NO_TOOL", "No CRM or sales tool seen", "No live signal, and no CRM or sales tool was found on their website."],
  ["GOOD_FIT", "Good fit without a signal", "Right kind of company, nothing timely to mention. A lighter sequence."],
] as Array<[Category, string, string]>).map(([category, name, who], i) => ({ category, name, who, priority: i + 1, daily: 5, steps: steps(category), mails: mailsFor(category) }));

/** Fills {{name}} fields. A missing value becomes a visible [placeholder], never an empty gap. */
export function fill(text: string, v: Record<string, string>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => v[k] || `[${k.replace(/_/g, " ")} missing]`);
}
