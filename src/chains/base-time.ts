// From a time to a Base block. Never computed from a block interval, which can change.
import { rpc, sleep } from "./rpc.js";

/** Public RPC that still answers eth_getBlockByNumber for old blocks (the log RPC refuses them). */
const BASE_BLOCK_RPC = "https://mainnet.base.org";

/**
 * The first Base block at or after `ts` (unix seconds), found by reading block times. Not computed
 * from a block interval: it went from 2 seconds to 0.2 seconds in November 2026.
 */
export async function baseBlockAt(ts: number, head: number, timeOf: (block: number) => Promise<number> = baseBlockTime): Promise<number> {
  let lo = 0;
  let hi = head;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await timeOf(mid)) < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
async function baseBlockTime(block: number): Promise<number> {
  const b: any = await rpc(BASE_BLOCK_RPC, "eth_getBlockByNumber", ["0x" + block.toString(16), false], 6);
  await sleep(100);
  return b ? Number(b.timestamp) : Infinity; // null: newer than this RPC has seen
}
