/**
 * Email branding for the mail relay (ADR 0012). X3 (Twenty), Hive (n8n) and Prodtus One (Appsmith)
 * send their own invite and notification emails with vendor names, logos and links. The apps are not
 * patched: their SMTP goes to infra/mail-relay, which runs every message through brandEmail() and then
 * hands it to the real relay (Brevo). Rules only touch text, logo images and vendor links.
 */

export type MailTool = "x3" | "hive" | "one";

type ToolBrand = {
  name: string;
  vendor: RegExp; // vendor product name in visible text
  logoUrl: string;
  logoRatio: number; // width / height of the on-light lockup
  imgMatch: RegExp; // vendor logo <img> (alt or src)
};

export const MAIL_BRANDS: Record<MailTool, ToolBrand> = {
  x3: {
    name: "X3",
    vendor: /\bTwenty(?:\.com)?\b(?!-)/g,
    logoUrl: "https://x3.prodtus.com/__prodtus/tools/x3/x3_lockup_on_light.png",
    logoRatio: 252 / 96,
    imgMatch: /twenty/i,
  },
  hive: {
    name: "Hive",
    vendor: /\bn8n(?:\.io)?\b/gi,
    logoUrl: "https://hive.prodtus.com/__prodtus/tools/hive/hive_lockup_on_light.png",
    logoRatio: 307 / 96,
    imgMatch: /n8n/i,
  },
  one: {
    name: "Prodtus One",
    vendor: /\bAppsmith\b/g,
    logoUrl: "https://one.prodtus.com/__prodtus/tools/one/one_lockup_on_light.png",
    logoRatio: 316 / 96,
    imgMatch: /appsmith/i,
  },
};

const VENDOR_HOSTS = /^https?:\/\/(?:[\w-]+\.)*(?:twenty\.com|n8n\.io|n8n\.cloud|appsmith\.com|youtube\.com|youtu\.be)\b[^"' )]*|^https?:\/\/github\.com\/(?:twentyhq|n8n-io|appsmithorg)\b[^"' )]*/i;
const VENDOR_URL_IN_TEXT = /https?:\/\/(?:(?:[\w-]+\.)*(?:twenty\.com|n8n\.io|n8n\.cloud|appsmith\.com)|github\.com\/(?:twentyhq|n8n-io|appsmithorg))[^\s)>"']*/gi;
const HOME = "https://prodtus.com";
const LOGO_HEIGHT = 32;

/** Which tool sent this email, from vendor markers in the content. */
export function detectMailTool(m: { subject?: string; html?: string; text?: string }): MailTool | undefined {
  const all = `${m.subject ?? ""}\n${m.html ?? ""}\n${m.text ?? ""}`;
  if (/Twenty email|twenty\.com|What is Twenty\?|on Twenty\b/i.test(all)) return "x3";
  if (/\bn8n\b|cid:n8n-logo/i.test(all)) return "hive";
  if (/appsmith/i.test(all)) return "one";
  return undefined;
}

function renameText(s: string): string {
  let out = s;
  for (const b of Object.values(MAIL_BRANDS)) out = out.replace(b.vendor, b.name);
  return out
    .replace(/Hive GmbH, Novalisstraße 10, 10115 Berlin, Germany/g, "Prodtus")
    .replace(/Hive GmbH, all rights reserved/g, "Prodtus")
    .replace(/Hive GmbH/g, "Prodtus");
}

/** Subject or plain-text body: names and vendor URLs. */
export function brandText(s: string): string {
  return renameText(s.replace(VENDOR_URL_IN_TEXT, HOME));
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
function setAttr(tag: string, name: string, value: string): string {
  const v = value.replace(/"/g, "&quot;");
  return attr(tag, name) ? tag.replace(new RegExp(`(\\s${name}\\s*=\\s*)("[^"]*"|'[^']*')`, "i"), `$1"${v}"`) : tag.replace(/^<(\w+)/, `<$1 ${name}="${v}"`);
}

function brandImg(tag: string, tool: MailTool | undefined): { tag: string; droppedCid?: string } {
  const src = attr(tag, "src")?.[2] ?? attr(tag, "src")?.[3] ?? "";
  const alt = attr(tag, "alt")?.[2] ?? attr(tag, "alt")?.[3] ?? "";
  const hit = (Object.keys(MAIL_BRANDS) as MailTool[]).find((k) => MAIL_BRANDS[k].imgMatch.test(`${alt} ${src}`));
  const key = hit ?? (tool && VENDOR_HOSTS.test(src) ? tool : undefined);
  if (!key) return { tag };
  const b = MAIL_BRANDS[key];
  let t = setAttr(tag, "src", b.logoUrl);
  t = setAttr(t, "alt", b.name);
  t = setAttr(t, "height", String(LOGO_HEIGHT));
  t = setAttr(t, "width", String(Math.round(LOGO_HEIGHT * b.logoRatio)));
  // Inline styles like width:100% would stretch the lockup.
  const style = attr(t, "style")?.[2];
  if (style !== undefined) t = setAttr(t, "style", style.replace(/(^|;)\s*(width|height)\s*:[^;]*/gi, "").replace(/^;+/, ""));
  return { tag: t, droppedCid: src.startsWith("cid:") ? src.slice(4) : undefined };
}

/** Twenty's "What is Twenty?" blurb and its footer (vendor links and address) become one Prodtus line. */
const TWENTY_FOOTER = /<h3[^>]*>\s*What is Twenty\?\s*<\/h3>[\s\S]*?San Francisco \/ Paris<\/p>(?:\s*<\/td>\s*<\/tr>\s*<\/tbody>\s*<\/table>)?/i;

export function footerHtml(tool: MailTool): string {
  return `<p style="font-size:12px;line-height:20px;font-weight:400;color:#8a8f87;margin:24px 0 12px 0">Sent by ${MAIL_BRANDS[tool].name}, part of the <a href="${HOME}" style="color:#5F7D00;text-decoration:none">Prodtus</a> workspace.</p>`;
}

export type BrandedMail = { subject: string; html?: string; text?: string; tool?: MailTool; droppedCids: string[] };

export function brandEmail(m: { subject?: string; html?: string; text?: string }): BrandedMail {
  const tool = detectMailTool(m);
  const droppedCids: string[] = [];
  // Mail that no tool template produced (e.g. a workflow's own email) passes through untouched.
  if (!tool) return { subject: m.subject ?? "", html: m.html, text: m.text, tool, droppedCids };
  let html = m.html;
  if (html !== undefined) {
    if (tool === "x3") html = html.replace(TWENTY_FOOTER, footerHtml("x3"));
    let inRaw = false;
    html = html
      .split(/(<[^>]+>)/)
      .map((part) => {
        if (!part.startsWith("<")) return inRaw ? part : renameText(part);
        if (/^<(style|script)\b/i.test(part)) inRaw = true;
        else if (/^<\/(style|script)\s*>/i.test(part)) inRaw = false;
        if (/^<img\b/i.test(part)) {
          const r = brandImg(part, tool);
          if (r.droppedCid) droppedCids.push(r.droppedCid);
          return r.tag;
        }
        let t = part;
        const href = attr(t, "href");
        if (href && VENDOR_HOSTS.test(href[2] ?? href[3] ?? "")) t = setAttr(t, "href", HOME);
        for (const a of ["alt", "title"]) {
          const v = attr(t, a);
          if (v) t = setAttr(t, a, renameText(v[2] ?? v[3] ?? ""));
        }
        return t;
      })
      .join("");
  }
  return {
    subject: brandText(m.subject ?? ""),
    html,
    text: m.text === undefined ? undefined : brandText(m.text),
    tool,
    droppedCids,
  };
}
