// Purchases from records/purchases.jsonl (AgentPay402 wallet payments and other work), judged by
// criteria v2: every tx is checked on chain, then `classify` decides the verdict. Writes
//   targets/ingested.json        every row with its verdict (published as /data/ingested.json)
//   targets/wallet-payments.json the wallet payments whose data arrived (C3/C4), for the page
// Pays nothing and signs nothing: RPC reads only. A line that fails validation stops the run.
//   npm run wallet
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "../config.js";
import { publicRecords, tallyDelivered, verifyBaseTx, verifySolanaTx } from "../curated/wallet.js";
import { loadFeePayerMap } from "../facilitator.js";
import { type TxCheck, parseJsonl, withTransfer } from "../ingest.js";
import { classify } from "../verdict.js";

const now = new Date().toISOString();
const { rows, errors } = parseJsonl(readFileSync(resolve(ROOT, "records/purchases.jsonl"), "utf8"));
if (errors.length) {
  for (const e of errors) console.error(`records/purchases.jsonl line ${e.line}: ${e.problems.join("; ")}`);
  process.exit(1);
}
const fac = JSON.parse(readFileSync(resolve(ROOT, "config/facilitators.json"), "utf8"));
const named: string[] = fac.public_names ?? [];

const checks = new Map<string, TxCheck>();
for (const r of rows) {
  // Rows picked up from the chain by address were read from the chain already (and may be on Polygon).
  if (!r.tx || checks.has(r.tx) || (r as { result?: string }).result === "payment_settled") continue;
  const c = r.network === "solana" ? await verifySolanaTx(r.tx) : await verifyBaseTx(r.tx);
  checks.set(r.tx, c);
}
const judged = rows.map((r) => withTransfer(r, r.tx ? checks.get(r.tx) : undefined));
const ingested = judged.map((r) => {
  // The chain shows the payment settled, not whether the data arrived: no verdict, only "payment_settled".
  if ((r as { result?: string }).result === "payment_settled") {
    console.log(`${r.source} ${r.network ?? "-"} ${r.seller ?? "-"} → payment settled`);
    return { ...r, verdict: null, criteria_version: null, verdict_reason: "payment settled on chain (delivery not known from the chain)" };
  }
  const v = classify(r);
  console.log(`${r.source} ${r.network ?? "-"} ${r.seller ?? r.endpoint?.url ?? "-"} → ${v.verdict ?? "-"} (${v.reason.slice(0, 100)})`);
  const { legacy_note, fee_payer, settle_sender, ...pub } = r;
  return { ...pub, legacy: legacy_note ? true : undefined, verdict: v.verdict, criteria_version: v.criteria_version, verdict_reason: v.reason };
});
writeFileSync(resolve(ROOT, "targets/ingested.json"), JSON.stringify({ generated_at: now, rows: ingested }, null, 1) + "\n");
const records = publicRecords(judged, loadFeePayerMap(), named, now);
writeFileSync(
  resolve(ROOT, "targets/wallet-payments.json"),
  JSON.stringify({ generated_at: now, note: "Wallet payments through AgentPay402 whose data arrived (criteria v2: C3 or C4). No payer address is kept.", records, by_facilitator: tallyDelivered(records) }, null, 1) + "\n",
);
console.log(`judged ${ingested.length} row(s); published ${records.length} wallet payment(s)`);
