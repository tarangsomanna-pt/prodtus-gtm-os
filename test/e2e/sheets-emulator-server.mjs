// Local-only HTTP server around the Sheets emulator, for running the real n8n workflows without
// Google credentials. Seeds the State tabs and one intake tab from the core schema.
// Debug routes (GET /_debug/rows?id=&tab=, POST /_debug/seed) are for the e2e harness only.
import http from "node:http";
import { createRequire } from "node:module";
import { createSheetsEmulator } from "../../packages/core/test/support/sheets-emulator.mjs";

const require = createRequire(import.meta.url);
const core = require("../../packages/core/dist/index.cjs");
const STATE_ID = process.env.STATE_ID || "state-local-0001";
const INTAKE_ID = process.env.INTAKE_ID || "intake-local-0001";
const INTAKE_TAB = process.env.INTAKE_TAB || "Prospect Intake";
const PORT = Number(process.env.PORT || 8099);

const emu = createSheetsEmulator();
function reset() {
  for (const [tab, cols] of Object.entries(core.STATE_TABS)) emu.seed(STATE_ID, tab, [...cols]);
  emu.seed(INTAKE_ID, INTAKE_TAB, [...core.INTAKE_COLUMNS]);
}
reset();

const api = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  let raw = "";
  for await (const c of req) raw += c;
  const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (u.pathname === "/_debug/rows") return send(200, emu.rows(u.searchParams.get("id"), u.searchParams.get("tab")));
  if (u.pathname === "/_debug/reset" && req.method === "POST") { reset(); return send(200, { ok: true }); }
  if (u.pathname === "/_debug/seed" && req.method === "POST") {
    const b = JSON.parse(raw);
    emu.seed(b.id, b.tab, b.header, b.rows);
    return send(200, { ok: true });
  }
  if (req.headers.authorization !== "Bearer local-emulator") return send(401, { error: { message: "bad token" } });
  const out = await emu.http({ method: req.method, url: "http://x" + req.url, body: raw || undefined });
  res.writeHead(out.status, { "content-type": "application/json" });
  res.end(out.text);
});
api.listen(PORT, "0.0.0.0", () => console.log(`sheets emulator on :${PORT} (state=${STATE_ID}, intake=${INTAKE_ID})`));
