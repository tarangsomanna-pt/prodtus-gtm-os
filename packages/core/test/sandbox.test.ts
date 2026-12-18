import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fetchHttp } from "../src/index";

const dist = path.resolve(__dirname, "../dist/index.cjs");

describe("runs inside n8n's hardened Code-node runner", () => {
  // n8n freezes Error.prototype in its task runner; any library that assigns `this.name` on an
  // error then throws. Reproduce that and exercise the error paths of the bundled library.
  it.skipIf(!existsSync(dist))("rejects bad input with Error.prototype frozen (built bundle)", () => {
    const script = `
      Object.freeze(Error.prototype);
      const core = require(${JSON.stringify(dist)});
      const env = core.parseEnvelope({ schema_version: "9" });
      const deps = { store: { find: async () => [], append: async () => 1 } };
      core.workbenchAction(deps, { request_id: "x", action: "nope" }).then((a) => {
        console.log(JSON.stringify({ env: env.ok, a: a.status }));
      }).catch((e) => { console.log("THREW " + e.message); process.exit(1); });`;
    const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout.trim())).toEqual({ env: false, a: "rejected" });
  });

  it("default transport sends the body and reads the reply without fetch/undici", async () => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.setHeader("x-echo", req.headers["x-test"] as string);
        res.end(JSON.stringify({ method: req.method, body, connection: req.headers.connection }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    const res = await fetchHttp({ method: "POST", url: `http://127.0.0.1:${port}/x`, headers: { "x-test": "1" }, body: '{"a":"é"}' });
    server.close();
    expect(res.status).toBe(200);
    expect(res.headers["x-echo"]).toBe("1");
    expect(JSON.parse(res.text)).toEqual({ method: "POST", body: '{"a":"é"}', connection: "close" });
    await expect(fetchHttp({ method: "GET", url: `http://127.0.0.1:${port}/gone`, timeoutMs: 500 })).rejects.toThrow();
  });
});
