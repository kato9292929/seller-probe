// Arkham Intel API over x402, paid from the Probe's Base wallet (no account, no API key).
// POST https://api.arkm.com/x402/intelligence/address — $0.20 (1 credit) per call, checked against
// the 402 quote before signing. Caps: $0.20 per call, $20 for the first run, $5 per run after,
// and the Probe's $25 / 7 days (every attempt is written to kya/arkham-attempts.jsonl before it is
// sent and counted by src/budget.ts). Signed payment headers are never written anywhere.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { LIMITS } from "../config.js";
import { sleep } from "../chains/rpc.js";
import { ARKHAM_PER_CALL, BASE, type ArkhamResult, type KyaNetwork, parseArkham } from "./core.js";

export const ARKHAM_URL = "https://api.arkm.com/x402/intelligence/address";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

export type Attempt = { kind: "kya_attempt"; ts: string; endpoint: string; amount: string; network: string; ok?: boolean; tx?: string | null };

export class ArkhamBuyer {
  private client: x402Client;
  private http: x402HTTPClient;
  spent = 0n;
  constructor(
    key: `0x${string}`,
    private runCap: bigint,
    private weekSpent: bigint,
    private attemptsFile: string,
    private now = () => new Date(),
    private fetcher: typeof fetch = fetch,
  ) {
    this.client = new x402Client();
    registerExactEvmScheme(this.client, { signer: privateKeyToAccount(key) });
    this.http = new x402HTTPClient(this.client);
  }

  /** Null when a cap stops the call (nothing is signed then). */
  async lookup(address: string, network: KyaNetwork): Promise<(ArkhamResult & { tx: string | null }) | null> {
    if (this.spent + ARKHAM_PER_CALL > this.runCap) return null;
    if (this.weekSpent + this.spent + ARKHAM_PER_CALL > LIMITS.perWeek) return null;
    const body = JSON.stringify({ address, chain: network === BASE ? "base" : "solana" });
    const init = { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(30_000) };
    const first = await this.fetcher(ARKHAM_URL, init);
    if (first.status !== 402) throw new Error(`Arkham: expected 402, got HTTP ${first.status}`);
    const pr: any = this.http.getPaymentRequiredResponse((n) => first.headers.get(n), await first.json().catch(() => undefined));
    const accept = (pr.accepts ?? []).find((a: any) => a.scheme === "exact" && a.network === BASE && String(a.asset).toLowerCase() === BASE_USDC);
    if (!accept) throw new Error("Arkham: no Base USDC exact option in the 402");
    if (BigInt(accept.amount) !== ARKHAM_PER_CALL) throw new Error(`Arkham: quoted ${accept.amount}, expected ${ARKHAM_PER_CALL}; not paying`);
    const payload = await this.client.createPaymentPayload({ ...pr, accepts: [accept] });
    // Counted as spent before it is sent, whatever happens next (the conservative side).
    this.spent += ARKHAM_PER_CALL;
    this.write({ kind: "kya_attempt", ts: this.now().toISOString(), endpoint: ARKHAM_URL, amount: ARKHAM_PER_CALL.toString(), network: BASE });
    const paid = await this.fetcher(ARKHAM_URL, { ...init, headers: { ...init.headers, ...this.http.encodePaymentSignatureHeader(payload) }, signal: AbortSignal.timeout(60_000) });
    let tx: string | null = null;
    try {
      tx = (this.http.getPaymentSettleResponse((n) => paid.headers.get(n)) as any)?.transaction ?? null;
    } catch {
      tx = null;
    }
    this.write({ kind: "kya_attempt", ts: this.now().toISOString(), endpoint: ARKHAM_URL, amount: "0", network: BASE, ok: paid.ok, tx });
    if (!paid.ok) throw new Error(`Arkham: HTTP ${paid.status} after payment`);
    await sleep(1100); // well under Arkham's per-wallet rate limits
    return { ...parseArkham(await paid.json()), tx };
  }

  private write(a: Attempt) {
    mkdirSync(dirname(this.attemptsFile), { recursive: true });
    appendFileSync(this.attemptsFile, JSON.stringify(a) + "\n");
  }
}
