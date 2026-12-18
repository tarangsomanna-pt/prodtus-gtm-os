import { type Http, HttpError, fetchHttp, parseJson, withRetry } from "./http";
import { normaliseDomain, normaliseEmail } from "./identity";

/**
 * Twenty CRM REST client (Core API). Verified against twentycrm/twenty:v2.9.0.
 * Limits: 100 requests/minute, up to 60 records per batch call.
 */

export type TwentyCompany = {
  id: string;
  name?: string;
  domainName?: { primaryLinkUrl?: string; primaryLinkLabel?: string; secondaryLinks?: unknown[] };
  [k: string]: unknown;
};
export type TwentyPerson = {
  id: string;
  name?: { firstName?: string; lastName?: string };
  emails?: { primaryEmail?: string; additionalEmails?: string[] | null };
  jobTitle?: string;
  companyId?: string | null;
  [k: string]: unknown;
};

export type TwentyConfig = { baseUrl: string; apiKey: string; http?: Http };

export class TwentyClient {
  private readonly http: Http;
  private readonly base: string;

  constructor(private readonly cfg: TwentyConfig) {
    if (!cfg.baseUrl || !cfg.apiKey) throw new Error("Twenty: baseUrl and apiKey are required");
    this.http = cfg.http ?? fetchHttp;
    this.base = cfg.baseUrl.replace(/\/$/, "");
  }

  private async call<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown, unsafe = false): Promise<T> {
    const res = await withRetry(
      "twenty",
      this.http,
      {
        method,
        url: `${this.base}${path}`,
        headers: { authorization: `Bearer ${this.cfg.apiKey}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      unsafe ? { retryUnsafe: false } : {},
    );
    if (res.status < 200 || res.status >= 300) {
      const retryable = res.status === 429 || res.status >= 500;
      throw new HttpError("twenty", res.status, `Twenty ${method} ${path.split("?")[0]} failed with ${res.status}`, retryable);
    }
    return parseJson<T>("twenty", res);
  }

  async health(): Promise<boolean> {
    await this.call("GET", "/rest/companies?limit=1");
    return true;
  }

  /**
   * Companies whose primary website normalises to exactly `domain`. The server-side `ilike`
   * narrows the list; the exact comparison happens here so "acme.com" never matches "notacme.com".
   */
  async findCompaniesByDomain(domain: string): Promise<TwentyCompany[]> {
    const d = normaliseDomain(domain);
    if (!d) return [];
    const filter = `domainName.primaryLinkUrl[ilike]:"%${d.replace(/["%_\\]/g, "")}%"`;
    const j = await this.call<{ data: { companies: TwentyCompany[] } }>(
      "GET",
      `/rest/companies?limit=60&filter=${encodeURIComponent(filter)}`,
    );
    return (j.data.companies ?? []).filter((c) => normaliseDomain(c.domainName?.primaryLinkUrl) === d);
  }

  async getCompany(id: string): Promise<TwentyCompany | undefined> {
    try {
      const j = await this.call<{ data: { company: TwentyCompany } }>("GET", `/rest/companies/${encodeURIComponent(id)}`);
      return j.data.company ?? undefined;
    } catch (e) {
      if (e instanceof HttpError && (e.status === 404 || e.status === 400)) return undefined;
      throw e;
    }
  }

  async createCompany(input: { name: string; domain: string; extra?: Record<string, unknown> }): Promise<TwentyCompany> {
    const j = await this.call<{ data: { createCompany: TwentyCompany } }>(
      "POST",
      "/rest/companies",
      { name: input.name, domainName: { primaryLinkUrl: `https://${input.domain}` }, ...(input.extra ?? {}) },
      true,
    );
    return j.data.createCompany;
  }

  async updateCompany(id: string, patch: Record<string, unknown>): Promise<TwentyCompany> {
    const j = await this.call<{ data: { updateCompany: TwentyCompany } }>("PATCH", `/rest/companies/${encodeURIComponent(id)}`, patch);
    return j.data.updateCompany;
  }

  async findPeopleByEmail(email: string): Promise<TwentyPerson[]> {
    const e = normaliseEmail(email);
    if (!e) return [];
    const filter = `emails.primaryEmail[ilike]:"${e.replace(/["%_\\]/g, "")}"`;
    const j = await this.call<{ data: { people: TwentyPerson[] } }>("GET", `/rest/people?limit=60&filter=${encodeURIComponent(filter)}`);
    return (j.data.people ?? []).filter((p) => normaliseEmail(p.emails?.primaryEmail) === e);
  }

  async createPerson(input: { firstName: string; lastName: string; email: string; jobTitle?: string; companyId?: string; extra?: Record<string, unknown> }): Promise<TwentyPerson> {
    const body: Record<string, unknown> = {
      name: { firstName: input.firstName, lastName: input.lastName },
      emails: { primaryEmail: input.email },
      ...(input.jobTitle ? { jobTitle: input.jobTitle } : {}),
      ...(input.companyId ? { companyId: input.companyId } : {}),
      ...(input.extra ?? {}),
    };
    const j = await this.call<{ data: { createPerson: TwentyPerson } }>("POST", "/rest/people", body, true);
    return j.data.createPerson;
  }

  async updatePerson(id: string, patch: Record<string, unknown>): Promise<TwentyPerson> {
    const j = await this.call<{ data: { updatePerson: TwentyPerson } }>("PATCH", `/rest/people/${encodeURIComponent(id)}`, patch);
    return j.data.updatePerson;
  }

  /** One page of companies, newest change first, optionally narrowed by name or website. */
  async listCompanies(opts: { search?: string; limit?: number; cursor?: string } = {}): Promise<{ companies: TwentyCompany[]; total: number; nextCursor?: string }> {
    const q = new URLSearchParams({ limit: String(Math.min(Math.max(opts.limit ?? 25, 1), 60)), order_by: "updatedAt[DescNullsLast]" });
    const term = (opts.search ?? "").trim().replace(/["%_\\(),]/g, "").slice(0, 80);
    if (term) q.set("filter", `or(name[ilike]:"%${term}%",domainName.primaryLinkUrl[ilike]:"%${term}%")`);
    if (opts.cursor) q.set("starting_after", opts.cursor);
    const j = await this.call<{ data: { companies: TwentyCompany[] }; totalCount?: number; pageInfo?: { hasNextPage?: boolean; endCursor?: string } }>(
      "GET",
      `/rest/companies?${q.toString()}`,
    );
    return {
      companies: j.data.companies ?? [],
      total: j.totalCount ?? (j.data.companies ?? []).length,
      nextCursor: j.pageInfo?.hasNextPage ? j.pageInfo.endCursor : undefined,
    };
  }

  /** Number of companies in the workspace (Twenty returns totalCount with any list call). */
  async countCompanies(): Promise<number> {
    return (await this.listCompanies({ limit: 1 })).total;
  }

  async listPeopleByCompany(companyId: string): Promise<TwentyPerson[]> {
    const filter = `companyId[eq]:"${companyId.replace(/["\\]/g, "")}"`;
    const j = await this.call<{ data: { people: TwentyPerson[] } }>("GET", `/rest/people?limit=60&filter=${encodeURIComponent(filter)}`);
    return j.data.people ?? [];
  }

  /** Every person, paged (60 per call), up to maxPages. Used to group contacts by company in one pass. */
  async listAllPeople(maxPages = 50): Promise<TwentyPerson[]> {
    const out: TwentyPerson[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const q = new URLSearchParams({ limit: "60", order_by: "createdAt[AscNullsFirst]" });
      if (cursor) q.set("starting_after", cursor);
      const j = await this.call<{ data: { people: TwentyPerson[] }; pageInfo?: { hasNextPage?: boolean; endCursor?: string } }>("GET", `/rest/people?${q.toString()}`);
      out.push(...(j.data.people ?? []));
      if (!j.pageInfo?.hasNextPage || !j.pageInfo.endCursor) break;
      cursor = j.pageInfo.endCursor;
    }
    return out;
  }

  /** Every company, paged, up to maxPages × 60. */
  async listAllCompanies(maxPages = 20): Promise<TwentyCompany[]> {
    const out: TwentyCompany[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const page = await this.listCompanies({ limit: 60, cursor });
      out.push(...page.companies);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return out;
  }

  companyUrl(id: string): string {
    return `${this.base}/object/company/${id}`;
  }
}
