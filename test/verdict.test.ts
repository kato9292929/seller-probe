import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseJsonl, validateRow, withTransfer } from "../src/ingest.js";
import { CRITERIA_VERSION, type PurchaseRecord, classify, fromProbeRow, shapeCheck } from "../src/verdict.js";

const base: PurchaseRecord = {
  source: "test", endpoint: { method: "POST", url: "https://s.example/x" }, request: { values: [], source: "402" },
  network: "base", tx: null, http_status: 200, body_head: "{}", body_sha256: null, body_bytes: 2, content_type: "application/json", attempted_at: "2026-12-07T00:00:00Z",
};
const paid = { transfer: { confirmed: true, how: "test" } };
const unpaid = { transfer: { confirmed: false, how: "test" } };
const v = (o: Partial<PurchaseRecord>) => classify({ ...base, ...o }).verdict;

test("A: stopped before payment", () => {
  assert.equal(v({ stopped: { stage: "A1", detail: "no usage" } }), "A1");
  assert.equal(v({ stopped: { stage: "A2", detail: "over cap" } }), "A2");
  assert.equal(v({ stopped: { stage: "A3", detail: "scheme upto" } }), "A3");
  assert.equal(classify(base).criteria_version, CRITERIA_VERSION);
});

test("B: no transfer on chain → by the response; nothing about whose fault", () => {
  assert.equal(v({ ...unpaid, http_status: 400 }), "B1");
  assert.equal(v({ ...unpaid, http_status: 422 }), "B1");
  assert.equal(v({ ...unpaid, http_status: 402 }), "B2");
  assert.equal(v({ ...unpaid, http_status: 503 }), "B3");
  assert.equal(v({ ...unpaid, http_status: null }), "B3", "timeout");
  assert.equal(v({ ...unpaid, http_status: 200 }), "B4");
  // a tx in a header is not enough: only the chain counts
  assert.equal(v({ tx: "0xabc", http_status: 500 }), "B3");
});

test("C: transfer on chain → by the response and the published shape", () => {
  assert.equal(v({ ...paid, http_status: 500 }), "C1");
  assert.equal(v({ ...paid, http_status: null }), "C1");
  assert.equal(v({ ...paid, http_status: 200, body_bytes: 0, body_head: "" }), "C1", "an empty 2xx");
  assert.equal(v({ ...paid, shape_check: null }), "C4");
  assert.equal(v({ ...paid, shape_check: { published: false, source: null, checked: [], problems: [] } }), "C4");
  assert.equal(v({ ...paid, shape_check: { published: true, source: "402", checked: ["required"], problems: [] } }), "C3");
  assert.equal(v({ ...paid, shape_check: { published: true, source: "402", checked: ["type"], problems: ["$.warnings: expected \"array\", got null"] } }), "C2");
});

test("shape check: required fields, types, content type; echo only where the schema requires it", () => {
  const body = (o: unknown) => Buffer.from(JSON.stringify(o));
  const schema = { type: "object", required: ["data"], properties: { data: { type: "array" }, warnings: { type: "array" } } };
  const out = { type: "json", example: null, schema };
  assert.deepEqual(shapeCheck({ body: body({ data: [] }), contentType: "application/json", output: out, source: "402", values: [] }).problems, []);
  assert.match(shapeCheck({ body: body({ data: [], warnings: null }), contentType: "application/json", output: out, source: "402", values: [] }).problems[0], /warnings/);
  assert.match(shapeCheck({ body: body({}), contentType: "application/json", output: out, source: "402", values: [] }).problems[0], /data: missing/);
  // Nansen who-bought-sold: the published example has no token_address, so the input is not looked for
  const ex = { type: "json", example: { data: [], pagination: {} }, schema: null };
  const nansen = shapeCheck({ body: body({ data: [], pagination: { page: 1 } }), contentType: "application/json", output: ex, source: "Bazaar", values: [{ name: "token_address", value: "2zMM" }] });
  assert.equal(nansen.published, true);
  assert.deepEqual(nansen.problems, []);
  // echo when the schema requires the field
  const echo = { type: "json", example: null, schema: { required: ["symbol"], properties: { symbol: { type: "string" } } } };
  assert.match(shapeCheck({ body: body({ symbol: "ETH" }), contentType: "application/json", output: echo, source: "402", values: [{ name: "symbol", value: "BTC" }] }).problems[0], /echo/);
  // a published media type that does not match the content-type
  const audio = shapeCheck({ body: body({ text: "hi" }), contentType: "application/json", output: { type: "audio/mpeg", example: null, schema: null }, source: "402", values: [] });
  assert.match(audio.problems[0], /content_type/);
  // no shape published
  assert.equal(shapeCheck({ body: body({ a: 1 }), contentType: "application/json", output: null, source: null, values: [] }).published, false);
});

test("old Probe rows are read as v2 facts", () => {
  const row = (o: Record<string, unknown>) => fromProbeRow({ kind: "paid", ts: "2026-11-23T00:00:00Z", host: "h", url: "https://h/x", ...o })!;
  assert.equal(classify(row({ skipped: "no_usage: nothing" })).verdict, "A1");
  assert.equal(classify(row({ skipped: "not paid: amount 20000 > per-call cap 10000" })).verdict, "A2");
  assert.equal(classify(row({ skipped: "not paid: scheme upto (only exact is paid)" })).verdict, "A3");
  assert.equal(classify(row({ skipped: "HTTP 400 on POST, not 402" })).verdict, null, "no payment was sent: not measured (v3; B1 in v2)");
  assert.equal(classify(row({ skipped: "unreachable: timeout" })).verdict, null);
  assert.equal(classify(row({ http_status: 422, tx: null })).verdict, "B1", "was input_rejected_unpaid in v1");
  assert.equal(classify(row({ http_status: 402, tx: null })).verdict, "B2");
  assert.equal(classify(row({ http_status: 502, tx: "0xa", onchain_ok: true, chain: "base" })).verdict, "C1");
  assert.equal(classify(row({ http_status: 200, response_bytes: 10, authorization_used: true, chain: "base" })).verdict, "C4");
  assert.equal(fromProbeRow({ kind: "paid", ts: "x", skipped: "budget: weekly cap" })!.not_measured, "budget: weekly cap");
  // v1's interpretations are not v2 facts: freshness, inputs not echoed
  const checks = [
    { name: "output_schema", result: "pass", detail: "required fields and types match" },
    { name: "input_reflected", result: "fail", detail: "none of token_address=2zMM appears in the output" },
    { name: "freshness", result: "fail", detail: '"live" promised; 10h old' },
  ];
  assert.equal(classify(row({ http_status: 200, response_bytes: 10, tx: "0xa", onchain_ok: true, chain: "base", checks })).verdict, "C3");
});

test("records/purchases.jsonl: required keys, no verdict by hand, no payment secrets", () => {
  assert.deepEqual(validateRow({ ...base }), []);
  const { tx, ...noTx } = base;
  assert.match(validateRow(noTx).join(), /missing tx/);
  assert.match(validateRow({ ...base, verdict: "C3" }).join(), /never written by hand/);
  assert.match(validateRow({ ...base, request: { values: [], source: "x", "X-PAYMENT": "abc" } }).join(), /forbidden key/);
  assert.deepEqual(validateRow({ ...base, payer_key_sha256: "a".repeat(64) }), [], "a SHA-256 of a key is allowed");
  assert.equal(withTransfer({ ...base, tx: "sig" }, { finalized: true, error: null, block_time: null }).transfer?.confirmed, true);
  assert.equal(withTransfer({ ...base, tx: "sig" }, { finalized: false, error: "not found", block_time: null }).transfer?.confirmed, false);
  // the committed file parses and every line passes
  const { rows, errors } = parseJsonl(readFileSync(new URL("../records/purchases.jsonl", import.meta.url), "utf8"));
  assert.deepEqual(errors, []);
  assert.ok(rows.length >= 8);
});
