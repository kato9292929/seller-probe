// npm run kya [-- --steps index,deposits,sanctions,arkham,clusters] [--days 30] [--limit N]
// payTo KYA: index from the daily free probe → USDC deposits (30 days) → sanctions → Arkham
// labels (paid, capped; only with PROBE_EVM_PRIVATE_KEY and KYA_ARKHAM_ENABLED=1) → clusters →
// the payment graph shown on /map (graph; needs deposits in the same run, whose transfers it reuses).
// Writes kya/*.json (new files only; log/ is never touched).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import { readBalance } from "../balance.js";
import { KYA_ATTEMPTS_FILE, spentLast7Days } from "../budget.js";
import { LOG_DIR, readRecords } from "../log.js";
import { ArkhamBuyer } from "../kya/arkham.js";
import { ArkhamFile } from "../kya/arkham-file.js";
import {
  type ArkhamRecord, BASE, type DepositSummary, type PayToIndex, type SanctionsEntry, SOLANA, arkhamFresh, arkhamQueue, arkhamRunCap, arkhamSpendable, buildClusters, buildPayToIndex,
  hashAddr, keyOf, sdnAddresses, sdnEvm, sdnSolana, summarizeDeposits,
} from "../kya/core.js";
import { type Flows, alternate, buildFlows, buildGraph, senderRef, sharedSenders } from "../kya/graph.js";
import { baseTransfers, fetchSdnCsv, oracleSanctioned, solanaTransfers } from "../kya/fetch.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DIR = resolve(ROOT, "kya");
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const steps = new Set(arg("steps", "index,deposits,sanctions,arkham,clusters,graph").split(","));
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

// 2-2 (raw senders / destinations stay in memory for 2-3 and 2-5)
const lastDeposits: DepositSummary[] = latest("deposits-")?.pay_tos ?? [];
let deposits = lastDeposits;
const raw = new Map<string, { destinations: Set<string>; earliest: string | null }>();
// Not senders in the graph: the Probe's own wallet pays every weekly target, the owner's pays many.
const ownWallets: string[] = [...JSON.parse(readFileSync(resolve(ROOT, "config/probe-wallets.json"), "utf8")).evm, JSON.parse(readFileSync(resolve(ROOT, "config/owner-wallets.json"), "utf8")).evm];
if (process.env.PROBE_EVM_PRIVATE_KEY) ownWallets.push(privateKeyToAccount(process.env.PROBE_EVM_PRIVATE_KEY as `0x${string}`).address);
let flows: Flows = new Map();
const counted = await step("deposits", async () => {
  deposits = [];
  const base = entries.filter((e) => e.network === BASE).map((e) => e.pay_to);
  const byBase = await baseTransfers(base, days, { log });
  flows = buildFlows(byBase, ownWallets);
  for (const p of base) {
    const s = summarizeDeposits(BASE, p, byBase.get(p) ?? []);
    raw.set(keyOf(BASE, p), s.raw);
    const { raw: _r, ...out } = s;
    deposits.push(out);
  }
  const sol = entries.filter((e) => e.network === SOLANA);
  for (const [i, e] of sol.entries()) {
    try {
      const r = await solanaTransfers(e.pay_to, days);
      const s = summarizeDeposits(SOLANA, e.pay_to, r.transfers, r.truncated);
      raw.set(keyOf(SOLANA, e.pay_to), s.raw);
      const { raw: _r, ...out } = s;
      deposits.push(out);
    } catch (err) {
      log(`solana ${e.pay_to.slice(0, 6)}…: ${(err as Error).message.slice(0, 120)}`);
    }
    if ((i + 1) % 10 === 0) log(`solana: ${i + 1}/${sol.length} payTos`);
  }
  write(`deposits-${date}.json`, {
    generated_at: now.toISOString(), window_days: days,
    note: "USDC received by each payTo. Sender addresses are counted, never listed; funding sources and destinations are hashed.",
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

// 2-3 (paid)
const previous: ArkhamRecord[] = readdirSync(DIR).filter((n) => /^arkham-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().flatMap((n) => JSON.parse(readFileSync(resolve(DIR, n), "utf8")).records);
if (steps.has("arkham")) {
  const key = process.env.PROBE_EVM_PRIVATE_KEY as `0x${string}` | undefined;
  if (!key || process.env.KYA_ARKHAM_ENABLED !== "1") log("arkham: skipped (needs PROBE_EVM_PRIVATE_KEY and KYA_ARKHAM_ENABLED=1)");
  else {
    const firstRun = previous.length === 0;
    // Read after the weekly purchase, so what that spent is already gone. Unreadable: nothing is bought.
    const { balance } = await readBalance("base", privateKeyToAccount(key).address);
    if (balance === null) log("arkham: wallet balance unreadable, nothing bought in this run");
    const buyer = new ArkhamBuyer(key, arkhamRunCap(firstRun), spentLast7Days(now), KYA_ATTEMPTS_FILE(), undefined, undefined, arkhamSpendable(balance));
    const file = new ArkhamFile(resolve(DIR, `arkham-${date}.json`), now.toISOString(), arkhamRunCap(firstRun));
    const queue = arkhamQueue(deposits, previous, now);
    // Wallets that paid two payTos or more take turns with the payTos; one that is itself a payTo is looked up as one.
    const known = new Set([...arkhamFresh(previous, now), ...index.entries.map((e) => keyOf(e.network, e.pay_to))]);
    const senders = sharedSenders(flows).filter((x) => !known.has(keyOf(BASE, x.address)) && !known.has(keyOf(BASE, senderRef(x.address, key))));
    let stopped = false;
    for (const x of alternate(queue, senders)) {
      const isPayTo = "pay_to" in x;
      const network = isPayTo ? x.network : BASE;
      const r = await buyer.lookup(isPayTo ? x.pay_to : x.address, network).catch((e) => (log(`arkham: ${(e as Error).message}`), undefined));
      if (r === null) { stopped = true; break; }
      if (!r) { file.save(buyer.spent); continue; }
      const { tx: _tx, ...res } = r;
      file.save(buyer.spent, { address: isPayTo ? x.pay_to : senderRef(x.address, key), network, role: isPayTo ? "pay_to" : "sender", checked_at: now.toISOString(), ...res });
    }
    // Funding sources and destinations of the payTos looked up, while the cap allows: a business
    // label is kept with its address; anything else only as its hash.
    if (!stopped && raw.size) {
      const seen = new Set(previous.filter((p) => p.role === "linked").map((p) => p.address));
      for (const d of queue) {
        const rw = raw.get(keyOf(d.network, d.pay_to));
        for (const a of [...(rw?.destinations ?? []), ...(rw?.earliest ? [rw.earliest] : [])]) {
          const h = hashAddr(a);
          if (seen.has(h) || seen.has(a)) continue;
          seen.add(h);
          const r = await buyer.lookup(a, d.network).catch(() => undefined);
          if (r === null) { stopped = true; break; }
          if (!r) { file.save(buyer.spent); continue; }
          const { tx: _tx, ...res } = r;
          file.save(buyer.spent, { address: res.label_kind === "entity" ? a : h, network: d.network, role: "linked", checked_at: now.toISOString(), ...res, ...(res.label_kind === "entity" ? { hash: h } : {}) } as ArkhamRecord);
        }
        if (stopped) break;
      }
    }
    if (buyer.halted) log(`arkham: stopped (${buyer.halted})`);
    file.save(buyer.spent);
    log(`arkham: ${file.added.length} looked up, ${file.added.filter((r) => r.labeled).length} labeled, $${Number(buyer.spent) / 1e6} spent`);
    previous.push(...file.added);
  }
}

// 2-5
if (steps.has("clusters")) {
  const labels = new Map<string, string>();
  for (const r of previous) if (r.role === "linked" && r.label_kind === "entity" && r.operator) labels.set((r as any).hash ?? hashAddr(r.address), r.operator);
  const c = buildClusters({ ...index, entries }, deposits, labels, now);
  write(`clusters-${date}.json`, c);
  const multi = c.clusters.filter((x) => x.pay_tos.length > 1 || x.n_hosts > 1);
  log(`clusters: ${multi.length} with more than one host or payTo; largest ${c.clusters[0]?.n_hosts ?? 0} hosts`);
}

if (steps.has("graph") && flows.size) {
  const g = buildGraph({ flows, entries, arkham: previous, secret: process.env.PROBE_EVM_PRIVATE_KEY ?? null, now, days });
  writeFileSync(resolve(DIR, `graph-${date}.json`), JSON.stringify(g) + "\n");
  log(`graph: ${g.pay_tos.length} payTos, ${g.senders.length} senders to two or more, ${g.links.length} links`);
}
