/**
 * Field update policy for writes into Twenty.
 *
 * Rules (master spec §8.3):
 * - Never replace a non-empty CRM value with an empty one.
 * - Sources have a trust rank; a lower-ranked source never overwrites a value set by a higher one.
 * - When an existing non-empty value differs and the incoming source may not overwrite it,
 *   record a conflict for review instead of choosing silently.
 */

export type SourceSystem = "manual_crm" | "google_sheets" | "opengtm" | "unknown";

/** Higher number = more trusted. Values typed by a person in Twenty win over everything else. */
export const SOURCE_RANK: Record<SourceSystem, number> = {
  manual_crm: 100,
  google_sheets: 50,
  opengtm: 40,
  unknown: 0,
};

export type FieldRule = {
  /** Fill the field when it is empty in the CRM. */
  fillIfEmpty: boolean;
  /** Overwrite a different non-empty value when the incoming source ranks at least this high. */
  overwriteMinRank: number | null;
};

export type FieldPolicy = Record<string, FieldRule>;

export const COMPANY_POLICY: FieldPolicy = {
  name: { fillIfEmpty: true, overwriteMinRank: null },
  employees: { fillIfEmpty: true, overwriteMinRank: null },
  linkedinUrl: { fillIfEmpty: true, overwriteMinRank: null },
  industry: { fillIfEmpty: true, overwriteMinRank: null },
  prodtusDescription: { fillIfEmpty: true, overwriteMinRank: null },
  // Phase 5 ICP inputs from enrichment: filled when empty, a different value becomes a conflict.
  prodtusHqCountry: { fillIfEmpty: true, overwriteMinRank: null },
  prodtusTechnologies: { fillIfEmpty: true, overwriteMinRank: null },
  prodtusAnnualRevenueUsd: { fillIfEmpty: true, overwriteMinRank: null },
  prodtusHeadcountGrowthPct: { fillIfEmpty: true, overwriteMinRank: null },
  // Prodtus-owned provenance pointers: always reflect the latest sync.
  prodtusSource: { fillIfEmpty: true, overwriteMinRank: 0 },
  prodtusSourceRef: { fillIfEmpty: true, overwriteMinRank: 0 },
  prodtusLastEnrichedAt: { fillIfEmpty: true, overwriteMinRank: 0 },
};

export const PERSON_POLICY: FieldPolicy = {
  firstName: { fillIfEmpty: true, overwriteMinRank: null },
  lastName: { fillIfEmpty: true, overwriteMinRank: null },
  jobTitle: { fillIfEmpty: true, overwriteMinRank: null },
  companyId: { fillIfEmpty: true, overwriteMinRank: null },
};

export type Conflict = { field: string; current: string; proposed: string; source: SourceSystem };

export type MergeResult = { patch: Record<string, string>; conflicts: Conflict[] };

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

export function mergeFields(
  current: Record<string, unknown>,
  incoming: Record<string, string | undefined>,
  policy: FieldPolicy,
  source: SourceSystem,
): MergeResult {
  const patch: Record<string, string> = {};
  const conflicts: Conflict[] = [];
  const rank = SOURCE_RANK[source];

  for (const [field, rule] of Object.entries(policy)) {
    const proposed = incoming[field];
    if (isEmpty(proposed)) continue; // empty never clears anything
    const cur = current[field];
    const proposedStr = String(proposed).trim();

    if (isEmpty(cur)) {
      if (rule.fillIfEmpty) patch[field] = proposedStr;
      continue;
    }
    const curStr = String(cur).trim();
    if (curStr.toLowerCase() === proposedStr.toLowerCase()) continue;

    if (rule.overwriteMinRank !== null && rank >= rule.overwriteMinRank) {
      patch[field] = proposedStr;
    } else {
      conflicts.push({ field, current: curStr, proposed: proposedStr, source });
    }
  }
  return { patch, conflicts };
}
