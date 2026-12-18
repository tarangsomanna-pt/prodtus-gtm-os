// Runs the Apps Script pure functions (src/Envelope.gs) in a Node VM with Utilities backed by
// node:crypto, and checks that their output is accepted by the core library that n8n uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../../packages/core/dist/index.cjs");

const toSignedBytes = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));
const Utilities = {
  DigestAlgorithm: { SHA_256: "sha256" },
  Charset: { UTF_8: "utf8" },
  computeDigest: (alg, value) => toSignedBytes(createHash(alg).update(value, "utf8").digest()),
  computeHmacSha256Signature: (value, key) => toSignedBytes(createHmac("sha256", key).update(value, "utf8").digest()),
};
const ctx = vm.createContext({ Utilities, JSON, Math, String, Number, Date });
vm.runInContext(readFileSync(new URL("../src/Envelope.gs", import.meta.url), "utf8"), ctx);

const base = {
  spreadsheetId: "intake-spreadsheet-0001",
  sheetId: 101,
  sheetName: "Prospect Intake",
  rowNumber: 7,
  recordId: "0b5b2a4e-7f3c-4c1e-9d0e-2a3f4b5c6d7e",
  actorEmail: "operator@example.com",
  eventId: "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
  occurredAt: "2026-12-18T10:00:00.000Z",
};

test("Apps Script envelope passes the core schema, hash and key checks", () => {
  const rowObj = { company_name: " Acme ", website: "acme.com", contact_email: "", ready_to_sync: "TRUE", delivery_status: "x" };
  const env = ctx.prodtusBuildEnvelope_({ ...base, rowObj });
  assert.equal(JSON.stringify(env.data), JSON.stringify({ company_name: "Acme", website: "acme.com" }));
  assert.equal(env.content_hash, core.contentHash(rowObj));
  const rawBody = JSON.stringify(env);
  const ts = "1797630000";
  const sig = ctx.prodtusSign_("a".repeat(40), ts, rawBody);
  assert.equal(sig, core.sign("a".repeat(40), ts, rawBody));
  const v = core.verifyRequest({
    headers: { "x-prodtus-timestamp": ts, "x-prodtus-signature": sig, "x-prodtus-event-id": env.event_id },
    rawBody,
    env: { hmacSecret: "a".repeat(40), allowedSheets: ["intake-spreadsheet-0001:101"] },
    nowSeconds: 1797630005,
  });
  assert.equal(v.ok, true, JSON.stringify(v));
});

test("non-ASCII text hashes and signs identically", () => {
  const rowObj = { company_name: "Société Générale — Bengaluru ಬೆಂಗಳೂರು", website: "sg.example" };
  const env = ctx.prodtusBuildEnvelope_({ ...base, rowObj });
  assert.equal(env.content_hash, core.contentHash(rowObj));
  const body = JSON.stringify(env);
  assert.equal(ctx.prodtusSign_("k".repeat(32), "1797630000", body), core.sign("k".repeat(32), "1797630000", body));
});

test("matches the openssl HMAC vector", () => {
  assert.equal(
    ctx.prodtusSign_("test-secret-do-not-use", "1797630000", '{"hello":"world"}'),
    "sha256=9118e1d6a8b7fa9c00ab8fa1b8a7c29125b6b7d5d3a476b7aeb9d67c15932a14",
  );
});

test("row validation, response classification and backoff", () => {
  assert.match(ctx.prodtusRowProblem_({}), /company name/);
  assert.match(ctx.prodtusRowProblem_({ company_name: "A", contact_email: "bad" }), /email/);
  assert.equal(ctx.prodtusRowProblem_({ website: "acme.com" }), "");
  assert.equal(ctx.prodtusClassify_(202, '{"status":"accepted"}').state, "delivered");
  assert.equal(ctx.prodtusClassify_(200, '{"status":"duplicate","original_status":"succeeded"}').state, "delivered");
  assert.equal(ctx.prodtusClassify_(503, "").state, "retry");
  assert.equal(ctx.prodtusClassify_(0, "").state, "retry");
  assert.equal(ctx.prodtusClassify_(429, "").state, "retry");
  assert.equal(ctx.prodtusClassify_(401, '{"reason":"bad_signature"}').state, "rejected");
  assert.equal(ctx.prodtusClassify_(401, '{"reason":"stale_timestamp"}').state, "retry");
  assert.equal(ctx.prodtusClassify_(422, '{"reason":"schema_invalid"}').state, "rejected");
  const b1 = ctx.prodtusBackoffMs_(1, 1), b6 = ctx.prodtusBackoffMs_(6, 1), b0 = ctx.prodtusBackoffMs_(3, 0);
  assert.equal(b1, 90_000);
  assert.equal(b6, 16 * 60_000 + 30_000);
  assert.equal(b0, 30_000);
});
