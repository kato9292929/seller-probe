import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type AgentPayRecord, forCriteria, newLines, validateRow, withTransfer } from "../src/ingest.js";
import { classify } from "../src/verdict.js";

const rec = (over: Partial<AgentPayRecord> = {}): AgentPayRecord => ({
  request_id_sha256: "a".repeat(64), method: "POST", url: "https://api.exa.ai/search", seller: "api.exa.ai", network: "base",
  amount: "7000", price: "0.007 USDC", tx: "0xabc", status: "fulfilled", stopped_at: null, paid: true, settlement: "verified",
  http_status: 200, content_type: "application/json", body_sha256: "b".repeat(64),
  shape: { content_type: "application/json", type: "object", fields: { results: { type: "array", items: "object" }, requestId: { type: "string" } } },
  shape_check: { checked: true, required_ok: true, types_ok: true, content_type_ok: true, problems: [], shapes_commit: "c".repeat(40), reason: null },
  attempted_at: "2026-12-05T01:00:00.000Z", finished_at: "2026-12-05T01:00:03.000Z",
  ...over,
});
const final = { finalized: true, error: null, block_time: null };
const byUrl = { "https://api.exa.ai/search": { type: "json", required: ["results"], required_types: { results: "array" } } };

test("AgentPay402 records become lines of records/purchases.jsonl that pass its checks", () => {
  const [line] = newLines([], [rec()]);
  assert.deepEqual(validateRow(line), []);
  assert.equal(line.endpoint.url, "https://api.exa.ai/search");
  assert.equal(line.amount_usd, 0.007);
  assert.equal(line.rejudge, "shape");
  assert.ok(!JSON.stringify(line).match(/"payer"|"request_id"|approve/));
});

test("no duplicates: by the SHA-256 of the request id, and by tx for payments already on file", () => {
  const first = newLines([], [rec()]);
  assert.equal(newLines(first, [rec()]).length, 0, "same request id");
  assert.equal(newLines(first, [rec({ request_id_sha256: "d".repeat(64) })]).length, 0, "same tx (e.g. a row added by hand)");
  assert.equal(newLines(first, [rec({ request_id_sha256: "e".repeat(64), tx: null, status: "rejected_by_seller", http_status: 402, paid: false })]).length, 1, "a failure is kept too");
  assert.equal(newLines([], [rec(), rec()]).length, 1, "twice in one pull");
});

test("the verdict uses AgentPay402's check as received", () => {
  const ok = withTransfer(newLines([], [rec()])[0], final);
  assert.equal(classify(ok).verdict, "C3");
  assert.match(classify(ok).reason, /checked by AgentPay402/);
  const bad = withTransfer(newLines([], [rec({ shape_check: { checked: true, required_ok: false, types_ok: true, content_type_ok: true, problems: ["required: $.results missing"], shapes_commit: "c".repeat(40), reason: null } })])[0], final);
  assert.equal(classify(bad).verdict, "C2");
  const unread = withTransfer(newLines([], [rec({ shape_check: { checked: false, required_ok: null, types_ok: null, content_type_ok: null, problems: [], shapes_commit: null, reason: "output shapes unreadable (HTTP 404)" } })])[0], final);
  assert.equal(classify(unread).verdict, "C4");
  const refused = withTransfer(newLines([], [rec({ tx: null, status: "rejected_by_seller", http_status: 402, paid: false, shape: null, shape_check: null })])[0], undefined);
  assert.equal(classify(refused).verdict, "B2");
});

test("under later criteria: a shape row is re-judged from its kept shape; a check on values stays at its version", () => {
  const line = newLines([], [rec({ shape: { content_type: "application/json", type: "object", fields: { requestId: { type: "string" } } } })])[0];
  assert.equal(forCriteria(line, "v2", byUrl), line, "same version: as received");
  const v3 = forCriteria(line, "v3", byUrl);
  assert.deepEqual(v3.shape_check?.problems, ["required: $.results missing"]);
  assert.equal(classify(withTransfer(v3, final)).verdict, "C2");
  const frozen = forCriteria({ ...line, rejudge: "as_checked" }, "v3", byUrl);
  assert.equal(frozen.judged_at_version, "v2");
});

test("output-shapes.json carries its version and shapes by URL", () => {
  const d = JSON.parse(readFileSync(new URL("../targets/output-shapes.json", import.meta.url), "utf8"));
  assert.match(d.version.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(d.version.depth, 1);
  assert.ok(Object.keys(d.by_url).length > 50);
  assert.ok(Object.values<any>(d.by_url).every((v) => Array.isArray(v.required) && typeof v.required_types === "object"));
});

test("Lightning records: the payment hash stands in for the tx; paid when the preimage matched", () => {
  const ln = rec({
    network: "lightning", tx: null, url: "https://ln.example.com/v1/data", seller: "ln.example.com", price: "21 sats",
    payment_hash: "9".repeat(64), amount_sats: "21", usd_offered: "0.02", preimage_matches: true, shape_check: null,
  });
  const [line] = newLines([], [ln]);
  assert.deepEqual(validateRow(line), []);
  assert.equal(line.network, "lightning");
  assert.equal(line.tx, "9".repeat(64));
  assert.equal(line.amount_usd, 0.02);
  assert.equal(newLines([line], [{ ...ln, request_id_sha256: "f".repeat(64) }]).length, 0, "the same payment hash is not added twice");
  assert.equal(classify(withTransfer(line, undefined)).verdict, "C4");
  assert.equal(classify(withTransfer({ ...line, preimage_matches: false } as any, undefined)).verdict, "B4");
});
