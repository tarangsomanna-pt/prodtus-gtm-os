// In-memory stand-in for the OpenGTM v4.1.0 endpoints @prodtus/core uses. TEST DOUBLE ONLY:
// the same flow runs against a real OpenGTM in test/e2e.
export function createOpenGtmFake({ workbooks = {}, pageSize } = {}) {
  const calls = [];
  let logins = 0;
  const json = (status, body) => ({ status, text: JSON.stringify(body), headers: {} });
  async function http(req) {
    const u = new URL(req.url);
    calls.push({ method: req.method, path: u.pathname + u.search });
    if (u.pathname === "/auth/token") {
      logins++;
      const p = new URLSearchParams(req.body);
      if (p.get("password") !== "pw") return json(401, { detail: "bad credentials" });
      return json(200, { access_token: "tok", token_type: "bearer" });
    }
    if (req.headers?.authorization !== "Bearer tok") return json(401, { detail: "unauthorised" });
    const m = /^\/api\/workbooks\/([^/]+)$/.exec(u.pathname);
    if (m && workbooks[m[1]]) {
      const wb = workbooks[m[1]];
      const size = pageSize ?? Number(u.searchParams.get("page_size") || 50);
      const page = Number(u.searchParams.get("page") || 1);
      const rows = wb.rows.slice((page - 1) * size, page * size);
      return json(200, { workbook: { id: m[1], name: wb.name }, rows, page, page_size: size, has_more: page * size < wb.rows.length });
    }
    return json(404, { detail: "not found" });
  }
  return { http, calls, get logins() { return logins; }, workbooks };
}
