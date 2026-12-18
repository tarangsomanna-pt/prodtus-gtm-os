import { z } from "zod";

/** Max accepted request body, in bytes. Apps Script sends one row (or a small batch) at a time. */
export const MAX_BODY_BYTES = 64 * 1024;
export const SCHEMA_VERSION = "1.0";

const trimmed = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) =>
  trimmed(max)
    .optional()
    .transform((v) => (v === undefined || v === "" ? undefined : v));

/** The business fields an intake row may carry. Unknown keys are rejected so the payload stays minimal. */
export const IntakeRowData = z
  .object({
    company_name: optionalText(200),
    website: optionalText(500),
    contact_name: optionalText(200),
    contact_email: optionalText(320),
    contact_title: optionalText(200),
    source_note: optionalText(1000),
  })
  .strict();
export type IntakeRowData = z.infer<typeof IntakeRowData>;

export const SheetSource = z
  .object({
    system: z.literal("google_sheets"),
    spreadsheet_id: z.string().min(10).max(200),
    sheet_id: z.number().int().nonnegative(),
    sheet_name: z.string().min(1).max(200),
    row_number: z.number().int().positive().optional(),
    record_id: z.string().uuid(),
  })
  .strict();
export type SheetSource = z.infer<typeof SheetSource>;

export const EnvelopeV1 = z
  .object({
    schema_version: z.literal(SCHEMA_VERSION),
    event_id: z.string().uuid(),
    event_type: z.enum(["google_sheets.row_submitted", "google_sheets.row_reconciled"]),
    source: SheetSource,
    occurred_at: z.string().datetime({ offset: true }),
    actor: z.object({ email: z.string().email().max(320).optional() }).strict().optional(),
    data: IntakeRowData,
    content_hash: z.string().regex(/^[0-9a-f]{64}$/),
    idempotency_key: z.string().min(10).max(400),
  })
  .strict();
export type EnvelopeV1 = z.infer<typeof EnvelopeV1>;

export type ParseResult =
  | { ok: true; envelope: EnvelopeV1 }
  | { ok: false; reason: string; details?: string[] };

export function parseEnvelope(json: unknown): ParseResult {
  const r = EnvelopeV1.safeParse(json);
  if (!r.success) {
    return {
      ok: false,
      reason: "schema_invalid",
      details: r.error.issues.slice(0, 10).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    };
  }
  return { ok: true, envelope: r.data };
}
