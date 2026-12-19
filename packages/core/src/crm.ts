import type { ProcessDeps } from "./intake";
import { normaliseDomain, normaliseEmail } from "./identity";
import type { NoteTarget, TwentyCompany, TwentyNote, TwentyPerson } from "./twenty";

/**
 * Everyday CRM edits made by a person in Prodtus One (master workbench, M1).
 *
 * Rules (ADR 0010):
 * - Every edit is compare-and-set: the form sends the value it showed (`from`) with the new one
 *   (`to`). If X3 holds something else now, nothing is written and the person sees the current value.
 * - Creates dedupe on the identity key only (website domain for companies, email for people),
 *   never on name.
 * - Success is reported only after X3 is read back and holds the new values.
 * - Each changed field gets a field_provenance row (source_system "prodtus_one").
 */

export type FieldType = "text" | "longtext" | "number" | "url" | "email" | "phone" | "company";
export type FieldSpec = {
  key: string;
  label: string;
  type: FieldType;
  /** Needs the Prodtus custom fields in X3 (scripts/setup-twenty.mjs). */
  custom?: boolean;
  required?: boolean;
  get: (r: Record<string, unknown>) => string;
  /** Writes the value into `patch`, merging composite fields with the record's current value. */
  set: (patch: Record<string, unknown>, value: string, r: Record<string, unknown>) => void;
};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const plain = (key: string, label: string, type: FieldType = "text", custom = false): FieldSpec => ({
  key,
  label,
  type,
  custom,
  get: (r) => s(r[key]),
  set: (p, v) => {
    p[key] = type === "number" ? (v === "" ? null : Number(v)) : v;
  },
});
/** A field inside a composite (links, emails, phones, full name). */
const nested = (key: string, label: string, parent: string, child: string, type: FieldType = "text", required = false): FieldSpec => ({
  key,
  label,
  type,
  required,
  get: (r) => s(obj(r[parent])[child]),
  set: (p, v, r) => {
    p[parent] = { ...obj(r[parent]), ...obj(p[parent]), [child]: v };
  },
});

export const COMPANY_FIELDS: FieldSpec[] = [
  { ...plain("name", "Name"), required: true },
  {
    ...nested("website", "Website", "domainName", "primaryLinkUrl", "url", true),
    set: (p, v, r) => {
      p.domainName = { ...obj(r.domainName), primaryLinkUrl: v };
    },
  },
  plain("employees", "Employees", "number"),
  plain("industry", "Industry", "text", true),
  plain("prodtusHqCountry", "HQ country", "text", true),
  nested("linkedin", "LinkedIn", "linkedinLink", "primaryLinkUrl", "url"),
  plain("prodtusDescription", "Description", "longtext", true),
];

export const PERSON_FIELDS: FieldSpec[] = [
  nested("firstName", "First name", "name", "firstName", "text", true),
  nested("lastName", "Last name", "name", "lastName"),
  nested("email", "Email", "emails", "primaryEmail", "email", true),
  nested("phone", "Phone", "phones", "primaryPhoneNumber", "phone"),
  plain("jobTitle", "Job title"),
  plain("city", "City"),
  nested("linkedin", "LinkedIn", "linkedinLink", "primaryLinkUrl", "url"),
  { ...plain("companyId", "Company", "company"), set: (p, v) => void (p.companyId = v === "" ? null : v) },
];

export type CrmKind = "company" | "person";
const specsFor = (deps: ProcessDeps, kind: CrmKind) => (kind === "company" ? COMPANY_FIELDS : PERSON_FIELDS).filter((f) => !f.custom || deps.twentyCustomFields);

/** Field values for the edit form. */
export function fieldValues(deps: ProcessDeps, kind: CrmKind, r: Record<string, unknown>) {
  return specsFor(deps, kind).map((f) => ({ key: f.key, label: f.label, type: f.type, required: !!f.required, value: f.get(r) }));
}

const UUID = /^[0-9a-f-]{36}$/i;

/** Cleans one value for its type. Returns an error message when it cannot be stored. */
export function cleanValue(f: FieldSpec, raw: unknown): { value: string } | { error: string } {
  const v = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : raw === null || raw === undefined ? "" : undefined;
  if (v === undefined) return { error: `${f.label}: not a text value.` };
  const max = f.type === "longtext" ? 4000 : 300;
  if (v.length > max) return { error: `${f.label}: longer than ${max} characters.` };
  if (v === "") return f.required ? { error: `${f.label} cannot be empty.` } : { value: "" };
  switch (f.type) {
    case "number":
      return /^\d{1,9}$/.test(v) ? { value: String(Number(v)) } : { error: `${f.label} must be a whole number.` };
    case "email": {
      const e = normaliseEmail(v);
      return e ? { value: e } : { error: `${f.label} is not a valid email address.` };
    }
    case "url": {
      if (f.key === "website") {
        const d = normaliseDomain(v);
        return d ? { value: `https://${d}` } : { error: "Website must be a domain like acme.com." };
      }
      const u = /^https?:\/\//i.test(v) ? v : `https://${v}`;
      try {
        new URL(u);
        return { value: u };
      } catch {
        return { error: `${f.label} is not a valid link.` };
      }
    }
    case "phone":
      return /^[+()\d\s.-]{5,30}$/.test(v) ? { value: v } : { error: `${f.label} is not a valid phone number.` };
    case "company":
      return UUID.test(v) ? { value: v } : { error: "Pick a company from the list." };
    default:
      return { value: v };
  }
}

/** Values compare after the same cleaning, so "acme.com" and "https://acme.com" are the same website. */
function comparable(f: FieldSpec, v: string): string {
  if (f.key === "website") return normaliseDomain(v) ?? v.trim().toLowerCase();
  if (f.type === "email") return normaliseEmail(v) ?? v.trim().toLowerCase();
  if (f.type === "url") return v.trim().replace(/\/$/, "").toLowerCase();
  return v.trim();
}

export type CrmOutcome = { ok: boolean; status: "done" | "rejected" | "failed"; message: string; result?: unknown };

type Ctx = { actor: string; requestId: string; now: Date };

async function load(deps: ProcessDeps, kind: CrmKind, id: string): Promise<Record<string, unknown> | undefined> {
  const r = kind === "company" ? await deps.twenty.getCompany(id) : await deps.twenty.getPerson(id);
  return r && !r.deletedAt ? (r as Record<string, unknown>) : undefined;
}

async function provenance(deps: ProcessDeps, kind: CrmKind, id: string, fields: string[], ctx: Ctx, ref: string) {
  const at = ctx.now.toISOString();
  for (const field of fields) {
    await deps.store.append("field_provenance", {
      entity_type: kind, canonical_record_id: id, field, source_system: "prodtus_one", source_ref: `${ref} by ${ctx.actor}`,
      observed_at: at, written_at: at, correlation_id: ctx.requestId,
    });
  }
}

/** Identity keys must stay unique: a new website or email may not belong to another record. */
async function identityClash(deps: ProcessDeps, kind: CrmKind, key: string, value: string, selfId?: string): Promise<string | undefined> {
  if (!value) return undefined;
  if (kind === "company" && key === "website") {
    const other = (await deps.twenty.findCompaniesByDomain(value)).find((c) => c.id !== selfId && !c.deletedAt);
    return other ? `${normaliseDomain(value)} already belongs to "${other.name ?? "another company"}" in X3.` : undefined;
  }
  if (kind === "person" && key === "email") {
    const other = (await deps.twenty.findPeopleByEmail(value)).find((p) => p.id !== selfId && !p.deletedAt);
    return other ? `${value} already belongs to ${personName(other) || "another contact"} in X3.` : undefined;
  }
  if (kind === "person" && key === "companyId") {
    const c = await deps.twenty.getCompany(value);
    return !c || c.deletedAt ? "That company is not in X3." : undefined;
  }
  return undefined;
}

/** Compare-and-set update of one company or contact. `changes` is {field: {from, to}}. */
export async function crmUpdate(deps: ProcessDeps, kind: CrmKind, id: string, changes: unknown, ctx: Ctx): Promise<CrmOutcome> {
  if (!UUID.test(id)) return { ok: false, status: "rejected", message: "Pick a record." };
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) return { ok: false, status: "rejected", message: "Nothing to change." };
  const specs = new Map(specsFor(deps, kind).map((f) => [f.key, f]));
  const record = await load(deps, kind, id);
  if (!record) return { ok: false, status: "rejected", message: `This ${kind === "company" ? "company" : "contact"} is not in X3 any more.` };

  const errors: string[] = [];
  const stale: Record<string, string> = {};
  const todo: Array<{ f: FieldSpec; to: string }> = [];
  for (const [key, ch] of Object.entries(changes as Record<string, unknown>)) {
    const f = specs.get(key);
    if (!f) {
      errors.push(`${key} cannot be edited here.`);
      continue;
    }
    const c = obj(ch);
    if (!("from" in c) || !("to" in c)) {
      errors.push(`${f.label}: send the value you saw and the new value.`);
      continue;
    }
    const cleaned = cleanValue(f, c.to);
    if ("error" in cleaned) {
      errors.push(cleaned.error);
      continue;
    }
    const current = f.get(record);
    if (comparable(f, current) !== comparable(f, s(c.from))) {
      stale[f.key] = current;
      continue;
    }
    if (comparable(f, current) !== comparable(f, cleaned.value)) todo.push({ f, to: cleaned.value });
  }
  if (errors.length) return { ok: false, status: "rejected", message: errors.join(" ") };
  if (Object.keys(stale).length) {
    const list = Object.entries(stale).map(([k, v]) => `${specs.get(k)!.label} is now "${v || "empty"}"`).join("; ");
    return { ok: false, status: "rejected", message: `Someone changed this in X3 while you were editing: ${list}. Nothing was saved; check and try again.`, result: { stale } };
  }
  if (!todo.length) return { ok: false, status: "rejected", message: "Nothing changed." };
  for (const { f, to } of todo) {
    const clash = await identityClash(deps, kind, f.key, to, id);
    if (clash) return { ok: false, status: "rejected", message: clash };
  }

  const patch: Record<string, unknown> = {};
  for (const { f, to } of todo) f.set(patch, to, record);
  if (kind === "company") await deps.twenty.updateCompany(id, patch);
  else await deps.twenty.updatePerson(id, patch);

  const after = await load(deps, kind, id);
  const missed = todo.filter(({ f, to }) => !after || comparable(f, f.get(after)) !== comparable(f, to)).map(({ f }) => f.label);
  if (missed.length) return { ok: false, status: "failed", message: `X3 did not keep: ${missed.join(", ")}. Reload to see what it holds.` };
  await provenance(deps, kind, id, todo.map(({ f }) => f.key), ctx, "edit");
  return {
    ok: true,
    status: "done",
    message: `Saved ${todo.map(({ f }) => f.label.toLowerCase()).join(", ")}.`,
    result: { id, fields: fieldValues(deps, kind, after!) },
  };
}

function personName(p: TwentyPerson) {
  return [p.name?.firstName, p.name?.lastName].filter(Boolean).join(" ");
}

/** Cleans a create form. Unknown keys are refused; empty optional fields are left out. */
function cleanForm(deps: ProcessDeps, kind: CrmKind, form: unknown): { values: Record<string, string> } | { error: string } {
  const specs = specsFor(deps, kind);
  const f = obj(form);
  const unknown = Object.keys(f).filter((k) => !specs.some((x) => x.key === k));
  if (unknown.length) return { error: `${unknown.join(", ")} cannot be set here.` };
  const values: Record<string, string> = {};
  const errors: string[] = [];
  for (const spec of specs) {
    const c = cleanValue(spec, f[spec.key]);
    if ("error" in c) errors.push(c.error);
    else if (c.value !== "") values[spec.key] = c.value;
  }
  return errors.length ? { error: errors.join(" ") } : { values };
}

/** Creates a company, deduplicated by website domain (never by name). */
export async function crmCreateCompany(deps: ProcessDeps, form: unknown, ctx: Ctx): Promise<CrmOutcome> {
  const c = cleanForm(deps, "company", form);
  if ("error" in c) return { ok: false, status: "rejected", message: c.error };
  const domain = normaliseDomain(c.values.website)!;
  const existing = (await deps.twenty.findCompaniesByDomain(domain)).filter((x) => !x.deletedAt);
  if (existing.length) {
    return { ok: false, status: "rejected", message: `${domain} is already in X3 as "${existing[0]!.name ?? domain}". Opened it instead.`, result: { existingId: existing[0]!.id } };
  }
  const patch: Record<string, unknown> = {};
  for (const spec of specsFor(deps, "company")) if (spec.key !== "name" && spec.key !== "website" && c.values[spec.key] !== undefined) spec.set(patch, c.values[spec.key]!, {});
  if (deps.twentyCustomFields) patch.prodtusSource = "prodtus_one";
  const created = await deps.twenty.createCompany({ name: c.values.name!, domain, extra: patch });
  const after = created?.id ? await load(deps, "company", created.id) : undefined;
  if (!after || normaliseDomain(s(obj(after.domainName).primaryLinkUrl)) !== domain) return { ok: false, status: "failed", message: "X3 did not confirm the new company. Search for it before trying again." };
  await provenance(deps, "company", created.id, Object.keys(c.values), ctx, "create");
  return { ok: true, status: "done", message: `Added ${c.values.name} to X3.`, result: { id: created.id } };
}

/** Creates a contact, deduplicated by email (never by name). */
export async function crmCreatePerson(deps: ProcessDeps, form: unknown, ctx: Ctx): Promise<CrmOutcome> {
  const c = cleanForm(deps, "person", form);
  if ("error" in c) return { ok: false, status: "rejected", message: c.error };
  const email = c.values.email!;
  const existing = (await deps.twenty.findPeopleByEmail(email)).filter((x) => !x.deletedAt);
  if (existing.length) return { ok: false, status: "rejected", message: `${email} is already in X3 as ${personName(existing[0]!) || "a contact"}. Opened it instead.`, result: { existingId: existing[0]!.id } };
  if (c.values.companyId) {
    const clash = await identityClash(deps, "person", "companyId", c.values.companyId);
    if (clash) return { ok: false, status: "rejected", message: clash };
  }
  const extra: Record<string, unknown> = {};
  for (const spec of specsFor(deps, "person")) {
    if (["firstName", "lastName", "email", "jobTitle", "companyId"].includes(spec.key) || c.values[spec.key] === undefined) continue;
    spec.set(extra, c.values[spec.key]!, {});
  }
  if (deps.twentyCustomFields) extra.prodtusSource = "prodtus_one";
  const created = await deps.twenty.createPerson({
    firstName: c.values.firstName!, lastName: c.values.lastName ?? "", email, jobTitle: c.values.jobTitle, companyId: c.values.companyId, extra,
  });
  const after = created?.id ? await load(deps, "person", created.id) : undefined;
  if (!after || normaliseEmail(s(obj(after.emails).primaryEmail)) !== email) return { ok: false, status: "failed", message: "X3 did not confirm the new contact. Search for it before trying again." };
  await provenance(deps, "person", created.id, Object.keys(c.values), ctx, "create");
  return { ok: true, status: "done", message: `Added ${[c.values.firstName, c.values.lastName].filter(Boolean).join(" ")} to X3.`, result: { id: created.id } };
}

/** Parses "company:<uuid>" or "person:<uuid>". */
export function parseTarget(ref: string): NoteTarget | undefined {
  const m = /^(company|person|opportunity):([0-9a-f-]{36})$/i.exec(ref.trim());
  return m ? { type: m[1]!.toLowerCase() as NoteTarget["type"], id: m[2]! } : undefined;
}

export function noteItem(n: TwentyNote) {
  return { id: n.id, title: n.title ?? "", body: n.bodyV2?.markdown ?? "", createdAt: n.createdAt ?? "", author: s(obj(n.createdBy).name) };
}

/** Adds a note to a company or contact. A note that cannot be attached is removed again. */
export async function noteCreate(deps: ProcessDeps, targetRef: string, payload: Record<string, unknown>, ctx: Ctx): Promise<CrmOutcome> {
  const target = parseTarget(targetRef);
  if (!target || target.type === "opportunity") return { ok: false, status: "rejected", message: "Pick a company or contact." };
  const body = typeof payload.body === "string" ? payload.body.trim() : "";
  if (!body) return { ok: false, status: "rejected", message: "Write something first." };
  if (body.length > 10000) return { ok: false, status: "rejected", message: "Notes are limited to 10,000 characters." };
  const exists = await load(deps, target.type, target.id);
  if (!exists) return { ok: false, status: "rejected", message: "That record is not in X3 any more." };
  const firstLine = body.split("\n", 1)[0]!.replace(/^#+\s*/, "");
  const title = (typeof payload.title === "string" && payload.title.trim()) || (firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine);
  // X3 stores markdown, where a single line break is not a new line: keep each line a paragraph.
  const markdown = body.split(/\n+/).map((l) => l.trimEnd()).filter(Boolean).join("\n\n");
  const note = await deps.twenty.createNote({ title: title.slice(0, 120), markdown: `${markdown}\n\n_Added in Prodtus One by ${ctx.actor}_` });
  try {
    await deps.twenty.addNoteTarget(note.id, target);
  } catch (e) {
    await deps.twenty.deleteNote(note.id).catch(() => undefined);
    return { ok: false, status: "failed", message: `X3 could not attach the note (${(e as Error).message}). Nothing was saved.` };
  }
  const notes = await deps.twenty.listNotes(target);
  const saved = notes.find((n) => n.id === note.id);
  if (!saved) return { ok: false, status: "failed", message: "X3 did not confirm the note. Reload before trying again." };
  return { ok: true, status: "done", message: "Note added.", result: noteItem(saved) };
}

export function contactSummary(p: TwentyPerson, publicUrl: string, companies: Map<string, TwentyCompany> = new Map()) {
  const company = p.companyId ? companies.get(p.companyId) : undefined;
  return {
    id: p.id,
    name: personName(p) || "(no name)",
    email: p.emails?.primaryEmail ?? "",
    title: p.jobTitle ?? "",
    city: s(p.city),
    companyId: p.companyId ?? "",
    company: company?.name ?? "",
    doNotContact: s(p.prodtusDoNotContact),
    source: s(p.prodtusSource),
    updatedAt: s(p.updatedAt),
    url: `${publicUrl.replace(/\/$/, "")}/object/person/${p.id}`,
  };
}
