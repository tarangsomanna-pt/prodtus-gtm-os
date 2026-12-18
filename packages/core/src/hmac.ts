import { createHmac, timingSafeEqual } from "node:crypto";
import { MAX_BODY_BYTES } from "./envelope";

export const HEADER_TIMESTAMP = "x-prodtus-timestamp";
export const HEADER_SIGNATURE = "x-prodtus-signature";
export const HEADER_EVENT_ID = "x-prodtus-event-id";
export const DEFAULT_TOLERANCE_SECONDS = 300;

/**
 * Signature = "sha256=" + hex(HMAC_SHA256(secret, timestamp + "." + rawBody)).
 * `timestamp` is Unix seconds as a decimal string. The Apps Script relay computes the same value
 * with Utilities.computeHmacSha256Signature (see google-apps-script/src/Signing.gs).
 */
export function sign(secret: string, timestamp: string, rawBody: string): string {
  if (!secret) throw new Error("HMAC secret is empty");
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`, "utf8").digest("hex");
}

export type VerifyInput = {
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  secret: string;
  nowSeconds: number;
  toleranceSeconds?: number;
};

export type VerifyResult =
  | { ok: true; timestamp: number }
  | { ok: false; reason: "body_too_large" | "missing_headers" | "bad_timestamp" | "stale_timestamp" | "bad_signature" | "no_secret_configured" };

function header(h: VerifyInput["headers"], name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(h)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

/** Verifies size, timestamp window and signature, in that order, before anything else runs. */
export function verify(input: VerifyInput): VerifyResult {
  if (!input.secret) return { ok: false, reason: "no_secret_configured" };
  if (Buffer.byteLength(input.rawBody, "utf8") > MAX_BODY_BYTES) return { ok: false, reason: "body_too_large" };

  const ts = header(input.headers, HEADER_TIMESTAMP);
  const sig = header(input.headers, HEADER_SIGNATURE);
  if (!ts || !sig) return { ok: false, reason: "missing_headers" };
  if (!/^\d{9,12}$/.test(ts)) return { ok: false, reason: "bad_timestamp" };

  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const tsNum = Number(ts);
  if (Math.abs(input.nowSeconds - tsNum) > tolerance) return { ok: false, reason: "stale_timestamp" };

  const expected = Buffer.from(sign(input.secret, ts, input.rawBody), "utf8");
  const given = Buffer.from(sig.trim(), "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "bad_signature" };
  }
  return { ok: true, timestamp: tsNum };
}
