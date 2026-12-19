// In-memory stand-in for the Twenty REST endpoints @prodtus/core calls. TEST DOUBLE ONLY:
// the same flows are exercised against a real Twenty v2.9.0 in test/e2e (see docs/testing).
import { randomUUID } from "node:crypto";

export function createTwentyFake({ failNext = [] } = {}) {
  const companies = new Map();
  const people = new Map();
  const notes = new Map();
  const noteTargets = new Map();
  const calls = [];
  const failures = [...failNext]; // e.g. [{ method: "POST", path: "/rest/companies", status: 503 }]

  const json = (status, body) => ({ status, text: JSON.stringify(body), headers: {} });
  // Supports `field[ilike]:"%x%"`, `field[eq]:"x"` and `or(a,b,...)` of those.
  function parseFilter(q) {
    if (!q) return null;
    const or = /^or\((.*)\)$/.exec(q);
    if (or) {
      const parts = or[1].split(/,(?=[a-zA-Z.]+\[)/).map(parseFilter);
      return (x) => parts.some((p) => p && p(x));
    }
    const inm = /^([a-zA-Z.]+)\[in\]:\[(.*)\]$/.exec(q);
    if (inm) {
      const set = new Set(JSON.parse(`[${inm[2]}]`));
      return (x) => set.has(get(x, inm[1].split(".")));
    }
    const m = /^([a-zA-Z.]+)\[(ilike|eq)\]:"(.*)"$/.exec(q);
    if (!m) return null;
    const path = m[1].split(".");
    if (m[2] === "eq") return (x) => String(get(x, path) ?? "") === m[3];
    const re = new RegExp("^" + m[3].replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*") + "$", "i");
    return (x) => re.test(String(get(x, path) ?? ""));
  }
  const get = (o, path) => path.reduce((x, k) => (x == null ? x : x[k]), o);

  async function http(req) {
    const u = new URL(req.url);
    calls.push({ method: req.method, path: u.pathname });
    const f = failures.findIndex((x) => x.method === req.method && u.pathname.startsWith(x.path));
    if (f >= 0) {
      const [fail] = failures.splice(f, 1);
      if (fail.network) throw new Error("socket hang up");
      return json(fail.status, { error: "injected" });
    }
    const body = req.body ? JSON.parse(req.body) : undefined;
    let m;
    const stores = { companies, people, notes, noteTargets };
    const one = { companies: "Company", people: "Person", notes: "Note", noteTargets: "NoteTarget" };
    if ((m = /^\/rest\/(companies|people|notes|noteTargets)$/.exec(u.pathname))) {
      const store = stores[m[1]];
      if (req.method === "GET") {
        const flt = parseFilter(u.searchParams.get("filter"));
        let list = [...store.values()].filter((x) => !x.deletedAt);
        if (flt) list = list.filter(flt);
        const total = list.length;
        const start = Number(u.searchParams.get("starting_after") || 0);
        const limit = Number(u.searchParams.get("limit") || 60);
        let page = list.slice(start, start + limit);
        if (m[1] === "noteTargets" && u.searchParams.get("depth") === "1") page = page.map((t) => ({ ...t, note: notes.get(t.noteId) ?? null }));
        const pageInfo = { hasNextPage: start + limit < total, endCursor: String(start + page.length) };
        return json(200, { data: { [m[1]]: page }, totalCount: total, pageInfo });
      }
      if (req.method === "POST") {
        const rec = { id: randomUUID(), createdAt: new Date().toISOString(), deletedAt: null, ...body };
        store.set(rec.id, rec);
        return json(201, { data: { ["create" + one[m[1]]]: rec } });
      }
    }
    if ((m = /^\/rest\/(companies|people|notes|noteTargets)\/([^/]+)$/.exec(u.pathname))) {
      const store = stores[m[1]];
      const rec = store.get(decodeURIComponent(m[2]));
      if (!rec) return json(404, { error: "not found" });
      const name = one[m[1]];
      if (req.method === "GET") return json(200, { data: { [name[0].toLowerCase() + name.slice(1)]: rec } });
      if (req.method === "PATCH") {
        Object.assign(rec, body);
        return json(200, { data: { ["update" + name]: rec } });
      }
      if (req.method === "DELETE") {
        rec.deletedAt = new Date().toISOString();
        return json(200, { data: { ["delete" + name]: { id: rec.id } } });
      }
    }
    return json(404, { error: "not faked: " + u.pathname });
  }
  return { companies, people, notes, noteTargets, calls, http, failures };
}
