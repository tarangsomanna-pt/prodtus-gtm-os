import { type Http, HttpError, fetchHttp, parseJson, withRetry } from "./http";

/** Custom fields Prodtus adds to Twenty (Metadata API). Names are the API names used by intake.ts. */
export const TWENTY_CUSTOM_FIELDS: Record<"company" | "person", Array<{ name: string; label: string; type: "TEXT" | "DATE_TIME" | "NUMBER"; description: string }>> = {
  company: [
    { name: "industry", label: "Industry", type: "TEXT", description: "From enrichment (OpenGTM). Filled only when empty." },
    { name: "prodtusDescription", label: "Description (enrichment)", type: "TEXT", description: "Company description from enrichment." },
    { name: "prodtusSource", label: "Prodtus source", type: "TEXT", description: "System that last synced this record (google_sheets, opengtm)." },
    { name: "prodtusSourceRef", label: "Prodtus source ref", type: "TEXT", description: "Source record reference, e.g. workbook#row." },
    { name: "prodtusLastEnrichedAt", label: "Last enriched", type: "DATE_TIME", description: "When enrichment data was last synced." },
    { name: "prodtusHqCountry", label: "HQ country", type: "TEXT", description: "Headquarters country from enrichment (ICP geography)." },
    { name: "prodtusEmployeesRange", label: "Employees (band)", type: "TEXT", description: "Headcount band such as 10-30 when no exact count is known (ICP size)." },
    { name: "prodtusTechnologies", label: "Technologies", type: "TEXT", description: "Comma-separated tech stack from enrichment (ICP technology)." },
    { name: "prodtusAnnualRevenueUsd", label: "Annual revenue (USD)", type: "NUMBER", description: "Estimated annual revenue from enrichment." },
    { name: "prodtusHeadcountGrowthPct", label: "Headcount growth %", type: "NUMBER", description: "12-month headcount growth from enrichment." },
    { name: "prodtusIcpScore", label: "ICP score", type: "NUMBER", description: "Deterministic ICP score 0-100, written by icp_scoring_v1. Do not edit." },
    { name: "prodtusIcpBand", label: "ICP band", type: "TEXT", description: "A/B/C/D, insufficient_data, disqualified or suppressed. Written by icp_scoring_v1." },
    { name: "prodtusIcpRuleVersion", label: "ICP rule version", type: "TEXT", description: "Rule set that produced the score." },
    { name: "prodtusIcpReasons", label: "ICP reasons", type: "TEXT", description: "Why the score is what it is, one reason per line." },
    { name: "prodtusIcpScoredAt", label: "ICP scored at", type: "DATE_TIME", description: "When the ICP score was last computed." },
  ],
  person: [
    { name: "prodtusSource", label: "Prodtus source", type: "TEXT", description: "System that last synced this record." },
    { name: "prodtusSourceRef", label: "Prodtus source ref", type: "TEXT", description: "Source record reference." },
    { name: "prodtusEmailStatus", label: "Email status", type: "TEXT", description: "Verification status from enrichment." },
    { name: "prodtusDoNotContact", label: "Do not contact", type: "TEXT", description: "Why this person must not be emailed (unsubscribe, bounce, complaint, manual). Blocks every send." },
    { name: "prodtusDoNotContactAt", label: "Do not contact since", type: "DATE_TIME", description: "When the do-not-contact flag was set." },
  ],
};

type ObjectMeta = { id: string; nameSingular: string; fields?: Array<{ name: string }> };

/** Creates any missing Prodtus custom fields. Idempotent. Needs an API key with an admin-capable role. */
export async function setupTwentyFields(cfg: { baseUrl: string; apiKey: string; http?: Http }): Promise<{ created: string[]; existing: string[] }> {
  const http = cfg.http ?? fetchHttp;
  const base = cfg.baseUrl.replace(/\/$/, "");
  const headers = { authorization: `Bearer ${cfg.apiKey}`, "content-type": "application/json" };
  const res = await withRetry("twenty", http, { method: "GET", url: `${base}/rest/metadata/objects?limit=200`, headers });
  if (res.status !== 200) throw new HttpError("twenty", res.status, `Twenty metadata read failed with ${res.status}`, false);
  const j = parseJson<{ data: ObjectMeta[] | { objects: ObjectMeta[] } }>("twenty", res);
  const objects = Array.isArray(j.data) ? j.data : j.data.objects;
  const created: string[] = [];
  const existing: string[] = [];
  for (const [objName, fields] of Object.entries(TWENTY_CUSTOM_FIELDS)) {
    const obj = objects.find((o) => o.nameSingular === objName);
    if (!obj) throw new Error(`Twenty object ${objName} not found`);
    const have = new Set((obj.fields ?? []).map((f) => f.name));
    for (const f of fields) {
      if (have.has(f.name)) {
        existing.push(`${objName}.${f.name}`);
        continue;
      }
      const r = await withRetry("twenty", http, {
        method: "POST",
        url: `${base}/rest/metadata/fields`,
        headers,
        body: JSON.stringify({ objectMetadataId: obj.id, type: f.type, name: f.name, label: f.label, description: f.description }),
      }, { retryUnsafe: false });
      if (r.status < 200 || r.status >= 300) throw new HttpError("twenty", r.status, `Creating ${objName}.${f.name} failed with ${r.status}: ${r.text.slice(0, 200)}`, false);
      created.push(`${objName}.${f.name}`);
    }
  }
  return { created, existing };
}
