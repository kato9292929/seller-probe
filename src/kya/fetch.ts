// Network reads for the KYA (public RPCs and the OFAC list; no key). Every call here is a read; nothing is sent to a seller.
import { SOLANA_TX_VERSION, USDC } from "../config.js";
import { baseBlockAt } from "../chains/base-time.js";
import { rpc, sleep } from "../chains/rpc.js";
import { BASE, SOLANA, type Transfer, addTransfer } from "./core.js";

export const KYA_BASE_RPC = () => process.env.KYA_BASE_RPC_URL || "https://base-rpc.publicnode.com";
export const KYA_ETH_RPC = () => process.env.KYA_ETH_RPC_URL || "https://ethereum-rpc.publicnode.com";
export const KYA_SOLANA_RPC = () => process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
export const SDN_CSV_URL = "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.CSV";
/** Chainalysis sanctions oracle (Ethereum mainnet): isSanctioned(address) → bool. */
export const CHAINALYSIS_ORACLE = "0x40C57923924B5c5c5455c48D93317139ADDaC8fb";

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const topicOf = (a: string) => "0x" + "0".repeat(24) + a.slice(2).toLowerCase();
const addrOf = (t: string) => "0x" + t.slice(26).toLowerCase();
/** USDC transfers into (side "to") or out of (side "from") the given payTos, split on errors. */
async function baseLogs(url: string, side: "from" | "to", addrs: string[], from: number, to: number, out: Transfer[]): Promise<void> {
  const topics = side === "to" ? [TRANSFER, null, addrs.map(topicOf)] : [TRANSFER, addrs.map(topicOf)];
  const params = [{ address: BASE_USDC, fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16), topics }];
  try {
    // Too many results is not worth a retry: the same range fails the same way.
    const logs: any[] = await rpc(url, "eth_getLogs", params, 1).catch((e) => {
      if (/max results/.test(String(e))) throw e;
      return rpc(url, "eth_getLogs", params, 3);
    });
    for (const l of logs) out.push({ from: addrOf(l.topics[1]), to: addrOf(l.topics[2]), amount: BigInt(l.data), ts: l.blockTimestamp ? Number(l.blockTimestamp) : undefined });
  } catch (e) {
    if (to - from < 500) throw e;
    const mid = Math.floor((from + to) / 2);
    await baseLogs(url, side, addrs, from, mid, out);
    await baseLogs(url, side, addrs, mid + 1, to, out);
  }
}

/** Last `days` days of USDC in and out of Base payTos, summed per pair of wallets. Times are unix seconds. */
export async function baseTransfers(payTos: string[], days = 30, opt: { url?: string; batch?: number; chunk?: number; log?: (s: string) => void; end?: number } = {}): Promise<Map<string, Transfer[]>> {
  const url = opt.url ?? KYA_BASE_RPC();
  const batch = opt.batch ?? 1500;
  const chunk = opt.chunk ?? 49_000; // publicnode caps eth_getLogs at 50,000 blocks
  const end = opt.end ?? Math.floor(Date.now() / 1000);
  const tip = Number(BigInt(await rpc(url, "eth_blockNumber", [])));
  const start = await baseBlockAt(end - days * 86_400, tip);
  const head = (await baseBlockAt(end, tip + 1)) - 1; // the last block before `end`
  opt.log?.(`base: ${days} days = blocks ${start}–${head}`);
  const byPayTo = new Map<string, Map<string, Transfer>>(payTos.map((p) => [p.toLowerCase(), new Map()]));
  const read = async (side: "to" | "from") => {
    for (let i = 0; i < payTos.length; i += batch) {
      const addrs = payTos.slice(i, i + batch).map((a) => a.toLowerCase());
      const set = new Set(addrs);
      for (let b = start; b <= head; b += chunk) {
        const got: Transfer[] = [];
        await baseLogs(url, side, addrs, b, Math.min(head, b + chunk - 1), got);
        for (const t of got) {
          const k = side === "to" ? t.to : t.from;
          if (set.has(k)) addTransfer(byPayTo.get(k)!, t);
        }
        await sleep(150);
      }
      opt.log?.(`base: ${side === "to" ? "in" : "out"} ${Math.min(i + batch, payTos.length)}/${payTos.length} payTos`);
    }
  };
  await Promise.all([read("to"), read("from")]);
  return new Map([...byPayTo].map(([p, pairs]) => [p, [...pairs.values()]]));
}

/** USDC token-balance changes of one Solana payTo's token accounts over the last `days` days. */
export async function solanaTransfers(owner: string, days = 30, opt: { url?: string; maxSigs?: number; maxTx?: number; end?: number } = {}): Promise<{ transfers: Transfer[]; truncated: boolean }> {
  const url = opt.url ?? KYA_SOLANA_RPC();
  const maxSigs = opt.maxSigs ?? 1000;
  const maxTx = opt.maxTx ?? 60; // the public RPC takes 1–3 s per transaction; past this the payTo is marked truncated
  const end = opt.end ?? Math.floor(Date.now() / 1000);
  const cutoff = end - days * 86_400;
  const accts: any = await rpc(url, "getTokenAccountsByOwner", [owner, { mint: USDC.solana }, { encoding: "jsonParsed" }]);
  const atas: string[] = (accts?.value ?? []).map((a: any) => a.pubkey);
  const transfers: Transfer[] = [];
  let truncated = false;
  for (const ata of atas) {
    const sigs: { signature: string; blockTime: number | null; err: unknown }[] = [];
    let before: string | undefined;
    for (;;) {
      const page: any[] = await rpc(url, "getSignaturesForAddress", [ata, { limit: 1000, ...(before ? { before } : {}) }]);
      await sleep(120);
      if (!page.length) break;
      let older = false;
      for (const s of page) {
        if (s.blockTime != null && s.blockTime < cutoff) { older = true; break; }
        if (!s.err && (s.blockTime ?? 0) < end) sigs.push(s);
      }
      if (older || page.length < 1000) break;
      if (sigs.length >= maxSigs) { truncated = true; break; }
      before = page[page.length - 1].signature;
    }
    if (sigs.length > maxTx) truncated = true;
    for (const s of sigs.slice(0, maxTx)) {
      const tx: any = await rpc(url, "getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: SOLANA_TX_VERSION, commitment: "finalized" }]).catch(() => null);
      await sleep(120);
      if (!tx?.meta) {
        truncated = true; // one that could not be read: what is counted is a minimum
        continue;
      }
      const bal = (list: any[] | undefined) => new Map((list ?? []).filter((b) => b.mint === USDC.solana).map((b) => [b.accountIndex, { owner: b.owner as string, amt: BigInt(b.uiTokenAmount?.amount ?? "0") }]));
      const pre = bal(tx.meta.preTokenBalances);
      const post = bal(tx.meta.postTokenBalances);
      const deltas: { owner: string; d: bigint }[] = [];
      for (const i of new Set([...pre.keys(), ...post.keys()])) {
        const o = post.get(i)?.owner ?? pre.get(i)?.owner;
        const d = (post.get(i)?.amt ?? 0n) - (pre.get(i)?.amt ?? 0n);
        if (o && d !== 0n) deltas.push({ owner: o, d });
      }
      const mine = deltas.filter((x) => x.owner === owner).reduce((n, x) => n + x.d, 0n);
      if (mine > 0n) {
        const src = deltas.find((x) => x.d < 0n && x.owner !== owner);
        if (src) transfers.push({ from: src.owner, to: owner, amount: mine, ts: s.blockTime ?? undefined });
      } else if (mine < 0n) {
        const dst = deltas.find((x) => x.d > 0n && x.owner !== owner);
        if (dst) transfers.push({ from: owner, to: dst.owner, amount: -mine, ts: s.blockTime ?? undefined });
      }
    }
  }
  return { transfers, truncated };
}

/** Chainalysis oracle on Ethereum mainnet. Null when the call fails. */
export async function oracleSanctioned(addr: string, url = KYA_ETH_RPC()): Promise<boolean | null> {
  const data = "0xdf592f7d" + "0".repeat(24) + addr.slice(2).toLowerCase(); // isSanctioned(address)
  try {
    const r: string = await rpc(url, "eth_call", [{ to: CHAINALYSIS_ORACLE, data }, "latest"], 3);
    return BigInt(r) !== 0n;
  } catch {
    return null;
  }
}

export async function fetchSdnCsv(): Promise<string> {
  const r = await fetch(SDN_CSV_URL, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`OFAC SDN list: HTTP ${r.status}`);
  return r.text();
}

export { BASE, SOLANA };
