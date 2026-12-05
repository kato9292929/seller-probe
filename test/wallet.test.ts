import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { curatedReport } from "../src/curated/publish.js";
import { type WalletRecord, publicRecords, settledBy, tallyDelivered } from "../src/curated/wallet.js";
import { type IngestRow, type TxCheck, withTransfer } from "../src/ingest.js";

const map = { PAYAI_FP: "PayAI", CB_FP: "Coinbase" };
const rec = (over: Partial<IngestRow>): IngestRow => ({
  source: "agentpay", endpoint: { method: "GET", url: "https://h/x" }, request: { values: [], source: "402" }, network: "solana", tx: "sig1",
  http_status: 200, body_head: "{}", body_sha256: null, content_type: "application/json", attempted_at: "2026-11-26T04:00:00Z",
  seller: "s", wallet: "Phantom", fee_payer: "PAYAI_FP", amount_usd: 0.01, ...over,
});
const final: TxCheck = { finalized: true, error: null, block_time: "2026-11-26T04:00:00.000Z" };

test("who settled: PayAI named (its /supported), others shortened; Base shows the settle sender, unnamed", () => {
  assert.equal(settledBy({ network: "solana", fee_payer: "PAYAI_FP" }, map, ["PayAI"]), "PayAI");
  assert.equal(settledBy({ network: "solana", fee_payer: "CB_FP_LONGADDRESS" }, { CB_FP_LONGADDRESS: "Coinbase" }, ["PayAI"]), "CB_FP…", "named only from /supported");
  assert.equal(settledBy({ network: "solana", fee_payer: "2hjRxUkyYRGGjKTVZc5hxss7ZmdXZfZKHgvKYneyVQaU" }, map, ["PayAI"]), "2hjRx…");
  assert.equal(settledBy({ network: "base", fee_payer: null, settle_sender: "0xB87E1A2cc2B4643F2892768e80e41167F17C5860" }, map, ["PayAI"]), "0xB87E…");
});

test("wallet payments go through the same verdict (v2): only rows whose data arrived after a transfer on chain are shown", () => {
  const rows = [
    rec({}),
    rec({ tx: "sig2" }),
    rec({ tx: null, http_status: 402, fee_payer: "CB_FP" }),
    rec({ tx: "sig3", http_status: 503 }),
    rec({ network: "base", wallet: "Rabby", wallet_account: "eoa", fee_payer: null, settle_sender: "0xa32cCda98ba7529705a059Bd2d213Da8de10d101", tx: "0xbase" }),
  ];
  const checks = new Map<string, TxCheck>([["sig1", final], ["sig2", { finalized: false, error: "not found", block_time: null }], ["sig3", final], ["0xbase", final]]);
  const judged = rows.map((r) => withTransfer(r, r.tx ? checks.get(r.tx) : undefined));
  const out = publicRecords(judged, map, ["PayAI"], "2026-11-26T06:00:00Z");
  assert.deepEqual(out.map((r) => r.tx), ["sig1", "0xbase"], "unconfirmed (B4), refused (B2) and paid-not-delivered (C1) are not shown");
  assert.deepEqual(out.map((r) => r.verdict), ["C4", "C4"]);
  assert.deepEqual([out[1].wallet_account, out[1].facilitator], ["eoa", "0xa32c…"]);
  assert.deepEqual(tallyDelivered(out).map((t) => [t.facilitator, t.delivered]), [["0xa32c…", 1], ["PayAI", 1]]);
  for (const r of out) for (const k of Object.keys(r)) assert.ok(!/reason|outcome|payer|authority|^from$|request_id|approve|header|precheck|outlook/i.test(k), k);
});

test("the published file holds the successful wallet payments and nothing else", () => {
  const d = JSON.parse(readFileSync(new URL("../targets/wallet-payments.json", import.meta.url), "utf8"));
  assert.equal(d.records.length, 12);
  assert.deepEqual(d.records.map((r: any) => r.seller), ["Nansen", "Tanod", "citable.run", "solpulsedata", "Losbeto", "Xynaptic", "Agent Data", "NZ Data", "Exa", "StableEnrich", "StableEnrich", "Exa"]);
  assert.ok(d.records.every((r: any) => r.verified_onchain.finalized === true));
  assert.ok(!JSON.stringify(d).match(/fee_payer_transferring_funds|BlockhashNotFound|upstream_unavailable|wallet_precheck|outlook/));
  // the failed attempts stay in the config as records
  const src = JSON.parse(readFileSync(new URL("../config/wallet-payments.json", import.meta.url), "utf8"));
  assert.ok(src.records.some((r: WalletRecord) => r.outcome !== "delivered"));
});

test("curated.json carries no wallet_precheck and the cards no Phantom outlook", () => {
  const curated = JSON.parse(readFileSync(new URL("../targets/curated.json", import.meta.url), "utf8"));
  const r = curatedReport({ records: [], selfChecks: [], curated, now: new Date("2026-11-26T00:00:00Z") });
  const s = JSON.stringify(r);
  assert.ok(!s.includes("wallet_precheck") && !s.includes("phantom"));
});
