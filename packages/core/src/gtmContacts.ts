import { normaliseDomain, normaliseEmail, splitName } from "./identity";

/**
 * People and contact details a company publishes on its own site (ADR 0015). Free, no Claude, no guessing:
 * an email is only given to a person when the part before the @ is built from that person's name, and a new
 * person needs a name, a leadership title and a LinkedIn address that contains part of the name.
 */
export type BuyingRole = "FOUNDER_CEO" | "SALES_LEADER" | "TECH_PRODUCT" | "OTHER_LEADER";
export type SitePerson = { firstName: string; lastName: string; title: string; role: BuyingRole; linkedin?: string };

const decode = (t: string) => t.replace(/&amp;/g, "&").replace(/&nbsp;|&#160;/g, " ").replace(/&#39;|&rsquo;|&#8217;/g, "'").replace(/&#64;|&commat;/g, "@").replace(/&quot;/g, '"');

export function roleOf(title: string): BuyingRole | undefined {
  const t = title.toLowerCase();
  if (/\b(assistant|intern|associate|advisor|adviser|investor|board member|former|ex-)\b/.test(t)) return undefined;
  if (/\b(founder|co-?founder|ceo|chief executive|managing director)\b/.test(t)) return "FOUNDER_CEO";
  const lead = /\b(chief|head|vp|vice president|director|cro|cto|cpo|cio|cmo|coo|cfo)\b/.test(t);
  if (!lead) return undefined;
  if (/\b(sales|revenue|growth|business|commercial|cro|gtm|partnerships)\b/.test(t)) return "SALES_LEADER";
  if (/\b(technology|technical|product|engineering|it|cto|cpo|cio|information)\b/.test(t)) return "TECH_PRODUCT";
  return "OTHER_LEADER";
}

const isName = (t: string) => /^(?:(?:Dr|Mr|Ms)\.? )?[A-Z][\p{L}'’.-]+(?: [A-Z][\p{L}'’.-]*){1,3}$/u.test(t) && t.length <= 45 && !roleOf(t) && !/\b(Our|Team|About|Contact|Read|Learn|Meet|Privacy|Policy|Join|View|Book|Get|The|Linked|LinkedIn|Follow)\b/.test(t);
const plain = (t: string) => t.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** Cloudflare hides addresses as hex: first byte is the key. */
export function cfEmail(hex: string): string {
  const k = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ k);
  return out;
}

export function emailsOn(html: string, domain: string): string[] {
  const found = new Set<string>();
  const add = (e: string | undefined) => {
    const n = normaliseEmail(e);
    if (n && (n.endsWith(`@${domain}`) || domain.endsWith(`.${n.split("@")[1]}`))) found.add(n);
  };
  for (const m of html.matchAll(/data-cfemail="([0-9a-f]{8,})"/gi)) add(cfEmail(m[1]!));
  for (const m of decode(html).matchAll(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi)) add(m[0]);
  return [...found];
}

/** True when the mailbox name is built from the person's own name. */
export function emailBelongsTo(email: string, first: string, last: string): boolean {
  const local = (email.split("@")[0] ?? "").replace(/[._-]/g, "");
  const f = plain(first).split(/\s+/)[0]?.replace(/[^a-z]/g, "") ?? "", l = plain(last).split(/\s+/).pop()?.replace(/[^a-z]/g, "") ?? "";
  if (f.length < 3) return false;
  const forms = [f, ...(l.length >= 2 ? [f + l, f[0] + l, f + l[0], l + f] : [])];
  return forms.includes(local);
}

type Chunk = { text?: string; li?: string };
function chunks(html: string): Chunk[] {
  const body = html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ");
  const out: Chunk[] = [];
  for (const part of body.split(/(<[^>]+>)/)) {
    if (part.startsWith("<")) {
      const li = part.match(/href=["']https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^"'/?#\s]+)/i);
      if (li) out.push({ li: decodeURIComponent(li[1]!.replace(/%(?![0-9a-f]{2})/gi, "%25")) });
    } else {
      const text = decode(part).replace(/\s+/g, " ").trim();
      if (text) out.push({ text });
    }
  }
  return out;
}

export function peopleOn(html: string): SitePerson[] {
  const out = new Map<string, SitePerson>();
  const cs = chunks(html);
  cs.forEach((c, i) => {
    if (!c.li) return;
    // Nearest name before the link (or inside / just after it) that shares a part with the address.
    const near = [-1, 1, -2, 2, -3, -4, 3, -5, -6];
    const slug = plain(c.li).replace(/[^a-z]/g, "");
    const at = near.map((d) => i + d).find((j) => cs[j]?.text && isName(cs[j]!.text!) && plain(cs[j]!.text!).split(/[^a-z]+/).some((w) => w.length >= 3 && slug.includes(w)));
    if (at === undefined) return;
    const title = [at + 1, at + 2, at + 3, at - 1].map((j) => cs[j]?.text ?? "").find((t) => t.length <= 80 && roleOf(t));
    if (!title) return;
    const { firstName, lastName } = splitName(cs[at]!.text!.replace(/^(Dr|Mr|Ms)\.? /, ""));
    const p: SitePerson = { firstName, lastName, title, role: roleOf(title)!, linkedin: `https://www.linkedin.com/in/${c.li}` };
    if (!out.has(plain(cs[at]!.text!))) out.set(plain(cs[at]!.text!), p);
  });
  return [...out.values()];
}

/** Pages likely to name people, found from the home page's own links. */
export function contactPages(html: string, domain: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/href=["']([^"'#?\s]+)["']/gi)) {
    const h = m[1]!;
    const path = h.startsWith("/") && !h.startsWith("//") ? h : normaliseDomain(h) === domain ? h.replace(/^https?:\/\/[^/]+/i, "") : "";
    if (/^\/(?:[a-z-]+\/)?(about|about-us|team|our-team|leadership|company|contact|contact-us|people|founders)\/?$/i.test(path)) out.add(path);
  }
  const rank = (p: string) => (/team|leadership|people|founders/i.test(p) ? 0 : /about|company/i.test(p) ? 1 : 2);
  return [...out].sort((a, b) => rank(a) - rank(b)).slice(0, 4).map((p) => `https://${domain}${p}`);
}
