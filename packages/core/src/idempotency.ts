/**
 * Claim-by-append, first writer wins.
 *
 * Google Sheets has no unique constraints and no cross-request locks. Each execution appends a
 * receipt row carrying its own random claim_token, then reads back every receipt with the same
 * idempotency_key. The receipt with the lowest sheet row number owns the key; Sheets serialises
 * appends, so every reader agrees on that order. Any other execution stops before side effects.
 *
 * Re-delivery of a key whose owner already finished is answered from the owner's receipt.
 */

export type ReceiptStatus = "processing" | "succeeded" | "failed" | "needs_manual_review" | "duplicate" | "rejected" | "dead_letter" | "released";

export type ReceiptRow = {
  rowNumber: number;
  idempotency_key: string;
  claim_token: string;
  status: ReceiptStatus | string;
  received_at?: string;
  attempts?: number;
};

export type ClaimDecision =
  | { kind: "owner"; retryOf?: ReceiptRow }
  | { kind: "duplicate"; owner: ReceiptRow }
  | { kind: "lost_receipt" };

/**
 * Receipts whose processing ended in a state that may be retried by a new delivery. "released"
 * is a failed or dead-lettered attempt an operator cleared for retry from the workbench.
 */
const RETRYABLE: ReadonlySet<string> = new Set(["failed", "released"]);
/** A "processing" owner older than this is treated as crashed and may be taken over. */
export const STALE_PROCESSING_MS = 15 * 60 * 1000;

export function decideClaim(rows: ReceiptRow[], myClaimToken: string, now: Date = new Date()): ClaimDecision {
  const mine = rows.find((r) => r.claim_token === myClaimToken);
  if (!mine) return { kind: "lost_receipt" };

  // Candidates that can still hold the key: ignore receipts already marked duplicate/superseded.
  const live = rows
    .filter((r) => r.status !== "duplicate")
    .sort((a, b) => a.rowNumber - b.rowNumber);

  // The earliest receipt that is not a finished-and-retryable or stale attempt owns the key.
  for (const r of live) {
    if (r.claim_token === myClaimToken) {
      const earlierRetryable = live.find((x) => x.rowNumber < r.rowNumber);
      return earlierRetryable ? { kind: "owner", retryOf: earlierRetryable } : { kind: "owner" };
    }
    const stale =
      r.status === "processing" &&
      r.received_at !== undefined &&
      now.getTime() - Date.parse(r.received_at) > STALE_PROCESSING_MS;
    if (RETRYABLE.has(r.status) || stale) continue;
    return { kind: "duplicate", owner: r };
  }
  return { kind: "lost_receipt" };
}
