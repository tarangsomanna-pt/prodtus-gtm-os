// In-memory emulator of the small Google Sheets v4 subset that @prodtus/core uses:
// values.get, values.append (RAW, INSERT_ROWS) and values.batchUpdate.
// TEST DOUBLE ONLY. Used by unit tests and by the local end-to-end harness so the n8n workflows
// can run without Google credentials. Real Sheets behaviour is verified separately (docs/testing).
import http from "node:http";

export function createSheetsEmulator() {
  /** spreadsheets[id][tab] = string[][] */
  const spreadsheets = new Map();
  const calls = [];
  const sheetIds = new Map();
  const structural = [];

  function tab(id, name) {
    if (!spreadsheets.has(id)) spreadsheets.set(id, new Map());
    const s = spreadsheets.get(id);
    if (!s.has(name)) s.set(name, []);
    return s.get(name);
  }
  function parseRange(range) {
    const m = /^'((?:[^']|'')+)'(?:!(.+))?$/.exec(range) || /^([^!]+)(?:!(.+))?$/.exec(range);
    if (!m) throw new Error("bad range " + range);
    return { tab: m[1].replace(/''/g, "'"), a1: m[2] };
  }
  function colIndex(letters) {
    let n = 0;
    for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  }
  const cell = (v) => (v === undefined || v === null ? "" : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v));

  async function handle(method, url, body) {
    const u = new URL(url, "http://emulator");
    calls.push({ method, path: u.pathname });
    let m = /^\/v4\/spreadsheets\/([^/:]+)$/.exec(u.pathname);
    if (m && method === "GET") {
      const id = decodeURIComponent(m[1]);
      const s = spreadsheets.get(id) || new Map();
      if (!sheetIds.has(id)) sheetIds.set(id, new Map());
      const ids = sheetIds.get(id);
      return { status: 200, json: { sheets: [...s.keys()].map((title) => { if (!ids.has(title)) ids.set(title, 1000 + ids.size); return { properties: { title, sheetId: ids.get(title) } }; }) } };
    }
    m = /^\/v4\/spreadsheets\/([^/]+):batchUpdate$/.exec(u.pathname);
    if (m && method === "POST") {
      const id = decodeURIComponent(m[1]);
      const replies = [];
      for (const r of body.requests) {
        if (r.addSheet) { tab(id, r.addSheet.properties.title); replies.push({ addSheet: { properties: r.addSheet.properties } }); }
        else replies.push({});
      }
      structural.push(...body.requests);
      return { status: 200, json: { replies } };
    }
    m = /^\/v4\/spreadsheets\/([^/]+)\/values:batchUpdate$/.exec(u.pathname);
    if (m && method === "POST") {
      const id = decodeURIComponent(m[1]);
      for (const d of body.data) {
        const { tab: t, a1 } = parseRange(d.range);
        const mm = /^([A-Z]+)(\d+)$/.exec(a1);
        const rows = tab(id, t);
        const r = Number(mm[2]) - 1;
        const c = colIndex(mm[1]);
        while (rows.length <= r) rows.push([]);
        rows[r][c] = cell(d.values[0][0]);
      }
      return { status: 200, json: { totalUpdatedCells: body.data.length } };
    }
    m = /^\/v4\/spreadsheets\/([^/]+)\/values:batchGet$/.exec(u.pathname);
    if (m && method === "GET") {
      const id = decodeURIComponent(m[1]);
      const valueRanges = u.searchParams.getAll("ranges").map((r) => {
        const { tab: t } = parseRange(r);
        const trimmed = tab(id, t).map((row) => {
          const copy = (row || []).map(cell);
          while (copy.length && copy[copy.length - 1] === "") copy.pop();
          return copy;
        });
        while (trimmed.length && trimmed[trimmed.length - 1].length === 0) trimmed.pop();
        return trimmed.length ? { range: t, values: trimmed } : { range: t };
      });
      return { status: 200, json: { valueRanges } };
    }
    m = /^\/v4\/spreadsheets\/([^/]+)\/values\/(.+?)(:append)?$/.exec(u.pathname);
    if (!m) return { status: 404, json: { error: { message: "not emulated: " + u.pathname } } };
    const id = decodeURIComponent(m[1]);
    const { tab: t, a1 } = parseRange(decodeURIComponent(m[2]));
    const rows = tab(id, t);
    if (m[3] && method === "POST") {
      // Append after the last non-empty row, like INSERT_ROWS on a table starting at A1.
      let last = rows.length;
      while (last > 0 && (!rows[last - 1] || rows[last - 1].every((x) => x === "" || x === undefined))) last--;
      const vals = body.values.map((r) => r.map(cell));
      rows.splice(last, 0, ...vals);
      const start = last + 1;
      return { status: 200, json: { updates: { updatedRange: `'${t}'!A${start}:Z${start + vals.length - 1}`, updatedRows: vals.length } } };
    }
    if (method === "PUT") {
      const vals = body.values.map((r) => r.map(cell));
      if (a1 === "A1") rows.splice(0, vals.length, ...vals);
      return { status: 200, json: { updatedRows: vals.length } };
    }
    if (method === "GET") {
      let out = rows;
      if (a1 === "1:1") out = rows.slice(0, 1);
      const trimmed = out.map((r) => {
        const copy = (r || []).map(cell);
        while (copy.length && copy[copy.length - 1] === "") copy.pop();
        return copy;
      });
      while (trimmed.length && trimmed[trimmed.length - 1].length === 0) trimmed.pop();
      return { status: 200, json: trimmed.length ? { range: t, values: trimmed } : { range: t } };
    }
    return { status: 405, json: {} };
  }

  return {
    spreadsheets,
    calls,
    structural,
    /** Seed a tab with a header row and optional data rows. */
    seed(id, name, header, rows = []) {
      const t = tab(id, name);
      t.length = 0;
      t.push(header.slice(), ...rows.map((r) => header.map((h) => cell(r[h]))));
    },
    /** Rows of a tab as objects keyed by header. */
    rows(id, name) {
      const [header = [], ...data] = tab(id, name);
      return data.map((r, i) => Object.fromEntries([["_row", i + 2], ...header.map((h, j) => [h, (r || [])[j] ?? ""])]));
    },
    /** An @prodtus/core Http function bound to this emulator. */
    http: async (req) => {
      const res = await handle(req.method, req.url, req.body ? JSON.parse(req.body) : undefined);
      return { status: res.status, text: JSON.stringify(res.json), headers: {} };
    },
    /** Serve over HTTP (for n8n in Docker). Returns the server. */
    listen(port, host = "0.0.0.0") {
      const server = http.createServer(async (req, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        try {
          const out = await handle(req.method, req.url, raw ? JSON.parse(raw) : undefined);
          res.writeHead(out.status, { "content-type": "application/json" });
          res.end(JSON.stringify(out.json));
        } catch (e) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: String(e) } }));
        }
      });
      return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
    },
  };
}
