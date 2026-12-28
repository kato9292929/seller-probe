// Arkham Intel API over x402, paid from the Probe's Base wallet (no account, no API key).
// POST https://api.arkm.com/x402/intelligence/address — $0.20 (1 credit) per call, checked against
// the 402 quote before signing. Caps: $0.20 per call, $20 for the first run, $5 per run after,
// and the Probe's $25 / 7 days (every attempt is written to kya/arkham-attempts.jsonl before it is
// sent and counted by src/budget.ts). A run also leaves $4 in the wallet for the
// next weekly purchase (arkhamSpendable), and stops at a refused payment or after MAX_FAILURES failures in a row. Signed payment headers are never written anywhere.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { LIMITS } from "../config.js";
import { sleep } from "../chains/rpc.js";
import { bodySnippet } from "../http.js";
import { redact } from "../personal.js";
import { ARKHAM_PER_CALL, BASE, type ArkhamResult, type KyaNetwork, parseArkham } from "./core.js";

export const ARKHAM_URL = "https://api.arkm.com/x402/intelligence/address";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

export type Attempt = { kind: "kya_attempt"; ts: string; endpoint: string; amount: string; network: string; ok?: boolean; tx?: string | null; http_status?: number; error_body?: string | null };

/** Failed lookups in a row (any reason) after which the run stops asking. */
export const MAX_FAILURES = 3;

/** Arkham's reason for a failure, without any long hex or base58 string (wallet addresses, signatures). */
export const errorBody = (text: string): string | null => bodySnippet(redact(text).replace(/0x[0-9a-f]{40,}|[1-9A-HJ-NP-Za-km-z]{32,}/gi, "[removed]"));

export class ArkhamBuyer {
  private client: x402Client;
  private http: x402HTTPClient;
  private failures = 0;
  spent = 0n;
  /** Why no further lookup is made in this run, once one of the stops below is reached. */
  halted: string | null = null;
  constructor(
    key: `0x${string}`,
    private runCap: bigint,
    private weekSpent: bigint,
    private attemptsFile: string,
    private now = () => new Date(),
    private fetcher: typeof fetch = fetch,
    /** Atomic USDC the run may take from the wallet. */
    private balance: bigint | null = null,
  ) {
    this.client = new x402Client();
    registerExactEvmScheme(this.client, { signer: privateKeyToAccount(key) });
    this.http = new x402HTTPClient(this.client);
  }

  /** Null when a cap, the balance or earlier failures stop the call (nothing is sent then). */
  async lookup(address: string, network: KyaNetwork): Promise<(ArkhamResult & { tx: string | null }) | null> {
    if (this.halted) return null;
    const next = this.spent + ARKHAM_PER_CALL;
    if (next > this.runCap) return this.halt("run cap reached");
    if (this.weekSpent + next > LIMITS.perWeek) return this.halt("7-day cap reached");
    if (this.balance !== null && next > this.balance) return this.halt("wallet balance down to the reserve");
    try {
      const r = await this.buy(address, network);
      this.failures = 0;
      return r;
    } catch (e) {
      if (++this.failures >= MAX_FAILURES) this.halt(`${MAX_FAILURES} failures in a row`);
      throw e;
    }
  }

  private halt(reason: string): null {
    this.halted ??= reason;
    return null;
  }

  private async buy(address: string, network: KyaNetwork): Promise<ArkhamResult & { tx: string | null }> {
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
    const error_body = paid.ok ? null : errorBody(await paid.text().catch(() => ""));
    this.write({ kind: "kya_attempt", ts: this.now().toISOString(), endpoint: ARKHAM_URL, amount: "0", network: BASE, ok: paid.ok, tx, http_status: paid.status, ...(paid.ok ? {} : { error_body }) });
    // 402 again = the payment itself was refused; the next one would be too.
    if (paid.status === 402) this.halt("payment refused (HTTP 402)");
    if (!paid.ok) throw new Error(`Arkham: HTTP ${paid.status} after payment: ${error_body ?? "no body"}`);
    await sleep(1100); // well under Arkham's per-wallet rate limits
    return { ...parseArkham(await paid.json()), tx };
  }

  private write(a: Attempt) {
    mkdirSync(dirname(this.attemptsFile), { recursive: true });
    appendFileSync(this.attemptsFile, JSON.stringify(a) + "\n");
  }
}
