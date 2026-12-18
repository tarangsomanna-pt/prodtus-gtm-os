// Local-only stand-in for Brevo's send API, for the outbound e2e. TEST DOUBLE: never point a real
// deployment at it. GET /_debug/sent lists what would have been emailed.
import http from "node:http";
import { createBrevoFake } from "../../packages/core/test/support/brevo-fake.mjs";

const PORT = Number(process.env.PORT || 8098);
const fake = createBrevoFake();
http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/_debug/sent") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(fake.sent));
  }
  if (u.pathname === "/_debug/fail-next" && req.method === "POST") {
    fake.failNext(Number(u.searchParams.get("status")) || "network");
    res.writeHead(200);
    return res.end("{}");
  }
  const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
  const out = await fake.http({ method: req.method, url: "http://x" + req.url, headers, body: raw || undefined });
  res.writeHead(out.status, { "content-type": "application/json" });
  res.end(out.text);
}).listen(PORT, "0.0.0.0", () => console.log(`brevo fake on :${PORT}`));
