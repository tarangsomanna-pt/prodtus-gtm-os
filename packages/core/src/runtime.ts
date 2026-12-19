import { parseAllowedSheets, type IntakeEnv, type ProcessDeps } from "./intake";
import type { IntakeSheetRef } from "./reconcile";
import { SheetsClient, type ServiceAccount } from "./sheets";
import { StateStore } from "./state";
import { TwentyClient } from "./twenty";
import { DEFAULT_FOOTER, type OutboundConfig } from "./outbound";
import { BrevoProvider, type OutboundProvider } from "./providers";
import { OpenGtmClient, parseSyncWorkbooks, type SyncWorkbook } from "./opengtm";

/**
 * Builds clients from environment variables. n8n Code nodes call this with `$env`.
 * Secrets live only in the n8n container's environment (see .env.example); they never appear in
 * workflow JSON, execution data or Git.
 */
export type RuntimeEnv = Record<string, string | undefined>;

function required(env: RuntimeEnv, name: string): string {
  const v = env[name];
  if (!v || !v.trim()) throw new Error(`Missing required setting ${name}`);
  return v.trim();
}

export function serviceAccountFromEnv(env: RuntimeEnv): ServiceAccount | undefined {
  const raw = env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return undefined;
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const sa = JSON.parse(text) as ServiceAccount;
  if (!sa.client_email || !sa.private_key) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON lacks client_email/private_key");
  return sa;
}

export function intakeEnvFrom(env: RuntimeEnv): IntakeEnv {
  return {
    hmacSecret: env.PRODTUS_HMAC_SECRET ?? "",
    allowedSheets: parseAllowedSheets(env.PRODTUS_ALLOWED_SHEETS),
    toleranceSeconds: env.PRODTUS_HMAC_TOLERANCE_SECONDS ? Number(env.PRODTUS_HMAC_TOLERANCE_SECONDS) : undefined,
  };
}

export function sheetsFrom(env: RuntimeEnv): SheetsClient {
  return new SheetsClient({
    serviceAccount: serviceAccountFromEnv(env),
    accessToken: env.GOOGLE_ACCESS_TOKEN || undefined,
    gceMetadata: (env.GOOGLE_AUTH ?? "").toLowerCase() === "gce",
    baseUrl: env.GOOGLE_SHEETS_BASE_URL || undefined,
  });
}

export function depsFrom(env: RuntimeEnv): ProcessDeps & { intakeSheets: SheetsClient } {
  const sheets = sheetsFrom(env);
  return {
    store: new StateStore(sheets, required(env, "PRODTUS_STATE_SPREADSHEET_ID")),
    twenty: new TwentyClient({ baseUrl: required(env, "TWENTY_API_URL"), apiKey: required(env, "TWENTY_API_KEY") }),
    twentyPublicUrl: env.TWENTY_PUBLIC_URL || required(env, "TWENTY_API_URL"),
    intakeSheets: sheets,
    twentyCustomFields: /^(1|true|yes)$/i.test(env.TWENTY_CUSTOM_FIELDS_READY ?? ""),
  };
}

/**
 * PRODTUS_INTAKE_SHEETS lists the intake tabs reconciliation scans, as comma-separated
 * "spreadsheetId:sheetId:Sheet Name" entries. Every entry must also be in PRODTUS_ALLOWED_SHEETS.
 */
export function intakeSheetsFrom(env: RuntimeEnv): IntakeSheetRef[] {
  return (env.PRODTUS_INTAKE_SHEETS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [spreadsheetId, sheetId, ...name] = entry.split(":");
      if (!spreadsheetId || !sheetId || name.length === 0) throw new Error(`Bad PRODTUS_INTAKE_SHEETS entry: ${entry}`);
      return { spreadsheetId, sheetId: Number(sheetId), sheetName: name.join(":") };
    });
}

/** Lowercased header map from an n8n Webhook item. */
export function lowerHeaders(h: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) out[k.toLowerCase()] = Array.isArray(v) ? String(v[0]) : String(v);
  return out;
}

export function openGtmFrom(env: RuntimeEnv): { client: OpenGtmClient; workbooks: SyncWorkbook[] } {
  return {
    client: new OpenGtmClient({
      baseUrl: required(env, "OPENGTM_URL"),
      username: required(env, "OPENGTM_USERNAME"),
      password: required(env, "OPENGTM_PASSWORD"),
      workspaceId: env.OPENGTM_WORKSPACE_ID || undefined,
    }),
    workbooks: parseSyncWorkbooks(env.OPENGTM_SYNC_WORKBOOKS),
  };
}

const yes = (v: string | undefined) => /^(1|true|yes)$/i.test((v ?? "").trim());

/** The email provider named by OUTBOUND_PROVIDER, or undefined when none is configured. */
export function providerFrom(env: RuntimeEnv): OutboundProvider | undefined {
  const name = (env.OUTBOUND_PROVIDER ?? "").trim().toLowerCase();
  if (!name) return undefined;
  // Chosen but no key yet: nothing can be sent, but every view and action keeps working.
  if (name === "brevo") return env.BREVO_API_KEY ? new BrevoProvider({ apiKey: env.BREVO_API_KEY, baseUrl: env.BREVO_API_URL || undefined }) : undefined;
  throw new Error(`Unsupported OUTBOUND_PROVIDER ${name}; supported: brevo`);
}

export function outboundFrom(env: RuntimeEnv): OutboundConfig {
  return {
    provider: providerFrom(env),
    sendingEnabled: yes(env.OUTBOUND_SENDING_ENABLED),
    requireSecondApprover: yes(env.OUTBOUND_REQUIRE_SECOND_APPROVER),
    fromEmail: env.OUTBOUND_FROM_EMAIL || undefined,
    fromName: env.OUTBOUND_FROM_NAME || undefined,
    replyTo: env.OUTBOUND_REPLY_TO || undefined,
    footer: env.OUTBOUND_FOOTER || DEFAULT_FOOTER,
    pitch: env.OUTBOUND_PITCH || undefined,
  };
}
