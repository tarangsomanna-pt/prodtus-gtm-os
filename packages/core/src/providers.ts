import { type Http, fetchHttp } from "./http";

/**
 * Outbound email provider interface (spec §9.3). Deliberately small: one-to-one sends of an
 * approved message and normalised delivery events. Provider differences stay explicit in each
 * adapter; nothing here claims parity across providers.
 */

export type OutboundMessage = {
  to: { email: string; name?: string };
  from: { email: string; name?: string };
  subject: string;
  text: string;
  /** Prodtus outreach id, echoed back by the provider's events where it supports custom data. */
  reference: string;
  replyTo?: string;
};

/**
 * accepted: provider took the message (not yet delivered).
 * rejected: provider refused it; nothing was sent, safe to fix and retry.
 * unknown: we can't tell whether it was sent (timeout, 5xx). Never retried automatically.
 */
export type SendResult =
  | { kind: "accepted"; messageId: string }
  | { kind: "rejected"; error: string; retryable: boolean }
  | { kind: "unknown"; error: string };

export type DeliveryOutcome = "delivered" | "bounced" | "complained" | "unsubscribed" | "deferred" | "opened" | "clicked" | "accepted" | "error" | "other";

export type ProviderEvent = {
  provider: string;
  /** Stable per provider event; used to drop webhook re-deliveries. */
  dedupeKey: string;
  messageId: string;
  reference: string;
  email: string;
  event: string;
  outcome: DeliveryOutcome;
  occurredAt: string;
  reason: string;
};

export interface OutboundProvider {
  readonly name: string;
  send(msg: OutboundMessage): Promise<SendResult>;
  parseEvents(body: unknown): ProviderEvent[];
}

const BREVO_OUTCOME: Record<string, DeliveryOutcome> = {
  request: "accepted",
  delivered: "delivered",
  hard_bounce: "bounced",
  invalid_email: "bounced",
  blocked: "bounced",
  soft_bounce: "deferred",
  deferred: "deferred",
  spam: "complained",
  unsubscribed: "unsubscribed",
  opened: "opened",
  unique_opened: "opened",
  proxy_open: "opened",
  unique_proxy_open: "opened",
  click: "clicked",
  error: "error",
};

/**
 * Brevo transactional email (POST /v3/smtp/email; webhooks per developers.brevo.com
 * "transactional webhooks"). Brevo has no idempotency key on sends, so the caller's send claim is
 * what prevents a double send. The Prodtus reference travels in the X-Mailin-custom header, which
 * Brevo echoes on every event.
 */
export class BrevoProvider implements OutboundProvider {
  readonly name = "brevo";
  private readonly http: Http;
  private readonly base: string;

  constructor(private readonly cfg: { apiKey: string; baseUrl?: string; http?: Http }) {
    if (!cfg.apiKey) throw new Error("Brevo: apiKey is required");
    this.http = cfg.http ?? fetchHttp;
    this.base = (cfg.baseUrl || "https://api.brevo.com/v3").replace(/\/$/, "");
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    let res;
    try {
      res = await this.http({
        method: "POST",
        url: `${this.base}/smtp/email`,
        headers: { "api-key": this.cfg.apiKey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          sender: { email: msg.from.email, ...(msg.from.name ? { name: msg.from.name } : {}) },
          to: [{ email: msg.to.email, ...(msg.to.name ? { name: msg.to.name } : {}) }],
          ...(msg.replyTo ? { replyTo: { email: msg.replyTo } } : {}),
          subject: msg.subject,
          textContent: msg.text,
          headers: { "X-Mailin-custom": `prodtus:${msg.reference}` },
          tags: ["prodtus-outbound"],
        }),
      });
    } catch (e) {
      return { kind: "unknown", error: `Brevo unreachable: ${(e as Error).message}`.slice(0, 300) };
    }
    if (res.status === 201 || res.status === 200) {
      let id = "";
      try {
        id = String((JSON.parse(res.text) as { messageId?: string }).messageId ?? "");
      } catch {
        /* handled below */
      }
      return id ? { kind: "accepted", messageId: id } : { kind: "unknown", error: "Brevo accepted the request but returned no messageId" };
    }
    if (res.status === 429) return { kind: "rejected", error: "Brevo rate limit; try again in a minute", retryable: true };
    if (res.status >= 400 && res.status < 500) {
      let msgText = "";
      try {
        msgText = String((JSON.parse(res.text) as { message?: string }).message ?? "");
      } catch {
        /* ignore */
      }
      return { kind: "rejected", error: `Brevo refused the message (${res.status})${msgText ? `: ${msgText.slice(0, 200)}` : ""}`, retryable: false };
    }
    return { kind: "unknown", error: `Brevo answered ${res.status}; check the Brevo log before retrying` };
  }

  /** Accepts one event or a batched array. Unknown shapes are ignored, not guessed. */
  parseEvents(body: unknown): ProviderEvent[] {
    const list = Array.isArray(body) ? body : [body];
    const out: ProviderEvent[] = [];
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const e = raw as Record<string, unknown>;
      const event = String(e.event ?? "");
      const messageId = String(e["message-id"] ?? e.message_id ?? "");
      const email = String(e.email ?? "");
      if (!event || (!messageId && !email)) continue;
      const tsSec = Number(e.ts_event ?? e.ts ?? 0);
      const occurredAt = tsSec > 0 ? new Date(tsSec * 1000).toISOString() : new Date(0).toISOString();
      const custom = String(e["X-Mailin-custom"] ?? "");
      out.push({
        provider: this.name,
        dedupeKey: `brevo:${messageId || email}:${event}:${tsSec || String(e.ts_epoch ?? "")}`,
        messageId,
        reference: custom.startsWith("prodtus:") ? custom.slice(8) : "",
        email,
        event,
        outcome: BREVO_OUTCOME[event] ?? "other",
        occurredAt,
        reason: String(e.reason ?? "").slice(0, 300),
      });
    }
    return out;
  }
}
