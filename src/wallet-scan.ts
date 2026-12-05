// The owner's own wallet payments, picked up from the chain by address (config/owner-wallets.json):
// USDC on Base and Solana, JPYC on Polygon. A transfer counts as an x402 payment only when its recipient is the
// payTo of a known seller (a 402 the Probe saw, or a curated endpoint); anything else is not recorded.
// The chain shows that the payment settled, not whether the data arrived: rows say "payment_settled" only.
// Lightning has no address to look up and is not covered. The addresses are never shown on the page.
import type { CatalogEndpoint } from "./curated/curate.js";
import type { IngestRow } from "./ingest.js";

export type OwnerWallets = { evm: string; solana: string; since: string };
export type ScanChain = "base" | "polygon" | "solana";

/** One transfer out of the owner's address, as read from the chain. */
export type Transfer = { chain: ScanChain; asset: "USDC" | "JPYC"; to: string; amount: bigint; decimals: number; tx: string; time: string };

/** A seller known by its payTo: from the 402s the Probe recorded and from the curated list. */
export type Seller = { name: string; hosts: string[] };

const key = (chain: ScanChain, addr: string) => (chain === "solana" ? addr : addr.toLowerCase());

/**
 * payTo → seller. EVM payTo are compared case-insensitively and across EVM chains (a seller's address on Base is
 * the same on Polygon). `names` gives a seller's display name by host.
 */
export function payToIndex(
  observed: { host: string; pay_to: string | null | undefined; chain?: string | null }[],
  names: Map<string, string>,
): Map<string, Seller> {
  const byPayTo = new Map<string, Set<string>>();
  for (const o of observed) {
    if (!o.pay_to || !o.host) continue;
    const k = o.pay_to.startsWith("0x") ? o.pay_to.toLowerCase() : o.pay_to;
    (byPayTo.get(k) ?? byPayTo.set(k, new Set()).get(k)!).add(o.host.toLowerCase());
  }
  const out = new Map<string, Seller>();
  for (const [k, hosts] of byPayTo) {
    const hs = [...hosts].sort();
    out.set(k, { name: hs.map((h) => names.get(h)).find(Boolean) ?? hs[0], hosts: hs });
  }
  return out;
}

/** The seller's one endpoint at this price (catalog, USD), or null when there are none or several. */
export function uniquePath(seller: Seller, usd: number | null, catalog: CatalogEndpoint[]): string | null {
  if (usd === null) return null;
  const hosts = new Set(seller.hosts);
  const at = new Set(
    catalog
      .filter((c) => typeof c.price_usd === "number" && Math.abs(c.price_usd - usd) < 1e-9)
      .filter((c) => {
        try {
          return hosts.has(new URL(c.url).host.toLowerCase());
        } catch {
          return false;
        }
      })
      .map((c) => c.url.replace(/^http:\/\//i, "https://").replace(/\/$/, "")),
  );
  return at.size === 1 ? [...at][0] : null;
}

const toNumber = (amount: bigint, decimals: number) => Number(amount) / 10 ** decimals;

/** The rows to append: transfers to a known seller's payTo, not already on file (by tx). */
export function scanRows(transfers: Transfer[], sellers: Map<string, Seller>, catalog: CatalogEndpoint[], existing: { tx: string | null }[]): IngestRow[] {
  const seen = new Set(existing.map((r) => r.tx).filter(Boolean));
  const out: IngestRow[] = [];
  for (const t of transfers) {
    if (seen.has(t.tx)) continue;
    const seller = sellers.get(key(t.chain, t.to));
    if (!seller) continue; // not an x402 payTo the Probe knows: not recorded
    seen.add(t.tx);
    const value = toNumber(t.amount, t.decimals);
    const usd = t.asset === "USDC" ? value : null;
    const path = uniquePath(seller, usd, catalog);
    out.push({
      source: "wallet-scan",
      endpoint: { method: null as unknown as string, url: path ?? (null as unknown as string) },
      request: null,
      network: t.chain,
      tx: t.tx,
      http_status: null,
      body_head: null,
      body_sha256: null,
      content_type: null,
      attempted_at: t.time,
      seller: seller.name,
      wallet: t.chain === "solana" ? "Phantom" : "Rabby",
      amount_usd: usd,
      ...(t.asset === "JPYC" ? { amount_jpy: value } : {}),
      result: "payment_settled",
    } as IngestRow);
  }
  return out;
}
