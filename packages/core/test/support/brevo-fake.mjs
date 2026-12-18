// In-memory stand-in for Brevo's POST /v3/smtp/email. TEST DOUBLE ONLY: never configure a real
// deployment against it. `respond` lets a test force 400/429/500 or a network error.
export function createBrevoFake() {
  const sent = [];
  let respond = null;
  async function http(req) {
    const u = new URL(req.url);
    if (req.method !== "POST" || !u.pathname.endsWith("/smtp/email")) return { status: 404, text: "{}", headers: {} };
    if (!req.headers["api-key"]) return { status: 401, text: JSON.stringify({ message: "Key not found" }), headers: {} };
    if (respond) {
      const r = respond;
      respond = null;
      if (r === "network") throw new Error("socket hang up");
      return { status: r, text: JSON.stringify({ message: `forced ${r}` }), headers: {} };
    }
    const body = JSON.parse(req.body);
    const messageId = `<${Date.now()}.${sent.length + 1}@smtp-relay.mailin.fr>`;
    sent.push({ ...body, messageId });
    return { status: 201, text: JSON.stringify({ messageId }), headers: {} };
  }
  return { http, sent, failNext: (r) => { respond = r; } };
}
