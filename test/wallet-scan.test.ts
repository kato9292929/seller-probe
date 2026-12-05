import assert from "node:assert/strict";
import { test } from "node:test";
import { validateRow } from "../src/ingest.js";
import { type Transfer, payToIndex, scanRows, uniquePath } from "../src/wallet-scan.js";

const PAY = "0x6d6E695b09861467c7d462f5AAF31cF3540B9192";
const sellers = payToIndex(
  [
    { host: "api.exa.ai", pay_to: PAY },
    { host: "api.exa.ai", pay_to: PAY },
    { host: "sol.example.com", pay_to: "SoLPayTo1111111111111111111111111111111111" },
  ],
  new Map([["api.exa.ai", "Exa"]]),
);
const catalog = [
  { id: "1", url: "https://api.exa.ai/search", price_usd: 0.007 },
  { id: "2", url: "https://api.exa.ai/contents", price_usd: 0.001 },
  { id: "3", url: "https://api.exa.ai/answer", price_usd: 0.001 },
] as any[];
const t = (over: Partial<Transfer>): Transfer => ({ chain: "base", asset: "USDC", to: PAY.toLowerCase(), amount: 7000n, decimals: 6, tx: "0x1", time: "2026-11-26T17:46:02Z", ...over });

test("payTo decides the seller (EVM case-insensitive, across EVM chains); unknown payTo is not recorded", () => {
  assert.equal(sellers.get(PAY.toLowerCase())?.name, "Exa");
  const rows = scanRows([t({}), t({ tx: "0x2", to: "0x000000000000000000000000000000000000dead" }), t({ tx: "0x3", chain: "polygon", asset: "JPYC", amount: 2n * 10n ** 18n, decimals: 18 })], sellers, catalog, []);
  assert.deepEqual(rows.map((r) => r.tx), ["0x1", "0x3"]);
  assert.equal((rows[1] as any).amount_jpy, 2);
  assert.equal(rows[1].amount_usd, null);
});

test("the path goes in only when the seller has one endpoint at that price", () => {
  const s = sellers.get(PAY.toLowerCase())!;
  assert.equal(uniquePath(s, 0.007, catalog), "https://api.exa.ai/search");
  assert.equal(uniquePath(s, 0.001, catalog), null, "two endpoints at $0.001");
  assert.equal(uniquePath(s, null, catalog), null, "JPYC: no USD price to compare");
  const [row] = scanRows([t({ amount: 1000n })], sellers, catalog, []);
  assert.equal(row.endpoint.url, null);
});

test("no duplicates by tx; rows say only that the payment settled", () => {
  assert.equal(scanRows([t({})], sellers, catalog, [{ tx: "0x1" }]).length, 0);
  assert.equal(scanRows([t({}), t({})], sellers, catalog, []).length, 1);
  const [row] = scanRows([t({})], sellers, catalog, []);
  assert.equal((row as any).result, "payment_settled");
  assert.equal(row.http_status, null);
  assert.deepEqual(validateRow(row), []);
  assert.ok(!JSON.stringify(row).match(/"payer"|"from"/));
});
