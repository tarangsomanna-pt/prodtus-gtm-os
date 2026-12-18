import { createHash } from "node:crypto";
import type { IntakeRowData } from "./envelope";

/** Field order used for the canonical row representation. Must match google-apps-script/src/Envelope.gs. */
export const INTAKE_FIELDS = [
  "company_name",
  "website",
  "contact_name",
  "contact_email",
  "contact_title",
  "source_note",
] as const;

/**
 * Canonical JSON for a row: fields in INTAKE_FIELDS order, values trimmed, empty values omitted.
 * Both the Apps Script relay and the n8n reconciliation path hash this string, so the same row
 * content always yields the same idempotency key whichever path delivers it.
 */
export function canonicalRowJson(data: Partial<Record<string, unknown>>): string {
  const out: Record<string, string> = {};
  for (const f of INTAKE_FIELDS) {
    const v = data[f];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s !== "") out[f] = s;
  }
  return JSON.stringify(out);
}

export function contentHash(data: Partial<Record<string, unknown>>): string {
  return createHash("sha256").update(canonicalRowJson(data), "utf8").digest("hex");
}

export function idempotencyKey(p: { spreadsheetId: string; sheetId: number; recordId: string; contentHash: string }): string {
  return `${p.spreadsheetId}:${p.sheetId}:${p.recordId}:${p.contentHash.slice(0, 16)}`;
}

/** Webmail domains are never treated as a company's domain. */
const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "outlook.com", "hotmail.com", "live.com",
  "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "zoho.com", "rediffmail.com", "gmx.com",
]);

export function isFreemailDomain(domain: string): boolean {
  return FREEMAIL.has(domain.toLowerCase());
}

/**
 * Normalises a website or URL to a bare registrable-ish host: lowercase, no scheme, no "www.",
 * no path, port, query or trailing dot. Returns undefined when nothing usable remains.
 * It does not apply a public-suffix list: "shop.example.co.uk" stays as is.
 */
export function normaliseDomain(input: string | undefined | null): string | undefined {
  if (!input) return undefined;
  let s = String(input).trim().toLowerCase();
  if (!s) return undefined;
  if (s.includes("@")) s = s.slice(s.lastIndexOf("@") + 1);
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.split(/[/?#]/, 1)[0] ?? "";
  s = s.replace(/:\d+$/, "").replace(/\.$/, "");
  s = s.replace(/^www\d*\./, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return undefined;
  if (s.split(".").some((label) => label.startsWith("-") || label.endsWith("-") || label === "")) return undefined;
  return s;
}

/** Lowercases and trims an email; returns undefined if it is not a plausible address. */
export function normaliseEmail(input: string | undefined | null): string | undefined {
  if (!input) return undefined;
  const s = String(input).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return undefined;
  const domain = normaliseDomain(s.slice(s.lastIndexOf("@") + 1));
  if (!domain) return undefined;
  return `${s.slice(0, s.lastIndexOf("@"))}@${domain}`;
}

export function splitName(full: string | undefined): { firstName: string; lastName: string } {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1]! };
}

export type NormalisedIntake = {
  companyName?: string;
  domain?: string;
  contactName?: string;
  email?: string;
  title?: string;
  sourceNote?: string;
  /** Reasons the row cannot be processed automatically. Empty means it can. */
  problems: string[];
};

/**
 * Applies the matching rules: a company needs a usable domain (website first, otherwise the
 * contact's non-webmail email domain). Name alone is never enough to match or create.
 */
export function normaliseIntake(d: IntakeRowData): NormalisedIntake {
  const problems: string[] = [];
  const email = normaliseEmail(d.contact_email);
  if (d.contact_email && !email) problems.push("contact_email_invalid");

  let domain = normaliseDomain(d.website);
  if (d.website && !domain) problems.push("website_invalid");
  if (!domain && email) {
    const emailDomain = email.slice(email.indexOf("@") + 1);
    if (!isFreemailDomain(emailDomain)) domain = emailDomain;
  }
  if (!domain) problems.push("company_domain_missing");
  if (!d.company_name && !domain) problems.push("company_name_missing");

  return {
    companyName: d.company_name,
    domain,
    contactName: d.contact_name,
    email,
    title: d.contact_title,
    sourceNote: d.source_note,
    problems,
  };
}
