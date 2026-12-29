// The KYA table on /purchases (/data/kya.json `table`): for every weekly seller, the address its 402
// asked the Probe to pay and what that address received in the window. Pure: no I/O.
import { BASE, type DepositSummary, type KyaNetwork, type PayToIndex, keyOf, normNetwork, normPayTo } from "./core.js";

export type KyaRow = {
  /** The seller's card (operator key and display name). */
  operator: string; name: string;
  network: "Base" | "Solana" | null; pay_to: string | null;
  /** Null: not counted. 0: counted, none. */
  deposits: number | null; amount_usd: number | null; senders: number | null; independent_senders: number | null;
  /** Not every transaction was read (Solana): the counts are minimums. */
  truncated: boolean;
  other_hosts: string[];
};
export type KyaTable = { from: string; to: string; rows: KyaRow[] };
type Card = { operator: string; name: string; item_ids: string[] };
type Item = { id: string; host: string };
type PaidRow = { kind?: string; ts: string; curated_id?: string | null; network?: string | null; pay_to?: string | null };

const bare = (h: string) => h.toLowerCase().replace(/^www\./, "");

/** One row per card and receiving address, in the cards' order. Null without a deposit count that says which period it covers. */
export function kyaTable(a: {
  cards: Card[]; items: Item[]; records: PaidRow[]; index: PayToIndex | null;
  deposits: { from?: string; to?: string; pay_tos: DepositSummary[] } | null;
}): KyaTable | null {
  // Files written before 2026-12-29 carry no period, and cover about 3 days instead of 30.
  if (!a.deposits?.from || !a.deposits.to || !a.index) return null;
  const paid = new Map<string, { ts: string; network: KyaNetwork; pay_to: string }>();
  for (const r of a.records) {
    if (r.kind !== "paid" || !r.curated_id) continue;
    const network = normNetwork(r.network);
    const pay_to = network && normPayTo(network, r.pay_to);
    if (!network || !pay_to) continue;
    const prev = paid.get(r.curated_id);
    if (!prev || r.ts > prev.ts) paid.set(r.curated_id, { ts: r.ts, network, pay_to });
  }
  const dep = new Map(a.deposits.pay_tos.map((d) => [keyOf(d.network, d.pay_to), d]));
  const hostsOf = new Map(a.index.entries.map((e) => [keyOf(e.network, e.pay_to), e.hosts]));
  const itemOf = new Map(a.items.map((i) => [i.id, i]));
  const rows: KyaRow[] = [];
  for (const c of a.cards) {
    const own = new Set(c.item_ids.map((id) => bare(itemOf.get(id)?.host ?? "")));
    const seen = new Map<string, { network: KyaNetwork; pay_to: string }>();
    for (const id of c.item_ids) {
      const p = paid.get(id);
      if (p) seen.set(keyOf(p.network, p.pay_to), p);
    }
    // Never got a 402 in a purchase: the address the daily free probe saw, if any.
    if (!seen.size) for (const e of a.index.entries) if (e.hosts.some((h) => own.has(bare(h)))) seen.set(keyOf(e.network, e.pay_to), e);
    const base = { operator: c.operator, name: c.name };
    if (!seen.size) rows.push({ ...base, network: null, pay_to: null, deposits: null, amount_usd: null, senders: null, independent_senders: null, truncated: false, other_hosts: [] });
    for (const [k, p] of seen) {
      const d = dep.get(k);
      // Nothing seen, but not everything read: not a zero.
      const unknown = !d || (d.truncated && !d.deposits_30d);
      rows.push({
        ...base, network: p.network === BASE ? "Base" : "Solana", pay_to: p.pay_to,
        deposits: unknown ? null : d.deposits_30d, amount_usd: unknown ? null : d.amount_30d_usdc, senders: unknown ? null : d.senders_30d,
        // Reading more could add a sender or show that one was paid back: no minimum to give.
        independent_senders: unknown || d.truncated ? null : d.independent_senders_30d,
        truncated: !unknown && d.truncated,
        other_hosts: [...new Set((hostsOf.get(k) ?? []).map(bare))].filter((h) => !own.has(h)).sort(),
      });
    }
  }
  return { from: a.deposits.from, to: a.deposits.to, rows };
}
