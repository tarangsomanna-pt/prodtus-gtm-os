import { normaliseDomain } from "./identity";
import { coreName, type NewsItem } from "./webEnrich";

/** Signal ageing and the signals-first start of the GTM flow (ADR 0015). Pure functions only. */

export type SignalType = "HIRING" | "FUNDING" | "YC_BATCH" | "LAUNCH" | "EXPANSION" | "NEW_LEADER" | "OTHER";
export type Category = "FUNDED" | "HIRING" | "NEW_LEADER" | "LAUNCH_EXPANSION" | "NO_TOOL" | "GOOD_FIT";
export type Freshness = "NEW" | "CURRENT" | "AGEING" | "EXPIRED";

/** Days a signal stays useful, by type. The owner can change these in the Hive node's SETTINGS. */
export const DEFAULT_SHELF_LIFE: Record<SignalType, number> = { HIRING: 45, FUNDING: 180, YC_BATCH: 180, LAUNCH: 60, EXPANSION: 90, NEW_LEADER: 90, OTHER: 30 };
const STRENGTH: Record<string, number> = { STRONG: 10, FRESH: 8, MEDIUM: 5, LIGHTER: 2 };
const DAY = 86_400_000;
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
/**
 * When the event itself happened. Imported rows carry the day somebody looked ("Seen 21 Dec 2026") as the
 * signal date while the text names the real one ("announced 9 Nov 2026"), so the earliest full date in the
 * text wins when it is before the stored date. "Seen" and "founded" dates are not events.
 */
export function eventDate(summary: string, signalDate: string): string {
  const stored = s(signalDate).slice(0, 10);
  const limit = Date.parse(stored) || Infinity;
  let best = Infinity;
  for (const m of summary.matchAll(new RegExp(`(\\bseen\\s+|\\bfounded\\s+(?:on\\s+)?|\\bpublished\\s+)?\\b(\\d{1,2})\\s+(${MONTHS})[a-z]*\\.?,?\\s+(20\\d\\d)\\b`, "gi"))) {
    if (m[1]) continue;
    const t = Date.parse(`${m[2]} ${m[3]} ${m[4]} UTC`);
    if (Number.isFinite(t) && t <= limit && t < best) best = t;
  }
  if (Number.isFinite(best)) return new Date(best).toISOString().slice(0, 10);
  if (stored) return stored;
  // Month or year only ("in July 2026", "In 2025"): the middle of the month, the end of the year.
  const text = summary.replace(new RegExp(`\\b(seen|founded|published)\\s+(on\\s+|in\\s+)?(\\d{1,2}\\s+)?((${MONTHS})[a-z]*\\s+)?20\\d\\d`, "gi"), "");
  const month = text.match(new RegExp(`\\b(${MONTHS})[a-z]*\\.?\\s+(20\\d\\d)\\b`, "i"));
  if (month) return new Date(`15 ${month[1]} ${month[2]} UTC`).toISOString().slice(0, 10);
  const year = text.match(/\bin (20\d\d)\b/i);
  return year ? `${year[1]}-12-31` : "";
}

export type SignalLike = { [k: string]: unknown; signalType?: string[] | null; strength?: string | null; signalDate?: string | null; summary?: string | null; name?: string | null; signalStatus?: string | null; createdAt?: string };

/** A job that is still listed is news today, whatever day it was posted. */
const isOpenNow = (sig: SignalLike) => (sig.signalType ?? []).includes("HIRING");

export function ageSignal(sig: SignalLike, today: string, shelf: Partial<Record<SignalType, number>> = {}): { ageDays: number; freshness: Freshness; signalScore: number; dated: boolean; expiresOn: string } {
  const life = { ...DEFAULT_SHELF_LIFE, ...shelf };
  const types = (sig.signalType ?? []) as SignalType[];
  const days = Math.max(...(types.length ? types : (["OTHER"] as SignalType[])).map((t) => life[t] ?? life.OTHER));
  const event = eventDate(s(sig.summary), s(sig.signalDate));
  const known = !!event && event <= today;
  const from = known ? event : s(sig.createdAt).slice(0, 10) || today; // no date anywhere: count from the day it was found
  const ageDays = Math.max(0, Math.round((Date.parse(today) - Date.parse(from)) / DAY));
  const share = ageDays / days;
  const freshness: Freshness = share > 1 ? "EXPIRED" : share > 2 / 3 ? "AGEING" : share > 1 / 4 ? "CURRENT" : "NEW";
  // Full strength on day 0, half at the end of the shelf life, nothing after it.
  const signalScore = share > 1 ? 0 : Math.round((STRENGTH[s(sig.strength)] ?? 3) * (1 - share / 2) * (known || isOpenNow(sig) ? 1 : 0.5) * 10) / 10;
  return { ageDays, freshness, signalScore, dated: known || isOpenNow(sig), expiresOn: new Date(Date.parse(from) + days * DAY).toISOString().slice(0, 10) };
}

export const GTM_ROLE = /\b(sales|revenue|rev\s?ops|revops|gtm|go-to-market|account executive|account manager|business development|bdr|sdr|growth|partnerships|customer success|crm)\b/i;

/** Campaign categories a signal can start. A hiring signal counts only for sales, growth or RevOps roles. */
export function categoriesOf(sig: SignalLike): Category[] {
  const out: Category[] = [];
  for (const t of sig.signalType ?? []) {
    if (t === "FUNDING" || t === "YC_BATCH") out.push("FUNDED");
    else if (t === "HIRING" && GTM_ROLE.test(s(sig.summary))) out.push("HIRING");
    else if (t === "NEW_LEADER") out.push("NEW_LEADER");
    else if (t === "LAUNCH" || t === "EXPANSION") out.push("LAUNCH_EXPANSION");
  }
  return [...new Set(out)];
}

// ── Signals first: news to company ───────────────────────────────────────────────────────────────

const UAE = /\b(uae|u\.a\.e|united arab emirates|dubai|abu dhabi|sharjah|difc|adgm|hub71)\b/i;
const INDIA = /\b(india|indian|bengaluru|bangalore|mumbai|delhi|gurugram|gurgaon|noida|hyderabad|chennai|pune|kolkata|ahmedabad|kochi|jaipur)\b/i;
export function countryFromText(t: string): "United Arab Emirates" | "India" | undefined {
  const u = t.search(UAE), i = t.search(INDIA);
  if (u < 0 && i < 0) return undefined;
  return i < 0 || (u >= 0 && u <= i) ? "United Arab Emirates" : "India";
}
export const SOFTWARE = /\b(saas|software|platform|ai|agentic|cloud|api|automation|crm|devtool|developer tools?|cybersecurity|analytics|b2b tech|enterprise tech|fintech infrastructure|hr ?tech|martech|proptech software)\b/i;

const FUND_VERB = "raises|raised|secures|secured|bags|bagged|closes|closed|lands|landed|nabs|receives|attracts|announces|unveils";
const LEAD_VERB = "appoints|names|hires|ropes in|onboards";
const LAUNCH_VERB = "launches|unveils|rolls out";
const EXPAND_VERB = "expands|enters|opens|sets up";
const MONEY = /(\$|₹|\brs\.?\s?\d|\binr\b|\busd\b|\baed\b|\bdh\s?\d|\d+(\.\d+)?\s?(k|m|mn|million|cr|crore|lakh|bn|billion)\b|\bseed\b|\bseries [a-e]\b|\bpre-series\b|\bangel\b)/i;
/** Investors' own funds, stock-market listings, round-ups and rumours. */
const NOT_A_COMPANY_ROUND = /\b(fund (i{1,3}|iv|v|\d)|(first|second|third|new|debut) fund|venture capital fund|ipo|drhp|startups? (raised|funding)|funding (wrap|tracker|and acquisitions)|roundup|in talks|set to raise|to raise|this week)\b/i;
/** Rounds of $100M and up: far past the 10 to 30 people we look for. */
const TOO_BIG = /(\$|usd\s?)\s?\d{3,}(\.\d+)?\s?(m|mn|million)\b|\d\s?(b|bn|billion)\b/i;
/** The headline itself has to point at the UAE or India: search feeds for a country also carry everybody else's news. */
const countryInHeadline = (t: string) => countryFromText(t) ?? (/₹|\brs\.?\s?\d|\b(crore|lakh|inr)\b|\d\s?cr\b/i.test(t) ? "India" : /\b(aed|emirat\w*|hub71|difc|adgm)\b|\bdhs?\s?\d/i.test(t) ? "United Arab Emirates" : undefined);
/** Founder profiles ("19-year-old raises…", "Meet the entrepreneur who raised…") name no company. */
const NOT_A_NAME = /year-old|\b(who|entrepreneur|founder|duo)$|^(and|he|she|they|it|student|dropout)$/i;
const FROM_ELSEWHERE = /^(\W*)(saudi|riyadh|egypt|cairo|morocc|jordan|kuwait|qatar|bahrain|oman|lebanon|pakistan|turk|israel|singapore|london|uk|us|american|british|chinese|african|nigeria|kenya)/i;
const LEADER = /\b(chief|ceo|cro|cto|cpo|cmo|vp|vice president|head of|president|country (head|manager)|managing director)\b/i;
const GENERIC = new Set("the exclusive breaking uae uae's dubai dubai's india india's indian abu dhabi saudi mena bengaluru mumbai delhi pune hyderabad chennai startup start-up startups platform firm company maker provider saas ai fintech edtech healthtech proptech agritech insurtech b2b tech software enterprise deeptech cybersecurity based ex-google how why".split(" "));

/** The name just before the verb: "Dubai-based SaaS startup Acme Labs raises" gives "Acme Labs". */
export function subjectName(before: string): string {
  const words = before.replace(/’/g, "'").replace(/^.*'s\s+/, "").replace(/["“”‘]/g, "").replace(/^.*-backed\s+/i, "").replace(/^[^:]{0,30}:\s*/, "").trim().split(/\s+/);
  const run: string[] = [];
  for (let i = words.length - 1; i >= 0 && run.length < 4; i--) {
    const w = words[i]!.replace(/,$/, "");
    if (!/^[A-Z0-9]|^[a-z]+[A-Z]|\.[a-z]{2,3}$/.test(w) && !(run.length === 0 && /^[a-z][\w.]+$/.test(w) && !GENERIC.has(w))) break;
    if (/-based$/i.test(w)) break;
    run.unshift(w);
    if (!/^[A-Z0-9]/.test(w) && !/[A-Z.]/.test(w)) break;
  }
  while (run.length && GENERIC.has(run[0]!.toLowerCase())) run.shift();
  while (run.length && GENERIC.has(run[run.length - 1]!.toLowerCase()) && run.length > 1 && /^(startup|platform|firm|company|maker|provider)$/i.test(run[run.length - 1]!)) run.pop();
  return run.join(" ").replace(/'s$/i, "").trim();
}

export type FoundSignal = { company: string; type: SignalType; title: string; link: string; date: string; country?: string; software: boolean };

/** One news item to a signal. Undefined when it does not clearly say who did what. */
export function signalFromNews(item: NewsItem & { description?: string }, feed: { country?: string; search?: boolean }): FoundSignal | undefined {
  const title = (item.title.split("\n")[0] ?? "").replace(/\s+-\s+[^-]{2,40}$/, "").trim();
  const t = Date.parse(item.pubDate);
  if (!title || !Number.isFinite(t) || NOT_A_COMPANY_ROUND.test(title) || TOO_BIG.test(title) || FROM_ELSEWHERE.test(title)) return undefined;
  const text = `${title} ${s(item.description).replace(/<[^>]+>/g, " ")}`;
  let type: SignalType | undefined, company = "";
  const cut = (verbs: string) => title.match(new RegExp(`^(.{2,90}?)\\s+(?:${verbs})\\b(.*)$`, "i"));
  let m = cut(FUND_VERB);
  if (m && MONEY.test(m[2] ?? "")) { type = "FUNDING"; company = subjectName(m[1]!); }
  if (!type && (m = cut(LEAD_VERB)) && LEADER.test(m[2] ?? "")) { type = "NEW_LEADER"; company = subjectName(m[1]!); }
  if (!type && (m = cut(EXPAND_VERB)) && /\b(office|market|operations|middle east|gcc|uae|dubai|india)\b/i.test(m[2] ?? "")) { type = "EXPANSION"; company = subjectName(m[1]!); }
  if (!type && (m = cut(LAUNCH_VERB)) && SOFTWARE.test(m[2] ?? "")) { type = "LAUNCH"; company = subjectName(m[1]!); }
  if (!type) {
    const led = title.match(/\b(?:leads?|led)\b.{2,40}\bround (?:in|of|for)\s+(.{2,70})$/i);
    if (led && MONEY.test(title)) (type = "FUNDING"), (company = subjectName(led[1]!));
  }
  if (!type || !/[a-z]/i.test(company) || NOT_A_NAME.test(company) || coreName(company).replace(/[^a-z0-9]/g, "").length < 3) return undefined;
  return { company, type, title: title.slice(0, 280), link: item.link, date: new Date(t).toISOString().slice(0, 10), country: feed.search ? countryInHeadline(title) : countryFromText(text) ?? feed.country, software: SOFTWARE.test(text) };
}

const NOT_COMPANY_SITE = /(facebook|twitter|x|linkedin|instagram|youtube|t|google|apple|whatsapp|telegram|medium|crunchbase|wikipedia|bit|goo|wp|wordpress|gravatar|feedburner|tracxn)\.(com|co|me|org|ly|gl)$/i;
/**
 * The company's site as linked from the article. The host must contain the company's own name, so a
 * sponsor, an investor or the news site itself is never taken. No link means a person adds the website.
 */
export function companySiteInArticle(html: string, company: string, articleUrl: string): string | undefined {
  const want = coreName(company).replace(/[^a-z0-9]/g, "");
  if (want.length < 4) return undefined;
  const own = normaliseDomain(articleUrl);
  const hosts = new Set<string>();
  for (const m of html.matchAll(/href=["'](https?:\/\/[^"'#\s]+)["']/gi)) {
    const d = normaliseDomain(m[1]);
    if (!d || d === own || NOT_COMPANY_SITE.test(d)) continue;
    const label = d.split(".").slice(0, -1).join("").replace(/[^a-z0-9]/g, "");
    if (label.includes(want) && label.length <= want.length + 8) hosts.add(d);
  }
  return hosts.size === 1 ? [...hosts][0] : undefined;
}
