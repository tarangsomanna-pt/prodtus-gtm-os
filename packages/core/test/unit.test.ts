import { describe, expect, it } from "vitest";
import {
  COMPANY_POLICY,
  PERSON_POLICY,
  canonicalRowJson,
  contentHash,
  decideClaim,
  idempotencyKey,
  mergeFields,
  normaliseDomain,
  normaliseEmail,
  normaliseIntake,
  sign,
  verify,
  withRetry,
  type HttpResponse,
  type ReceiptRow,
} from "../src/index";

describe("HMAC", () => {
  // Vector computed independently with: printf '%s' '1797630000.{"hello":"world"}' | openssl dgst -sha256 -hmac 'test-secret-do-not-use'
  const VECTOR = "sha256=9118e1d6a8b7fa9c00ab8fa1b8a7c29125b6b7d5d3a476b7aeb9d67c15932a14";
  const body = '{"hello":"world"}';

  it("matches the openssl test vector", () => {
    expect(sign("test-secret-do-not-use", "1797630000", body)).toBe(VECTOR);
  });

  const headers = (sig = VECTOR, ts = "1797630000") => ({ "X-Prodtus-Timestamp": ts, "X-Prodtus-Signature": sig });

  it("accepts a valid signature within tolerance", () => {
    expect(verify({ headers: headers(), rawBody: body, secret: "test-secret-do-not-use", nowSeconds: 1797630100 })).toEqual({ ok: true, timestamp: 1797630000 });
  });
  it("rejects a bad signature", () => {
    expect(verify({ headers: headers("sha256=" + "0".repeat(64)), rawBody: body, secret: "test-secret-do-not-use", nowSeconds: 1797630000 })).toMatchObject({ ok: false, reason: "bad_signature" });
  });
  it("rejects a tampered body", () => {
    expect(verify({ headers: headers(), rawBody: body + " ", secret: "test-secret-do-not-use", nowSeconds: 1797630000 })).toMatchObject({ reason: "bad_signature" });
  });
  it("rejects stale and future timestamps", () => {
    expect(verify({ headers: headers(), rawBody: body, secret: "test-secret-do-not-use", nowSeconds: 1797630301 })).toMatchObject({ reason: "stale_timestamp" });
    expect(verify({ headers: headers(), rawBody: body, secret: "test-secret-do-not-use", nowSeconds: 1797629699 })).toMatchObject({ reason: "stale_timestamp" });
  });
  it("rejects missing headers, junk timestamps, oversize bodies and a missing secret", () => {
    expect(verify({ headers: {}, rawBody: body, secret: "s", nowSeconds: 0 })).toMatchObject({ reason: "missing_headers" });
    expect(verify({ headers: headers(VECTOR, "12ab"), rawBody: body, secret: "s", nowSeconds: 0 })).toMatchObject({ reason: "bad_timestamp" });
    expect(verify({ headers: headers(), rawBody: "x".repeat(70_000), secret: "s", nowSeconds: 0 })).toMatchObject({ reason: "body_too_large" });
    expect(verify({ headers: headers(), rawBody: body, secret: "", nowSeconds: 0 })).toMatchObject({ reason: "no_secret_configured" });
  });
});

describe("identity normalisation", () => {
  it.each([
    ["https://www.Example.com/about?x=1", "example.com"],
    ["example.com", "example.com"],
    ["http://shop.example.co.uk:8080/", "shop.example.co.uk"],
    ["WWW2.example.io.", "example.io"],
    ["person@Example.com", "example.com"],
    ["not a domain", undefined],
    ["localhost", undefined],
    ["", undefined],
    ["-bad.com", undefined],
  ])("normaliseDomain(%s) = %s", (input, out) => {
    expect(normaliseDomain(input)).toBe(out);
  });

  it("normalises emails", () => {
    expect(normaliseEmail("  Jane.Doe@WWW.Example.com ")).toBe("jane.doe@example.com");
    expect(normaliseEmail("no-at-sign")).toBeUndefined();
  });

  it("uses a work email's domain when the website is missing, never a webmail domain", () => {
    expect(normaliseIntake({ contact_email: "a@acme.io" }).domain).toBe("acme.io");
    const free = normaliseIntake({ company_name: "Acme", contact_email: "a@gmail.com" });
    expect(free.domain).toBeUndefined();
    expect(free.problems).toContain("company_domain_missing");
  });

  it("flags invalid website and email values instead of guessing", () => {
    const n = normaliseIntake({ website: "not a url", contact_email: "broken" });
    expect(n.problems).toEqual(expect.arrayContaining(["website_invalid", "contact_email_invalid", "company_domain_missing"]));
  });

  it("produces the same content hash whatever the key order, whitespace or extra columns", () => {
    const a = contentHash({ website: " acme.com ", company_name: "Acme" });
    const b = contentHash({ company_name: "Acme", website: "acme.com", sync_status: "synced", contact_name: "" });
    expect(a).toBe(b);
    expect(canonicalRowJson({ website: "acme.com", company_name: "Acme" })).toBe('{"company_name":"Acme","website":"acme.com"}');
  });

  it("builds idempotency keys from sheet, record and content", () => {
    expect(idempotencyKey({ spreadsheetId: "S", sheetId: 7, recordId: "R", contentHash: "abcdef0123456789ffff" })).toBe("S:7:R:abcdef0123456789");
  });
});

describe("claim by append (first writer wins)", () => {
  const now = new Date("2026-12-18T10:00:00Z");
  const row = (n: number, token: string, status: string, received = "2026-12-18T09:59:00Z"): ReceiptRow => ({ rowNumber: n, idempotency_key: "k", claim_token: token, status, received_at: received });

  it("the earliest receipt owns the key", () => {
    const rows = [row(5, "a", "processing"), row(6, "b", "processing")];
    expect(decideClaim(rows, "a", now)).toEqual({ kind: "owner" });
    expect(decideClaim(rows, "b", now)).toMatchObject({ kind: "duplicate", owner: { claim_token: "a" } });
  });
  it("a finished success makes every later delivery a duplicate", () => {
    expect(decideClaim([row(2, "a", "succeeded"), row(9, "b", "processing")], "b", now)).toMatchObject({ kind: "duplicate" });
  });
  it("a failed attempt can be retried by a later delivery", () => {
    expect(decideClaim([row(2, "a", "failed"), row(9, "b", "processing")], "b", now)).toMatchObject({ kind: "owner", retryOf: { claim_token: "a" } });
  });
  it("only one of two concurrent retries wins", () => {
    const rows = [row(2, "a", "failed"), row(3, "b", "processing"), row(4, "c", "processing")];
    expect(decideClaim(rows, "b", now).kind).toBe("owner");
    expect(decideClaim(rows, "c", now).kind).toBe("duplicate");
  });
  it("a crashed owner stuck in processing is taken over after 15 minutes", () => {
    expect(decideClaim([row(2, "a", "processing", "2026-12-18T09:40:00Z"), row(3, "b", "processing")], "b", now).kind).toBe("owner");
  });
  it("ignores receipts already marked duplicate", () => {
    expect(decideClaim([row(2, "a", "duplicate"), row(3, "b", "processing")], "b", now).kind).toBe("owner");
  });
  it("reports a lost receipt", () => {
    expect(decideClaim([row(2, "a", "processing")], "zzz", now)).toEqual({ kind: "lost_receipt" });
  });
});

describe("field update policy", () => {
  it("fills empty CRM fields", () => {
    expect(mergeFields({ name: "" }, { name: "Acme" }, COMPANY_POLICY, "google_sheets")).toEqual({ patch: { name: "Acme" }, conflicts: [] });
  });
  it("never clears a value with a blank", () => {
    expect(mergeFields({ jobTitle: "CTO" }, { jobTitle: "  " }, PERSON_POLICY, "google_sheets")).toEqual({ patch: {}, conflicts: [] });
  });
  it("records a conflict instead of overwriting", () => {
    expect(mergeFields({ name: "Acme Inc" }, { name: "ACME Ltd" }, COMPANY_POLICY, "google_sheets")).toEqual({
      patch: {},
      conflicts: [{ field: "name", current: "Acme Inc", proposed: "ACME Ltd", source: "google_sheets" }],
    });
  });
  it("treats case-only differences as equal", () => {
    expect(mergeFields({ name: "acme" }, { name: "ACME" }, COMPANY_POLICY, "google_sheets")).toEqual({ patch: {}, conflicts: [] });
  });
});

describe("bounded retry", () => {
  const res = (status: number): HttpResponse => ({ status, text: "{}", headers: {} });
  const noSleep = async () => {};

  it("retries 429/5xx then gives up after the limit", async () => {
    let n = 0;
    await expect(withRetry("x", async () => (n++, res(503)), { method: "GET", url: "u" }, { attempts: 3, sleep: noSleep })).rejects.toThrow(/503/);
    expect(n).toBe(3);
  });
  it("returns the first non-retryable answer", async () => {
    let n = 0;
    const r = await withRetry("x", async () => (n++ === 0 ? res(429) : res(404)), { method: "GET", url: "u" }, { sleep: noSleep });
    expect(r.status).toBe(404);
  });
  it("does not retry an unsafe write after a network error or 5xx", async () => {
    let n = 0;
    await expect(withRetry("x", async () => { n++; throw new Error("reset"); }, { method: "POST", url: "u" }, { retryUnsafe: false, sleep: noSleep })).rejects.toThrow(/network/);
    expect(n).toBe(1);
    n = 0;
    const r = await withRetry("x", async () => (n++, res(502)), { method: "POST", url: "u" }, { retryUnsafe: false, sleep: noSleep });
    expect(r.status).toBe(502);
    expect(n).toBe(1);
  });
});
