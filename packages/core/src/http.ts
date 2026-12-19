import http from "node:http";
import https from "node:https";
export type HttpRequest = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
};
export type HttpResponse = { status: number; text: string; headers: Record<string, string> };
export type Http = (req: HttpRequest) => Promise<HttpResponse>;

/**
 * Default transport: node:http / node:https, one connection per request.
 * Not global fetch: n8n's task runner freezes Error.prototype, and undici (behind fetch) assigns
 * `this.name` on its own errors (e.g. "socket idle timeout" on a pooled keep-alive socket), which
 * then throws inside the runner and kills the execution. Plain http with keep-alive off avoids both.
 */
export const fetchHttp: Http = (req) =>
  new Promise<HttpResponse>((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      reject(new Error(`bad url: ${req.url.slice(0, 80)}`));
      return;
    }
    const lib = url.protocol === "https:" ? https : http;
    const body = req.body === undefined ? undefined : Buffer.from(req.body, "utf8");
    const headers: Record<string, string | number> = { connection: "close", ...(req.headers ?? {}) };
    if (body) headers["content-length"] = body.length;
    const r = lib.request(url, { method: req.method, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out[k] = Array.isArray(v) ? v.join(", ") : v;
        resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8"), headers: out });
      });
      res.on("error", (e) => reject(new Error(e.message)));
    });
    r.setTimeout(req.timeoutMs ?? 20_000, () => r.destroy(new Error("request timed out")));
    r.on("error", (e) => reject(new Error(e.message)));
    if (body) r.write(body);
    r.end();
  });

/** Zod's error getter builds a ZodError, which assigns `name` and so throws in n8n's sandbox. */
export function issuesOf(result: { error?: { issues: Array<{ path: Array<string | number>; message: string }> } }): string[] {
  try {
    return (result.error?.issues ?? []).map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
  } catch {
    return ["does not match the expected shape"];
  }
}

export class HttpError extends Error {
  constructor(
    public readonly system: string,
    public readonly status: number,
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
    // n8n's Code-node sandbox freezes Error.prototype, so plain assignment to `name` throws there.
    Object.defineProperty(this, "name", { value: "HttpError", configurable: true });
  }
}

export type RetryOptions = {
  /** Set false for non-idempotent calls (creates): a timeout may hide a completed write. */
  retryUnsafe?: boolean;
  attempts?: number; baseDelayMs?: number; maxDelayMs?: number; sleep?: (ms: number) => Promise<void> };

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 408 || (status >= 500 && status <= 599);
}

/** Bounded exponential backoff with full jitter. Network errors and 408/429/5xx are retried. */
export async function withRetry(system: string, http: Http, req: HttpRequest, opts: RetryOptions = {}): Promise<HttpResponse> {
  const attempts = opts.attempts ?? 4;
  const base = opts.baseDelayMs ?? 500;
  const max = opts.maxDelayMs ?? 8_000;
  const sleep = opts.sleep ?? defaultSleep;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await http(req);
      if (!isRetryableStatus(res.status)) return res;
      if (opts.retryUnsafe === false && res.status !== 429) return res;
      last = new HttpError(system, res.status, `${system} ${req.method} returned ${res.status}`, true);
      const retryAfter = Number(res.headers["retry-after"]);
      if (i < attempts - 1) {
        const backoff = Math.min(max, base * 2 ** i);
        // A 429 is a quota window: wait it out. Other retryable errors use jittered backoff.
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(max, retryAfter * 1000) : res.status === 429 ? backoff : Math.random() * backoff);
      }
    } catch (e) {
      if (e instanceof HttpError) throw e;
      last = new HttpError(system, 0, `${system} ${req.method} network error: ${(e as Error).message}`, true);
      if (opts.retryUnsafe === false) throw last;
      if (i < attempts - 1) await sleep(Math.random() * Math.min(max, base * 2 ** i));
    }
  }
  throw last;
}

export function parseJson<T = unknown>(system: string, res: HttpResponse): T {
  try {
    return JSON.parse(res.text) as T;
  } catch {
    throw new HttpError(system, res.status, `${system} returned non-JSON (status ${res.status})`, false);
  }
}
