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
import { type ByUrl, type TxCheck, forCriteria, parseJsonl, withTransfer } from "../ingest.js";
import { CRITERIA_VERSION, classify } from "../verdict.js";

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
  if (!r.tx || checks.has(r.tx) || r.network === "lightning") continue; // Lightning: the preimage check, no RPC
  const c = r.network === "solana" ? await verifySolanaTx(r.tx) : await verifyBaseTx(r.tx);
  checks.set(r.tx, c);
}
const byUrl: ByUrl = JSON.parse(readFileSync(resolve(ROOT, "targets/output-shapes.json"), "utf8")).by_url ?? {};
// An AgentPay402 check is used as received under the criteria it was made with; under later criteria a row is
// checked again from its kept shape, or (a check on values) keeps the version it was checked under.
const judged = rows.map((r) => withTransfer(forCriteria(r, CRITERIA_VERSION, byUrl), r.tx ? checks.get(r.tx) : undefined));
const ingested = judged.map((r) => {
  const c = classify(r);
  const at = (r as { judged_at_version?: string }).judged_at_version;
  const v = at ? { ...c, criteria_version: at as typeof c.criteria_version, reason: `${c.reason} (as checked under ${at}; a check on values is not re-judged)` } : c;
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
