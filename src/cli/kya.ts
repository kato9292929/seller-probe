// npm run kya [-- --steps index,deposits,sanctions,clusters] [--days 30] [--limit N]
// payTo KYA: index from the daily free probe → USDC deposits (30 days) → sanctions → clusters.
// Public data only; nothing is paid.
// Writes kya/*.json (new files only; log/ is never touched).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOG_DIR, readRecords } from "../log.js";
import {
  BASE, type DepositSummary, type PayToIndex, type SanctionsEntry, SOLANA, buildClusters, buildPayToIndex, sdnAddresses, sdnEvm, sdnSolana, summarizeDeposits,
} from "../kya/core.js";
import { baseTransfers, fetchSdnCsv, oracleSanctioned, solanaTransfers } from "../kya/fetch.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DIR = resolve(ROOT, "kya");
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const steps = new Set(arg("steps", "index,deposits,sanctions,clusters").split(","));
const days = Number(arg("days", "30"));
const limit = Number(arg("limit", "0")) || Infinity;
const now = new Date();
const date = now.toISOString().slice(0, 10);
const log = (s: string) => console.log(`[kya] ${s}`);
mkdirSync(DIR, { recursive: true });
const write = (name: string, v: unknown) => writeFileSync(resolve(DIR, name), JSON.stringify(v, null, 1) + "\n");
const latest = (prefix: string) => {
  const f = readdirSync(DIR).filter((n) => n.startsWith(prefix) && n.endsWith(".json")).sort().at(-1);
  return f ? JSON.parse(readFileSync(resolve(DIR, f), "utf8")) : null;
};

/** One step that fails (a public RPC, the OFAC list) does not stop the ones after it. */
async function step(name: string, run: () => Promise<void>): Promise<boolean> {
  if (!steps.has(name)) return true;
  try {
    await run();
    return true;
  } catch (e) {
    log(`${name} failed: ${(e as Error).message.slice(0, 200)}`);
    process.exitCode = 1;
    return false;
  }
}

// 2-1
let index: PayToIndex;
if (steps.has("index") || !existsSync(resolve(DIR, "payto-index.json"))) {
  index = buildPayToIndex(readRecords(LOG_DIR(), 7, now) as any, now, 7);
  write("payto-index.json", index);
  log(`index: ${index.entries.length} payTos (${index.entries.filter((e) => e.network === BASE).length} Base, ${index.entries.filter((e) => e.network === SOLANA).length} Solana)`);
} else index = JSON.parse(readFileSync(resolve(DIR, "payto-index.json"), "utf8"));
const entries = index.entries.slice(0, limit);

// 2-2 (raw senders and destinations are never written)
const lastDeposits: DepositSummary[] = latest("deposits-")?.pay_tos ?? [];
let deposits = lastDeposits;
const counted = await step("deposits", async () => {
  const counts: DepositSummary[] = [];
  // The Probe's own wallets, from its purchase records: held in memory, never written or logged.
  const own = new Set((readRecords(LOG_DIR(), 400, now) as any[]).flatMap((r) => (r.kind === "paid" && typeof r.payer === "string" ? [/^0x/i.test(r.payer) ? r.payer.toLowerCase() : r.payer] : [])));
  if (!own.size) throw new Error("no wallet of the Probe in the purchase records");
  const end = Math.floor(now.getTime() / 1000);
  const base = entries.filter((e) => e.network === BASE).map((e) => e.pay_to);
  const readBase = async () => {
    const byBase = await baseTransfers(base, days, { log, end });
    for (const p of base) {
      const { raw: _r, ...out } = summarizeDeposits(BASE, p, byBase.get(p) ?? [], false, own);
      counts.push(out);
    }
  };
  const sol = entries.filter((e) => e.network === SOLANA);
  const readSolana = async () => {
    for (const [i, e] of sol.entries()) {
      try {
        const r = await solanaTransfers(e.pay_to, days, { end });
        const { raw: _r, ...out } = summarizeDeposits(SOLANA, e.pay_to, r.transfers, r.truncated, own);
        counts.push(out);
      } catch (err) {
        log(`solana ${e.pay_to.slice(0, 6)}…: ${(err as Error).message.slice(0, 120)}`);
      }
      if ((i + 1) % 10 === 0) log(`solana: ${i + 1}/${sol.length} payTos`);
    }
  };
  await Promise.all([readBase(), readSolana()]); // two different RPCs
  deposits = counts;
  write(`deposits-${date}.json`, {
    generated_at: now.toISOString(), window_days: days, from: new Date((end - days * 86_400) * 1000).toISOString(), to: new Date(end * 1000).toISOString(),
    note: "USDC received by each payTo, without the Probe's own payments. Sender addresses are counted, never listed; funding sources and destinations are hashed.",
    sources: { base: "eth_getLogs on the USDC contract (public RPC)", solana: "USDC token-account balance changes (public RPC)" },
    pay_tos: deposits,
  });
  log(`deposits: ${deposits.filter((d) => d.deposits_30d > 0).length}/${deposits.length} payTos received USDC in ${days} days`);
});
if (!counted) deposits = lastDeposits;

// 2-4
await step("sanctions", async () => {
  const sdn = sdnAddresses(await fetchSdnCsv());
  const evm = sdnEvm(sdn);
  const sol = sdnSolana(sdn);
  const out: SanctionsEntry[] = [];
  for (const e of entries) {
    if (e.network === BASE) {
      const oracle = await oracleSanctioned(e.pay_to);
      const listed = evm.has(e.pay_to);
      out.push({ network: e.network, pay_to: e.pay_to, sanctioned: listed || oracle === true ? true : oracle === null ? null : false, sources: [...(oracle === true ? ["chainalysis_oracle"] : []), ...(listed ? ["ofac_sdn"] : [])] });
    } else out.push({ network: e.network, pay_to: e.pay_to, sanctioned: sol.has(e.pay_to), sources: sol.has(e.pay_to) ? ["ofac_sdn"] : [] });
  }
  write(`sanctions-${date}.json`, {
    checked_at: now.toISOString(),
    sources: { evm: "Chainalysis sanctions oracle (Ethereum mainnet, isSanctioned) and the OFAC SDN list", solana: "OFAC SDN list (digital currency addresses)" },
    sanctioned: out.filter((s) => s.sanctioned).length, unchecked: out.filter((s) => s.sanctioned === null).length, entries: out,
  });
  log(`sanctions: ${out.filter((s) => s.sanctioned).length} sanctioned, ${out.filter((s) => s.sanctioned === null).length} unchecked`);
});

// 2-5
if (steps.has("clusters")) {
  const c = buildClusters({ ...index, entries }, deposits, now);
  write(`clusters-${date}.json`, c);
  const multi = c.clusters.filter((x) => x.pay_tos.length > 1 || x.n_hosts > 1);
  log(`clusters: ${multi.length} with more than one host or payTo; largest ${c.clusters[0]?.n_hosts ?? 0} hosts`);
}
