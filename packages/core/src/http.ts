export type HttpRequest = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
};
export type HttpResponse = { status: number; text: string; headers: Record<string, string> };
export type Http = (req: HttpRequest) => Promise<HttpResponse>;

/** Default transport: global fetch (Node 20+). */
export const fetchHttp: Http = async (req) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), req.timeoutMs ?? 20_000);
  try {
    const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: ctrl.signal });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k] = v));
    return { status: res.status, text: await res.text(), headers };
  } finally {
    clearTimeout(timer);
  }
};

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
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(max, retryAfter * 1000) : Math.random() * backoff);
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
