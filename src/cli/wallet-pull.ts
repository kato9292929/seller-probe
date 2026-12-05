// Pulls the owner's own wallet payments from AgentPay402 (GET /api/owner-records, kept there 7 days) and
// appends the new ones to records/purchases.jsonl (append-only). A request already on file (by the SHA-256
// of its request id, or by its tx) is not added again. Run daily (free-daily.yml), then `npm run wallet`.
//   AGENTPAY_RECORDS_TOKEN=… npm run wallet:pull
// No token: nothing is pulled (exit 0). Reads only; pays and signs nothing.
import "dotenv/config";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, USER_AGENT } from "../config.js";
import { type AgentPayRecord, newLines, parseJsonl, validateRow } from "../ingest.js";

const token = process.env.AGENTPAY_RECORDS_TOKEN;
const url = process.env.AGENTPAY_RECORDS_URL || "https://agentpay.x402jp.com/api/owner-records";
if (!token) {
  console.log("wallet:pull skipped: AGENTPAY_RECORDS_TOKEN is not set");
  process.exit(0);
}
const r = await fetch(url, { headers: { authorization: `Bearer ${token}`, "user-agent": USER_AGENT }, signal: AbortSignal.timeout(30_000) });
if (!r.ok) {
  console.error(`wallet:pull: ${url} answered HTTP ${r.status}`);
  process.exit(1);
}
const { records } = (await r.json()) as { records: AgentPayRecord[] };
const file = resolve(ROOT, "records/purchases.jsonl");
const { rows } = parseJsonl(readFileSync(file, "utf8"));
const add = newLines(rows, records ?? []);
for (const line of add) {
  const p = validateRow(line);
  if (p.length) throw new Error(`a pulled record does not fit records/purchases.jsonl: ${p.join("; ")}`);
}
if (add.length) appendFileSync(file, add.map((l) => JSON.stringify(l)).join("\n") + "\n");
console.log(`wallet:pull: ${records?.length ?? 0} record(s) from AgentPay402, ${add.length} new appended`);
