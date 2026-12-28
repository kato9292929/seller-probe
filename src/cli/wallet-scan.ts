// Picks up the owner's own wallet payments from the chain by address (config/owner-wallets.json) and appends the
// new ones to records/purchases.jsonl (by tx, no duplicates): USDC on Base and Solana, JPYC on Polygon, sent to the
// payTo of a seller the Probe knows (from the 402s in log/ and the curated list). Weekly, before `npm run wallet`.
// Reads only (RPC and the public catalog); pays and signs nothing. Where it got to is kept in
// targets/wallet-scan-state.json, so each run reads only the new blocks.
//   npm run wallet:scan
import "dotenv/config";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, SOLANA_TX_VERSION, USDC, USER_AGENT } from "../config.js";
import { fetchCatalog } from "../curated/sources.js";
import { parseJsonl } from "../ingest.js";
import { LOG_DIR, readRecords } from "../log.js";
import { type OwnerWallets, type Transfer, payToIndex, scanRows } from "../wallet-scan.js";

const JPYC_POLYGON = "0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29"; // 18 decimals (same contract as AgentPay402 pays)
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const RPCS = {
  base: [process.env.BASE_RPC_URL, "https://base-rpc.publicnode.com", "https://mainnet.base.org"],
  polygon: [process.env.POLYGON_RPC_URL, "https://polygon-bor-rpc.publicnode.com", "https://polygon.drpc.org"],
  solana: [process.env.SOLANA_RPC_URL, "https://api.mainnet-beta.solana.com"],
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rpc<T>(chain: keyof typeof RPCS, method: string, params: unknown[]): Promise<T> {
  let last: unknown;
  for (const u of RPCS[chain].filter(Boolean) as string[])
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json", "user-agent": USER_AGENT }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(40_000) });
        const j: any = await r.json();
        if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error).slice(0, 120)}`);
        return j.result as T;
      } catch (e) {
        last = e;
        await sleep(3000 * (i + 1));
      }
    }
  throw last;
}

const owner: OwnerWallets = JSON.parse(readFileSync(resolve(ROOT, "config/owner-wallets.json"), "utf8"));
const stateFile = resolve(ROOT, "targets/wallet-scan-state.json");
const state: { base?: number; polygon?: number; solana?: string } = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};
const sinceTs = Math.floor(Date.parse(owner.since) / 1000);
const iso = (t: number) => new Date(t * 1000).toISOString().replace(/\.000Z$/, "Z");

/** ERC-20 transfers out of the owner's EVM address for one token, from the last block read (or `since`). */
async function evmTransfers(chain: "base" | "polygon", token: string, asset: Transfer["asset"], decimals: number): Promise<{ list: Transfer[]; upTo: number }> {
  const latest = parseInt(await rpc<string>(chain, "eth_blockNumber", []), 16);
  let from = state[chain] ? state[chain]! + 1 : 0;
  if (!from) {
    // the first run: the block near `since`, estimated from the block rate (a little early)
    const t1 = parseInt((await rpc<any>(chain, "eth_getBlockByNumber", ["0x" + latest.toString(16), false])).timestamp, 16);
    const t0 = parseInt((await rpc<any>(chain, "eth_getBlockByNumber", ["0x" + (latest - 200_000).toString(16), false])).timestamp, 16);
    from = Math.max(0, Math.floor(latest - ((t1 - sinceTs) / ((t1 - t0) / 200_000)) * 1.03));
  }
  const fromTopic = "0x" + "0".repeat(24) + owner.evm.slice(2).toLowerCase();
  const logs: any[] = [];
  let step = 9_999;
  for (let b = from; b <= latest; ) {
    const e = Math.min(b + step, latest);
    try {
      logs.push(...(await rpc<any[]>(chain, "eth_getLogs", [{ address: token, fromBlock: "0x" + b.toString(16), toBlock: "0x" + e.toString(16), topics: [TRANSFER, fromTopic] }])));
      b = e + 1;
    } catch (err) {
      if (step <= 500) throw err;
      step = Math.floor(step / 2);
    }
    await sleep(300);
  }
  const list: Transfer[] = [];
  for (const l of logs) {
    const blk = await rpc<any>(chain, "eth_getBlockByNumber", [l.blockNumber, false]);
    const t = parseInt(blk.timestamp, 16);
    if (t < sinceTs) continue;
    list.push({ chain, asset, to: "0x" + l.topics[2].slice(-40), amount: BigInt(l.data), decimals, tx: l.transactionHash, time: iso(t) });
    await sleep(200);
  }
  return { list, upTo: latest };
}

/** USDC transfers the owner's Solana address signed, newer than the last one read (or `since`). */
async function solanaTransfers(): Promise<{ list: Transfer[]; newest: string | undefined }> {
  const sigs: { signature: string; blockTime: number | null; err: unknown }[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await rpc<typeof sigs>("solana", "getSignaturesForAddress", [owner.solana, { limit: 1000, ...(before ? { before } : {}), ...(state.solana ? { until: state.solana } : {}) }]);
    sigs.push(...page);
    if (page.length < 1000 || (page.at(-1)?.blockTime ?? 0) < sinceTs) break;
    before = page.at(-1)!.signature;
    await sleep(500);
  }
  const list: Transfer[] = [];
  for (const s of sigs) {
    if (s.err || (s.blockTime ?? 0) < sinceTs) continue;
    const tx = await rpc<any>("solana", "getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: SOLANA_TX_VERSION, commitment: "finalized" }]);
    await sleep(400);
    if (!tx) continue;
    const keys: string[] = tx.transaction.message.accountKeys.map((k: any) => (typeof k === "string" ? k : k.pubkey));
    const ownerOf = new Map<string, { owner: string; mint: string }>();
    for (const b of [...(tx.meta?.preTokenBalances ?? []), ...(tx.meta?.postTokenBalances ?? [])]) ownerOf.set(keys[b.accountIndex], { owner: b.owner, mint: b.mint });
    const ixs = [...tx.transaction.message.instructions, ...(tx.meta?.innerInstructions ?? []).flatMap((x: any) => x.instructions)];
    for (const ix of ixs) {
      const p = ix.parsed;
      if (!p || (p.type !== "transfer" && p.type !== "transferChecked")) continue;
      const info = p.info;
      const src = ownerOf.get(info.source);
      const dst = ownerOf.get(info.destination);
      if (info.authority !== owner.solana || src?.mint !== USDC.solana || !dst) continue;
      const amount = BigInt(info.tokenAmount?.amount ?? info.amount);
      list.push({ chain: "solana", asset: "USDC", to: dst.owner, amount, decimals: 6, tx: s.signature, time: iso(s.blockTime!) });
    }
  }
  return { list, newest: sigs[0]?.signature ?? state.solana };
}

const base = await evmTransfers("base", USDC.base, "USDC", 6);
console.log(`base: ${base.list.length} USDC transfer(s) out`);
const polygon = await evmTransfers("polygon", JPYC_POLYGON, "JPYC", 18);
console.log(`polygon: ${polygon.list.length} JPYC transfer(s) out`);
const solana = await solanaTransfers();
console.log(`solana: ${solana.list.length} USDC transfer(s) out`);

// payTo → seller: every payTo in the 402s the Probe recorded (log/, 60 days) and the curated list
const curated = JSON.parse(readFileSync(resolve(ROOT, "targets/curated.json"), "utf8"));
const names = new Map<string, string>((curated.items ?? []).map((i: any) => [String(i.host).toLowerCase(), i.operator_name]));
const observed = [
  ...readRecords(LOG_DIR(), 60, new Date()).map((r: any) => ({ host: r.host, pay_to: r.pay_to })),
  ...(curated.items ?? []).map((i: any) => ({ host: i.host, pay_to: i.pay_to })),
];
const sellers = payToIndex(observed, names);
const catalog = await fetchCatalog();
const file = resolve(ROOT, "records/purchases.jsonl");
const { rows } = parseJsonl(readFileSync(file, "utf8"));
const add = scanRows([...base.list, ...polygon.list, ...solana.list], sellers, catalog, rows);
if (add.length) appendFileSync(file, add.map((r) => JSON.stringify(r)).join("\n") + "\n");
writeFileSync(stateFile, JSON.stringify({ base: base.upTo, polygon: polygon.upTo, solana: solana.newest }, null, 1) + "\n");
for (const r of add) console.log(`+ ${r.seller} ${r.network} ${r.amount_usd ?? (r as any).amount_jpy} ${r.tx} ${r.endpoint?.url ?? "(path not known)"}`);
const all = [...base.list, ...polygon.list, ...solana.list];
console.log(`wallet:scan: ${all.length} transfer(s) out; ${add.length} new x402 payment(s) appended; ${all.filter((t) => !sellers.has(t.chain === "solana" ? t.to : t.to.toLowerCase())).length} to an unknown payTo (not recorded)`);
