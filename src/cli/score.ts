import "dotenv/config";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "../config.js";
import { LOG_DIR, SELF_CHECK_DIR, readRecords } from "../log.js";
import { curatedReport, judgeRow } from "../curated/publish.js";
import { mcpIndex } from "../mcp-index.js";
import type { ShapeMap } from "../verdict.js";
import { existsSync, readdirSync } from "node:fs";
import { refreshRfqSnapshot, rfqForHost } from "../rfq.js";
import { reportSummary } from "../reports.js";
import { applyReconciliations, outcomeOf } from "../outcome.js";
import { isProbeTimeout } from "../probe-fault.js";
import { type Weights, scoreHosts } from "../score.js";
import { latestTargets } from "../targets.js";
import { runStatus } from "../run-status.js";
import { kyaIndex } from "../kya/core.js";
import { mapData } from "../kya/graph.js";
import { KYA_METHOD } from "../kya/method.js";

const OUT = resolve(ROOT, process.env.PROBE_PUBLIC_DIR ?? "dist/data");
const weights: Weights = JSON.parse(readFileSync(resolve(ROOT, "config/weights.json"), "utf8"));
const now = new Date();
const records = applyReconciliations(readRecords(LOG_DIR(), weights.window_days, now));
const scores = scoreHosts(records, weights, now);
const rfq = await refreshRfqSnapshot();
// Buyer reports (POST /reports): counted apart, never part of a score. null without a KV.
const reports = await reportSummary();

const HISTORY_KEYS = [
  "ts", "kind", "url", "reachable", "http_status", "status_402", "spec_version", "fields_valid", "field_problems", "asset_known", "network",
  "pay_to", "amount", "payto_stable", "latency_402_ms", "error", "skipped", "settle_ok", "tx", "tx_source", "onchain_ok", "onchain_detail",
  "delivered", "not_delivered", "latency_paid_ms", "cache_header", "facilitator", "outcome", "x402_error", "error_body", "dry_run", "receipt_advertised", "receipt_ok", "receipt_reason", "eip712_filled",
  "chain", "payer", "response_sha256", "receipt", "price_check", "price_mismatch", "overcharged", "resolution",
];
// `outcome` is read again for every paid row (rows written before a class existed, and rows a
// `paid_resolution` re-reads); read-time only, the log is not rewritten.
const pick = (r: Record<string, unknown>) => {
  const o = Object.fromEntries(HISTORY_KEYS.filter((k) => k in r).map((k) => [k, r[k]]));
  if (r.kind === "paid" && outcomeOf(r)) o.outcome = outcomeOf(r);
  if (isProbeTimeout(r as any)) o.probe_fault = true; // shown in the history, not scored
  return o;
};

// Which popular hosts the paid probe left out because a bare GET cannot buy them.
let paidTargets: Record<string, unknown> | null = null;
// Per host, what the latest selection judged: buyable with a bare GET (selected), or not and why.
const judged = new Map<string, { buyable: boolean; reason: string | null; evidence?: Record<string, unknown> }>();
const catalogOf = new Map<string, { url: string; price_usd: number }>();
try {
  const t = latestTargets();
  for (const x of t.free) catalogOf.set(x.host, { url: x.url, price_usd: x.price_usd });
  for (const x of [...t.paid.top, ...t.paid.random]) judged.set(x.host, { buyable: true, reason: null });
  for (const d of t.paid.screened?.dropped ?? [])
    if (/^(requires_input|requires_auth|no_402|not_payable)/.test(d.reason)) judged.set(d.host, { buyable: false, reason: d.reason, evidence: d.evidence });
  paidTargets = {
    date: t.date,
    phase: t.paid.phase,
    top: t.paid.top.map((x) => x.host),
    random: t.paid.random.map((x) => x.host),
    requires_input: t.paid.screened?.requires_input ?? null,
    dropped: t.paid.screened?.dropped ?? null,
  };
} catch {
  paidTargets = null;
}

/**
 * For buyers checking a seller before paying (RFQ, Autonomous Agent):
 *  - buyable_without_input: true = picked by the latest selection; false = screened out as not
 *    buyable with a bare GET (input or auth required, no 402, nothing payable); null = not judged
 *    (outside the ranking, over the price cap, or excluded);
 *  - requires_input_reason: when an input/auth requirement was the reason, its source (the 402's
 *    schema, or the seller's own error answer) and the evidence;
 *  - last_paid: the latest purchase that was sent.
 */
const lastPaidBy = new Map<string, (typeof records)[number]>();
for (const r of records) {
  if (r.kind !== "paid" || r.skipped || r.dry_run) continue;
  const cur = lastPaidBy.get(r.host);
  if (!cur || r.ts > cur.ts) lastPaidBy.set(r.host, r);
}
function buyerView(host: string) {
  const j = judged.get(host);
  const req = j?.reason && /^requires_(input|auth)/.test(j.reason) ? j.reason : null;
  const last = lastPaidBy.get(host);
  return {
    catalog: catalogOf.get(host) ?? null,
    buyer_reports: reports ? (reports.by_host[host] ?? 0) : null,
    buyable_without_input: j ? j.buyable : null,
    requires_input_reason: req
      ? { source: req.includes("(observed)") ? "observed" : "schema", reason: req, evidence: j?.evidence ?? null }
      : null,
    last_paid: last
      ? {
          date: last.ts.slice(0, 10), ts: last.ts, outcome: outcomeOf(last),
          amount: (last.amount ?? null) as string | null, price_usd: last.amount ? Number(last.amount) / 1e6 : null,
          network: (last.network ?? null) as string | null, latency_ms: (last.latency_paid_ms ?? null) as number | null,
        }
      : null,
  };
}

rmSync(resolve(OUT, "hosts"), { recursive: true, force: true });
mkdirSync(resolve(OUT, "hosts"), { recursive: true });
const generated_at = now.toISOString();
// Grouped once: filtering every record again for each host made the build take 15+ minutes.
const rowsOf = new Map<string, typeof records>();
for (const r of records) {
  if (r.kind !== "free" && r.kind !== "paid") continue;
  const rows = rowsOf.get(r.host);
  if (rows) rows.push(r);
  else rowsOf.set(r.host, [r]);
}
for (const s of scores) {
  const history = (rowsOf.get(s.host) ?? [])
    .sort((a, b) => b.ts.localeCompare(a.ts))
    .slice(0, 60)
    .map(pick);
  writeFileSync(resolve(OUT, "hosts", `${s.host}.json`), JSON.stringify({ generated_at, weights_version: weights.version, ...s, ...buyerView(s.host), rfq: rfqForHost(rfq, s.host), history }) + "\n");
}
const list = scores.map(({ items, ...s }) => {
  const v = buyerView(s.host);
  return { ...s, buyable_without_input: v.buyable_without_input, last_paid: v.last_paid ? { outcome: v.last_paid.outcome } : null, rfq: rfqForHost(rfq, s.host) };
});
writeFileSync(
  resolve(OUT, "scores.json"),
  JSON.stringify({
    generated_at, window_days: weights.window_days, weights_version: weights.version, hosts: list.length,
    rfq: { status: rfq.status, fetched_at: rfq.fetched_at, note: rfq.note ?? null, used_in_score: false },
    reports: reports ? { received: reports.received, hosts: reports.hosts, used_in_score: false } : null,
    price_mismatch: { hosts: list.filter((s) => s.n_price_mismatch > 0).length, purchases: list.reduce((n, s) => n + s.n_price_mismatch, 0) },
    paid_targets: paidTargets,
    scores: list,
  }) + "\n",
);
// Curated purchases (criteria v2 verdicts with evidence), old "paid, not delivered" re-read, JIN/OSD apart.
const shapesFile = resolve(ROOT, "targets/output-shapes.json");
const shapes: ShapeMap = new Map(
  Object.entries<any>(existsSync(shapesFile) ? JSON.parse(readFileSync(shapesFile, "utf8")).shapes : {}).map(([k, v]) => [k, { schema: { required: v.required }, type: v.type }]),
);
const criteria = {
  versions: JSON.parse(readFileSync(resolve(ROOT, "config/criteria-versions.json"), "utf8")),
  published_figures: JSON.parse(readFileSync(resolve(ROOT, "config/published-figures.json"), "utf8")).figures,
};
const curatedRecords = applyReconciliations(readRecords(LOG_DIR(), 400, now));
// Every purchase ever made by the Probe, judged with the current criteria (v1 kept beside it), plus
// the rows from records/purchases.jsonl (npm run wallet): /data/verdicts.json.
const ingestedFile = resolve(ROOT, "targets/ingested.json");
writeFileSync(
  resolve(OUT, "verdicts.json"),
  JSON.stringify({
    generated_at: now.toISOString(), criteria,
    probe: curatedRecords.filter((r: any) => r.kind === "paid" && !r.dry_run).map((r: any) => ({
      ts: r.ts, host: r.host, url: r.request?.url ?? r.url, curated_id: r.curated_id ?? null, tx: r.tx ?? null, ...judgeRow(r, shapes),
    })),
    other: existsSync(ingestedFile) ? JSON.parse(readFileSync(ingestedFile, "utf8")).rows.map((r: any) => ({
      ts: r.attempted_at, source: r.source, url: r.endpoint?.url ?? null, seller: r.seller ?? null, tx: r.tx, verdict: r.verdict, reason: r.verdict_reason, criteria_version: r.criteria_version,
    })) : [],
  }) + "\n",
);
const curatedFile = resolve(ROOT, "targets/curated.json");
const walletPaymentsFile = resolve(ROOT, "targets/wallet-payments.json");
const walletPayments = existsSync(walletPaymentsFile) ? JSON.parse(readFileSync(walletPaymentsFile, "utf8")) : null;
const curatedPage = curatedReport({
    records: curatedRecords as any, shapes, criteria,
    selfChecks: readRecords(SELF_CHECK_DIR(), 60, now) as any,
    curated: existsSync(curatedFile) ? JSON.parse(readFileSync(curatedFile, "utf8")) : null,
    operators: existsSync(resolve(ROOT, "targets/operators.json")) ? JSON.parse(readFileSync(resolve(ROOT, "targets/operators.json"), "utf8")).operators : [],
    now,
  });
writeFileSync(resolve(OUT, "curated.json"), JSON.stringify(curatedPage) + "\n");
// /map: the latest payment graph (kya/graph-*.json), with the weekly purchase's sellers and results.
const graphFile = existsSync(resolve(ROOT, "kya")) ? readdirSync(resolve(ROOT, "kya")).filter((n) => /^graph-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().at(-1) : undefined;
if (graphFile) writeFileSync(resolve(OUT, "map.json"), JSON.stringify(mapData(JSON.parse(readFileSync(resolve(ROOT, "kya", graphFile), "utf8")), curatedPage.items)) + "\n");
// What the MCP server, /api/v1/check and /badge read (the same records and list as above).
writeFileSync(
  resolve(OUT, "mcp-index.json"),
  JSON.stringify(mcpIndex({ records: curatedRecords as any, curated: existsSync(curatedFile) ? JSON.parse(readFileSync(curatedFile, "utf8")) : null, shapes, criteria, now, kya: kyaFromFiles() })) + "\n",
);
// What the KYA fields mean and how far the latest run got (the criteria page).
writeFileSync(resolve(OUT, "kya.json"), JSON.stringify({ generated_at, method: KYA_METHOD, summary: kyaSummary() }) + "\n");
// Successful wallet payments (npm run wallet): published as is; no failed attempt, no payer address.
if (walletPayments) writeFileSync(resolve(OUT, "wallet-payments.json"), JSON.stringify(walletPayments) + "\n");
if (existsSync(ingestedFile)) writeFileSync(resolve(OUT, "ingested.json"), readFileSync(ingestedFile, "utf8"));
writeFileSync(resolve(OUT, "weights.json"), JSON.stringify(weights, null, 1) + "\n");
// payTo KYA (kya/, npm run kya): the latest file of each kind, all Arkham files.
function kyaFromFiles() {
  const dir = resolve(ROOT, "kya");
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir).sort();
  const last = (p: string) => {
    const f = names.filter((n) => n.startsWith(p) && n.endsWith(".json")).at(-1);
    return f ? JSON.parse(readFileSync(resolve(dir, f), "utf8")) : null;
  };
  const sanctions = last("sanctions-");
  return kyaIndex({
    index: existsSync(resolve(dir, "payto-index.json")) ? JSON.parse(readFileSync(resolve(dir, "payto-index.json"), "utf8")) : null,
    deposits: last("deposits-")?.pay_tos ?? [],
    sanctions: sanctions?.entries ?? [],
    arkham: names.filter((n) => /^arkham-\d{4}-\d{2}-\d{2}\.json$/.test(n)).flatMap((n) => JSON.parse(readFileSync(resolve(dir, n), "utf8")).records),
    clusters: last("clusters-"),
    checkedAt: sanctions?.checked_at ?? null,
  });
}
function kyaSummary() {
  const dir = resolve(ROOT, "kya");
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir).sort();
  const last = (p: string) => {
    const f = names.filter((n) => n.startsWith(p) && n.endsWith(".json")).at(-1);
    return f ? JSON.parse(readFileSync(resolve(dir, f), "utf8")) : null;
  };
  const idx = existsSync(resolve(dir, "payto-index.json")) ? JSON.parse(readFileSync(resolve(dir, "payto-index.json"), "utf8")) : null;
  const dep = last("deposits-");
  const san = last("sanctions-");
  const cl = last("clusters-");
  const ark = names.filter((n) => /^arkham-\d{4}-\d{2}-\d{2}\.json$/.test(n)).map((n) => JSON.parse(readFileSync(resolve(dir, n), "utf8")));
  const multi = (cl?.clusters ?? []).filter((c: any) => c.pay_tos.length > 1 || c.n_hosts > 1);
  return {
    pay_tos: idx ? { base: idx.entries.filter((e: any) => e.network === "eip155:8453").length, solana: idx.entries.filter((e: any) => e.network !== "eip155:8453").length } : null,
    with_deposits_30d: dep ? dep.pay_tos.filter((d: any) => d.deposits_30d > 0).length : null,
    sanctioned: san?.sanctioned ?? null, sanctions_checked_at: san?.checked_at ?? null,
    arkham: ark.length ? { looked_up: ark.reduce((n, a) => n + a.looked_up, 0), labeled: ark.reduce((n, a) => n + a.labeled, 0), spent_usd: ark.reduce((n, a) => n + a.spent_usd, 0) } : null,
    clusters: cl ? { groups: multi.length, largest_hosts: multi[0]?.n_hosts ?? 0, note: cl.note } : null,
  };
}
// Last successful measurement (from the records) and failed scheduled runs (status/last-failure.json).
const failureFile = resolve(ROOT, "status/last-failure.json");
writeFileSync(
  resolve(OUT, "status.json"),
  JSON.stringify({ generated_at, ...runStatus(curatedRecords as any, existsSync(failureFile) ? JSON.parse(readFileSync(failureFile, "utf8")) : {}) }) + "\n",
);
console.log(`scored ${list.length} hosts (${list.filter((s) => s.coverage === "full").length} full, rest free_only) from ${records.length} records → ${OUT}`);
