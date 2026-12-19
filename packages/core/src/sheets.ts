import { createSign } from "node:crypto";
import { type Http, HttpError, fetchHttp, parseJson, withRetry } from "./http";

/**
 * Minimal Google Sheets v4 client for the Prodtus State spreadsheet and the intake spreadsheet.
 *
 * - Authenticates as a Google service account (JWT bearer grant). The account can only open the
 *   spreadsheets that were explicitly shared with it.
 * - Writes with valueInputOption=RAW so text such as "=IMPORTXML(...)" is stored as text, never
 *   evaluated as a formula.
 * - Treats row 1 of every tab as the header; objects are mapped by header name, so column order
 *   in the sheet can change without breaking writers.
 */

export type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

export type SheetsConfig = {
  serviceAccount?: ServiceAccount;
  /** For tests or a proxy. Defaults to https://sheets.googleapis.com */
  baseUrl?: string;
  /** Static bearer token, used instead of a service account (tests, or a token minted elsewhere). */
  accessToken?: string;
  /**
   * Use the token of the VM's attached service account from the Google Compute Engine metadata
   * server (no key file). The VM's access scopes must include the spreadsheets scope.
   */
  gceMetadata?: boolean;
  /** Metadata server base, for tests. Defaults to http://169.254.169.254 */
  metadataUrl?: string;
  http?: Http;
  now?: () => number;
};

const SCOPE = "https://www.googleapis.com/auth/spreadsheets";

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function serviceAccountJwt(sa: ServiceAccount, nowSeconds: number): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: SCOPE,
      aud: sa.token_uri ?? "https://oauth2.googleapis.com/token",
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  return `${header}.${claim}.${b64url(signer.sign(sa.private_key))}`;
}

export type Row = Record<string, string> & { _row: string };

export class SheetsClient {
  private readonly http: Http;
  private readonly baseUrl: string;
  private readonly now: () => number;
  private token?: { value: string; exp: number };
  private readonly headerCache = new Map<string, string[]>();

  constructor(private readonly cfg: SheetsConfig) {
    this.http = cfg.http ?? fetchHttp;
    this.baseUrl = (cfg.baseUrl ?? "https://sheets.googleapis.com").replace(/\/$/, "");
    this.now = cfg.now ?? Date.now;
  }

  private async accessToken(): Promise<string> {
    if (this.cfg.accessToken) return this.cfg.accessToken;
    const nowS = Math.floor(this.now() / 1000);
    if (this.token && this.token.exp - 60 > nowS) return this.token.value;
    if (this.cfg.gceMetadata) {
      const base = (this.cfg.metadataUrl ?? "http://169.254.169.254").replace(/\/$/, "");
      const res = await withRetry("google_oauth", this.http, {
        method: "GET",
        url: `${base}/computeMetadata/v1/instance/service-accounts/default/token`,
        headers: { "metadata-flavor": "Google" },
      });
      if (res.status !== 200) throw new HttpError("google_oauth", res.status, "VM service account token request failed", false);
      const j = parseJson<{ access_token: string; expires_in: number }>("google_oauth", res);
      this.token = { value: j.access_token, exp: nowS + (j.expires_in ?? 300) };
      return j.access_token;
    }
    const sa = this.cfg.serviceAccount;
    if (!sa) throw new Error("Sheets: no service account or access token configured");
    const res = await withRetry("google_oauth", this.http, {
      method: "POST",
      url: sa.token_uri ?? "https://oauth2.googleapis.com/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: serviceAccountJwt(sa, nowS),
      }).toString(),
    });
    if (res.status !== 200) throw new HttpError("google_oauth", res.status, "Service account token request failed", false);
    const j = parseJson<{ access_token: string; expires_in: number }>("google_oauth", res);
    this.token = { value: j.access_token, exp: nowS + (j.expires_in ?? 3600) };
    return j.access_token;
  }

  private readonly retry = { attempts: 7, baseDelayMs: 2000, maxDelayMs: 30_000 };

  private async call(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<any> {
    const token = await this.accessToken();
    // Sheets' quota is per minute (about 60 writes): ride out a 429 with waits of up to 30 s.
    const res = await withRetry("google_sheets", this.http, {
      method,
      url: `${this.baseUrl}${path}`,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, this.retry);
    if (res.status < 200 || res.status >= 300) {
      throw new HttpError("google_sheets", res.status, `Sheets ${method} failed with ${res.status}`, false);
    }
    return res.text ? parseJson("google_sheets", res) : {};
  }

  /** Spreadsheet metadata: tab titles and numeric sheet ids. */
  async getSheets(spreadsheetId: string): Promise<Array<{ title: string; sheetId: number }>> {
    const j = await this.call("GET", `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`);
    return ((j.sheets ?? []) as Array<{ properties: { title: string; sheetId: number } }>).map((x) => ({ title: x.properties.title, sheetId: x.properties.sheetId }));
  }

  /** spreadsheets.batchUpdate (structural changes: add tabs, freeze rows, validation). */
  async batchUpdate(spreadsheetId: string, requests: unknown[]): Promise<any> {
    if (requests.length === 0) return {};
    return this.call("POST", `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, { requests });
  }

  /** Writes a header row into an empty tab. */
  async writeHeader(spreadsheetId: string, tab: string, header: readonly string[]): Promise<void> {
    await this.call("PUT", `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${SheetsClient.range(tab, "A1")}?valueInputOption=RAW`, { values: [header] });
    this.headerCache.set(`${spreadsheetId}/${tab}`, [...header]);
  }

  private static range(tab: string, a1?: string): string {
    const quoted = `'${tab.replace(/'/g, "''")}'`;
    return encodeURIComponent(a1 ? `${quoted}!${a1}` : quoted);
  }

  async readValues(spreadsheetId: string, tab: string): Promise<string[][]> {
    const j = await this.call("GET", `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${SheetsClient.range(tab)}?majorDimension=ROWS`);
    return (j.values ?? []) as string[][];
  }

  async header(spreadsheetId: string, tab: string): Promise<string[]> {
    const key = `${spreadsheetId}/${tab}`;
    const cached = this.headerCache.get(key);
    if (cached) return cached;
    const j = await this.call("GET", `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${SheetsClient.range(tab, "1:1")}`);
    const h = ((j.values ?? [[]])[0] ?? []).map((x: unknown) => String(x).trim());
    if (h.length === 0) throw new Error(`Sheets: tab "${tab}" has no header row`);
    this.headerCache.set(key, h);
    return h;
  }

  /** Reads all data rows as objects keyed by header; `_row` is the 1-based sheet row number. */
  async readRows(spreadsheetId: string, tab: string): Promise<Row[]> {
    return this.toRows(spreadsheetId, tab, await this.readValues(spreadsheetId, tab));
  }

  /** Several tabs in one values.batchGet call (one read against the per-minute quota). */
  async readTabs<T extends string>(spreadsheetId: string, tabs: readonly T[]): Promise<Record<T, Row[]>> {
    const qs = tabs.map((t) => `ranges=${SheetsClient.range(t)}`).join("&");
    const j = await this.call("GET", `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?majorDimension=ROWS&${qs}`);
    const ranges = (j.valueRanges ?? []) as Array<{ values?: string[][] }>;
    const out = {} as Record<T, Row[]>;
    tabs.forEach((t, i) => {
      out[t] = this.toRows(spreadsheetId, t, ranges[i]?.values ?? []);
    });
    return out;
  }

  private toRows(spreadsheetId: string, tab: string, values: string[][]): Row[] {
    const header = (values[0] ?? []).map((x) => String(x).trim());
    this.headerCache.set(`${spreadsheetId}/${tab}`, header);
    const rows: Row[] = [];
    for (let i = 1; i < values.length; i++) {
      const r = values[i] ?? [];
      if (r.every((c) => c === "" || c === undefined)) continue;
      const o: Row = { _row: String(i + 1) } as Row;
      header.forEach((h, idx) => {
        if (h) o[h] = r[idx] === undefined ? "" : String(r[idx]);
      });
      rows.push(o);
    }
    return rows;
  }

  /** Appends one row mapped by header name. Returns the sheet row number it landed on. */
  async appendRow(spreadsheetId: string, tab: string, obj: Record<string, unknown>): Promise<number> {
    const header = await this.header(spreadsheetId, tab);
    const unknown = Object.keys(obj).filter((k) => !header.includes(k));
    if (unknown.length) throw new Error(`Sheets: tab "${tab}" has no column(s) ${unknown.join(", ")}`);
    const row = header.map((h) => toCell(obj[h]));
    const j = await this.call(
      "POST",
      `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${SheetsClient.range(tab, "A1")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { values: [row] },
    );
    const m = /![A-Z]+(\d+)/.exec(j.updates?.updatedRange ?? "");
    if (!m) throw new Error("Sheets: append response had no updatedRange");
    return Number(m[1]);
  }

  /** Appends many rows in one call (used by restore). Columns not in the header are refused. */
  async appendRows(spreadsheetId: string, tab: string, objs: Array<Record<string, unknown>>): Promise<void> {
    if (!objs.length) return;
    const header = await this.header(spreadsheetId, tab);
    const unknown = [...new Set(objs.flatMap((o) => Object.keys(o)))].filter((k) => !header.includes(k));
    if (unknown.length) throw new Error(`Sheets: tab "${tab}" has no column(s) ${unknown.join(", ")}`);
    await this.call(
      "POST",
      `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${SheetsClient.range(tab, "A1")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { values: objs.map((o) => header.map((h) => toCell(o[h]))) },
    );
  }

  /** Updates the named columns of one row, leaving other cells untouched. */
  async updateRow(spreadsheetId: string, tab: string, rowNumber: number, patch: Record<string, unknown>): Promise<void> {
    const header = await this.header(spreadsheetId, tab);
    const data = Object.entries(patch).map(([k, v]) => {
      const idx = header.indexOf(k);
      if (idx < 0) throw new Error(`Sheets: tab "${tab}" has no column ${k}`);
      return { range: decodeURIComponent(SheetsClient.range(tab, `${colLetter(idx)}${rowNumber}`)), values: [[toCell(v)]] };
    });
    if (data.length === 0) return;
    await this.call("POST", `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, { valueInputOption: "RAW", data });
  }
}

function toCell(v: unknown): string | number | boolean {
  if (v === undefined || v === null) return "";
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function colLetter(idx: number): string {
  let n = idx + 1;
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
