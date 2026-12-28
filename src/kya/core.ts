// KYA (know your agent / seller) from the payTo addresses x402 sellers publish in their 402s.
// Pure functions only: the network calls are in src/kya/fetch.ts and the run in src/cli/kya.ts.
//
// Privacy: buyer (sender) addresses are only counted, never written. Funding sources and sales
// destinations are written as short hashes, so links between payTos can be checked without
// publishing the wallets. A name is shown only when Arkham labels the address with a business
// entity; anything else is shown by ID.
import { createHash } from "node:crypto";

export const BASE = "eip155:8453";
export const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export type KyaNetwork = typeof BASE | typeof SOLANA;

export function normNetwork(n: string | null | undefined): KyaNetwork | null {
  if (!n) return null;
  if (n === BASE || /^base$/i.test(n)) return BASE;
  if (n === SOLANA || /^solana$/i.test(n) || /^solana-mainnet$/i.test(n)) return SOLANA;
  return null;
}
const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/;
const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Canonical form of a payTo: lower case on EVM, as is on Solana. Null if it is not an address. */
export function normPayTo(network: KyaNetwork, a: unknown): string | null {
  if (typeof a !== "string") return null;
  if (network === BASE) return EVM_ADDR.test(a) ? a.toLowerCase() : null;
  return SOL_ADDR.test(a) ? a : null;
}
export const keyOf = (network: KyaNetwork, payTo: string) => `${network}|${payTo}`;
/** Short, non-reversible handle for a wallet that must not be published as is. */
export const hashAddr = (a: string) => "h-" + createHash("sha256").update(a.toLowerCase()).digest("hex").slice(0, 16);

// ------------------------------------------------------------------ 2-1 payTo index

export type FreeRow = { kind?: string; host: string; ts: string; network?: string | null; pay_to?: string | null };
export type PayToEntry = { network: KyaNetwork; pay_to: string; hosts: string[]; n_hosts: number; last_seen: string };
export type PayToIndex = { generated_at: string; source: string; window_days: number; entries: PayToEntry[] };

/** Latest payTo per (host, network) from the free probe records, grouped by payTo. */
export function buildPayToIndex(records: FreeRow[], now: Date, windowDays: number): PayToIndex {
  const latest = new Map<string, { ts: string; network: KyaNetwork; pay_to: string; host: string }>();
  for (const r of records) {
    if (r.kind !== "free") continue;
    const network = normNetwork(r.network);
    if (!network) continue;
    const pay_to = normPayTo(network, r.pay_to);
    if (!pay_to) continue;
    const k = `${r.host}|${network}`;
    const prev = latest.get(k);
    if (!prev || r.ts > prev.ts) latest.set(k, { ts: r.ts, network, pay_to, host: r.host });
  }
  const by = new Map<string, PayToEntry>();
  for (const v of latest.values()) {
    const k = keyOf(v.network, v.pay_to);
    const e = by.get(k) ?? by.set(k, { network: v.network, pay_to: v.pay_to, hosts: [], n_hosts: 0, last_seen: v.ts }).get(k)!;
    e.hosts.push(v.host);
    if (v.ts > e.last_seen) e.last_seen = v.ts;
  }
  const entries = [...by.values()].map((e) => ({ ...e, hosts: e.hosts.sort(), n_hosts: e.hosts.length })).sort((a, b) => b.n_hosts - a.n_hosts || a.pay_to.localeCompare(b.pay_to));
  return { generated_at: now.toISOString(), source: "402 accepts[].payTo in the daily free probe (log/)", window_days: windowDays, entries };
}

// ------------------------------------------------------------------ 2-2 deposits

/**
 * USDC from one wallet to another, one of them a payTo (raw addresses; kept in memory only): one
 * transfer, or `n` of them summed, with `ts` the first and `last` the last.
 */
export type Transfer = { from: string; to: string; amount: bigint; ts?: number; n?: number; last?: number };

/** Adds one transfer to its pair, so that a month of transfers is held as pairs, not one by one. */
export function addTransfer(pairs: Map<string, Transfer>, t: Transfer): void {
  const k = `${t.from}|${t.to}`;
  const p = pairs.get(k);
  if (!p) {
    pairs.set(k, { ...t, n: t.n ?? 1, last: t.last ?? t.ts });
    return;
  }
  p.n! += t.n ?? 1;
  p.amount += t.amount;
  if (t.ts === undefined) return;
  p.ts = Math.min(p.ts ?? t.ts, t.ts);
  p.last = Math.max(p.last ?? t.ts, t.last ?? t.ts);
}
export type DepositSummary = {
  network: KyaNetwork;
  pay_to: string;
  deposits_30d: number;
  amount_30d_usdc: number;
  senders_30d: number;
  /** Senders that never received USDC from this payTo in the window (circular flows removed). */
  independent_senders_30d: number;
  /** Hashed sales destinations (USDC sent out of the payTo). */
  destinations: string[];
  /** Hashed earliest sender seen in the window: the funding source as far as the window shows. */
  earliest_sender: string | null;
  truncated: boolean;
};

export function summarizeDeposits(network: KyaNetwork, payTo: string, transfers: Transfer[], truncated = false): DepositSummary & { raw: { senders: Set<string>; destinations: Set<string>; earliest: string | null } } {
  const me = network === BASE ? payTo.toLowerCase() : payTo;
  const norm = (a: string) => (network === BASE ? a.toLowerCase() : a);
  const senders = new Set<string>();
  const destinations = new Set<string>();
  let n = 0;
  let amount = 0n;
  let earliest: { ts: number; from: string } | null = null;
  for (const t of transfers) {
    const from = norm(t.from);
    const to = norm(t.to);
    if (to === me && from !== me) {
      n += t.n ?? 1;
      amount += t.amount;
      senders.add(from);
      if (t.ts != null && (!earliest || t.ts < earliest.ts)) earliest = { ts: t.ts, from };
    } else if (from === me && to !== me) destinations.add(to);
  }
  let independent = 0;
  for (const s of senders) if (!destinations.has(s)) independent++;
  return {
    network, pay_to: payTo, deposits_30d: n, amount_30d_usdc: Number(amount) / 1e6, senders_30d: senders.size, independent_senders_30d: independent,
    destinations: [...destinations].map(hashAddr).sort(), earliest_sender: earliest ? hashAddr(earliest.from) : null, truncated,
    raw: { senders, destinations, earliest: earliest?.from ?? null },
  };
}

// ------------------------------------------------------------------ 2-4 sanctions

/** Digital currency addresses in the OFAC SDN list (sdn.csv), by currency code. */
export function sdnAddresses(csv: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const re = /Digital Currency Address - ([A-Z0-9]+)\s+([A-Za-z0-9]+)/g;
  for (const m of csv.matchAll(re)) {
    const cur = m[1];
    const a = /^0x[0-9a-fA-F]{40}$/.test(m[2]) ? m[2].toLowerCase() : m[2];
    (out.get(cur) ?? out.set(cur, new Set()).get(cur)!).add(a);
  }
  return out;
}
/** Every EVM-format address in the list, whatever currency it is filed under. */
export function sdnEvm(sdn: Map<string, Set<string>>): Set<string> {
  const s = new Set<string>();
  for (const v of sdn.values()) for (const a of v) if (/^0x[0-9a-f]{40}$/.test(a)) s.add(a);
  return s;
}
export function sdnSolana(sdn: Map<string, Set<string>>): Set<string> {
  const s = new Set<string>();
  for (const [cur, v] of sdn) if (cur === "SOL" || cur === "USDC" || cur === "USDT") for (const a of v) if (SOL_ADDR.test(a) && !a.startsWith("0x")) s.add(a);
  return s;
}
export type SanctionsEntry = { network: KyaNetwork; pay_to: string; sanctioned: boolean | null; sources: string[] };

// ------------------------------------------------------------------ 2-3 Arkham

/** Entity types that name a person rather than a business: their names are never published. */
const PERSON_TYPES = new Set(["individual", "person", "kol", "influencer", "trader", "whale", "user"]);
export type ArkhamResult = { labeled: boolean; operator: string | null; entity_id: string | null; entity_type: string | null; label_kind: "entity" | "person_withheld" | "none" };

export function parseArkham(body: any): ArkhamResult {
  const e = body?.arkhamEntity;
  const type = typeof e?.type === "string" ? e.type.toLowerCase() : null;
  if (e && (e.name || e.id)) {
    if (type && PERSON_TYPES.has(type)) return { labeled: true, operator: null, entity_id: null, entity_type: type, label_kind: "person_withheld" };
    return { labeled: true, operator: e.name ?? null, entity_id: e.id ?? null, entity_type: type, label_kind: "entity" };
  }
  return { labeled: false, operator: null, entity_id: null, entity_type: null, label_kind: "none" };
}

export type ArkhamRecord = { address: string; network: KyaNetwork; /** "sender": written as senderRef (graph.ts), never as its address. */
  role: "pay_to" | "linked" | "sender"; checked_at: string } & ArkhamResult;

/** The addresses (keyOf) looked up in the last 90 days. */
export function arkhamFresh(previous: ArkhamRecord[], now: Date, maxAgeDays = 90): Set<string> {
  const cutoff = new Date(now.getTime() - maxAgeDays * 86_400_000).toISOString();
  return new Set(previous.filter((p) => p.checked_at >= cutoff).map((p) => keyOf(p.network, p.address)));
}

/** What to look up this run: payTos with deposits (most deposited first) not checked in the last 90 days. */
export function arkhamQueue(deposits: DepositSummary[], previous: ArkhamRecord[], now: Date): DepositSummary[] {
  const fresh = arkhamFresh(previous, now);
  return deposits
    // A truncated payTo (Solana, past the per-payTo transaction cap) has more transfers than were
    // counted, so its real deposits are unknown and likely large: it goes first, and is kept even
    // when the counted part held no deposit.
    .filter((d) => d.deposits_30d > 0 || d.truncated)
    .filter((d) => !fresh.has(keyOf(d.network, d.pay_to)))
    .sort((a, b) => Number(b.truncated) - Number(a.truncated) || b.amount_30d_usdc - a.amount_30d_usdc || b.deposits_30d - a.deposits_30d);
}

/** Per-run spend cap in USDC base units: $20 for the first run (no earlier Arkham file), $5 after. */
export const arkhamRunCap = (firstRun: boolean) => (firstRun ? 20_000_000n : 5_000_000n);
export const ARKHAM_PER_CALL = 200_000n; // $0.20, POST /x402/intelligence/address

/** Left in the Base wallet for the next weekly purchase: above 73 endpoints at the $0.05 cap ($3.65). */
export const ARKHAM_RESERVE = 4_000_000n;
/** What lookups may spend of a wallet balance; nothing when it could not be read. */
export const arkhamSpendable = (balance: bigint | null) => (balance !== null && balance > ARKHAM_RESERVE ? balance - ARKHAM_RESERVE : 0n);

// ------------------------------------------------------------------ 2-5 clusters

/** A wallet linked from more payTos than this is shared infrastructure (a router, a big buyer), not an operator link. */
export const MAX_LINK_FANOUT = 10;

export type Cluster = {
  id: string;
  pay_tos: { network: KyaNetwork; pay_to: string }[];
  hosts: string[];
  n_hosts: number;
  links: { kind: "shared_host" | "same_destination" | "same_funding_source"; via: string }[];
  /** Arkham business entities among the linked wallets (funding sources, destinations). */
  linked_entities: string[];
};
export type ClusterFile = { generated_at: string; note: string; max_link_fanout: number; clusters: Cluster[] };
export const CLUSTER_NOTE =
  "A map of connections between payTo addresses (shared hosts, the same funding source, the same sales destination). It is not evidence of fraud or wrongdoing.";

export function buildClusters(index: PayToIndex, deposits: DepositSummary[], linkedLabels: Map<string, string>, now: Date): ClusterFile {
  const keys = index.entries.map((e) => keyOf(e.network, e.pay_to));
  const parent = new Map(keys.map((k) => [k, k]));
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const links = new Map<string, Cluster["links"]>();
  const addLink = (a: string, b: string, kind: Cluster["links"][number]["kind"], via: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
    for (const k of [a, b]) (links.get(k) ?? links.set(k, []).get(k)!).push({ kind, via });
  };
  // Hosts that publish more than one payTo (e.g. one on Base and one on Solana).
  const byHost = new Map<string, string[]>();
  for (const e of index.entries) for (const h of e.hosts) (byHost.get(h) ?? byHost.set(h, []).get(h)!).push(keyOf(e.network, e.pay_to));
  for (const [h, ks] of byHost) for (let i = 1; i < ks.length; i++) addLink(ks[0], ks[i], "shared_host", h);
  // Same hashed destination / funding source, unless that wallet fans out to many payTos.
  const group = (pick: (d: DepositSummary) => string[], kind: "same_destination" | "same_funding_source") => {
    const m = new Map<string, string[]>();
    for (const d of deposits) for (const v of pick(d)) (m.get(v) ?? m.set(v, []).get(v)!).push(keyOf(d.network, d.pay_to));
    for (const [via, ks] of m) {
      const uniq = [...new Set(ks)].filter((k) => parent.has(k));
      if (uniq.length < 2 || uniq.length > MAX_LINK_FANOUT) continue;
      for (let i = 1; i < uniq.length; i++) addLink(uniq[0], uniq[i], kind, via);
    }
  };
  group((d) => d.destinations, "same_destination");
  group((d) => (d.earliest_sender ? [d.earliest_sender] : []), "same_funding_source");
  const entities = new Map<string, Set<string>>();
  for (const d of deposits) {
    const k = keyOf(d.network, d.pay_to);
    if (!parent.has(k)) continue;
    for (const h of [...d.destinations, ...(d.earliest_sender ? [d.earliest_sender] : [])]) {
      const name = linkedLabels.get(h);
      if (name) (entities.get(k) ?? entities.set(k, new Set()).get(k)!).add(name);
    }
  }
  const groups = new Map<string, string[]>();
  for (const k of keys) (groups.get(find(k)) ?? groups.set(find(k), []).get(find(k))!).push(k);
  const entryOf = new Map(index.entries.map((e) => [keyOf(e.network, e.pay_to), e]));
  const clusters: Cluster[] = [];
  for (const ks of groups.values()) {
    ks.sort();
    const hosts = [...new Set(ks.flatMap((k) => entryOf.get(k)!.hosts))].sort();
    const seen = new Set<string>();
    const ls = ks.flatMap((k) => links.get(k) ?? []).filter((l) => {
      const s = `${l.kind}|${l.via}`;
      return seen.has(s) ? false : (seen.add(s), true);
    });
    clusters.push({
      id: "c-" + createHash("sha256").update(ks.join(",")).digest("hex").slice(0, 10),
      pay_tos: ks.map((k) => ({ network: entryOf.get(k)!.network, pay_to: entryOf.get(k)!.pay_to })),
      hosts, n_hosts: hosts.length, links: ls,
      linked_entities: [...new Set(ks.flatMap((k) => [...(entities.get(k) ?? [])]))].sort(),
    });
  }
  clusters.sort((a, b) => b.n_hosts - a.n_hosts || a.id.localeCompare(b.id));
  return { generated_at: now.toISOString(), note: CLUSTER_NOTE, max_link_fanout: MAX_LINK_FANOUT, clusters };
}

// ------------------------------------------------------------------ 2-6 per-host view

export type KyaPayTo = {
  network: KyaNetwork;
  pay_to: string;
  operator: string | null;
  sanctioned: boolean | null;
  independent_senders_30d: number | null;
  cluster: string | null;
};
export type KyaIndex = {
  checked_at: string | null;
  pay_tos: Record<string, KyaPayTo>;
  hosts: Record<string, string[]>;
  clusters: Record<string, { n_hosts: number; hosts: string[] }>;
};

export function kyaIndex(a: {
  index: PayToIndex | null; deposits: DepositSummary[]; sanctions: SanctionsEntry[]; arkham: ArkhamRecord[]; clusters: ClusterFile | null; checkedAt: string | null;
}): KyaIndex {
  const out: KyaIndex = { checked_at: a.checkedAt, pay_tos: {}, hosts: {}, clusters: {} };
  if (!a.index) return out;
  const dep = new Map(a.deposits.map((d) => [keyOf(d.network, d.pay_to), d]));
  const san = new Map(a.sanctions.map((s) => [keyOf(s.network, s.pay_to), s]));
  const ark = new Map<string, ArkhamRecord>();
  for (const r of a.arkham) if (r.role === "pay_to") {
    const k = keyOf(r.network, r.address);
    if (!ark.has(k) || r.checked_at > ark.get(k)!.checked_at) ark.set(k, r);
  }
  const clusterOf = new Map<string, string>();
  for (const c of a.clusters?.clusters ?? []) {
    if (c.pay_tos.length > 1 || c.n_hosts > 1) out.clusters[c.id] = { n_hosts: c.n_hosts, hosts: c.hosts };
    for (const p of c.pay_tos) clusterOf.set(keyOf(p.network, p.pay_to), c.id);
  }
  for (const e of a.index.entries) {
    const k = keyOf(e.network, e.pay_to);
    const cid = clusterOf.get(k) ?? null;
    out.pay_tos[k] = {
      network: e.network, pay_to: e.pay_to,
      operator: ark.get(k)?.operator ?? null,
      sanctioned: san.get(k)?.sanctioned ?? null,
      independent_senders_30d: dep.get(k)?.independent_senders_30d ?? null,
      cluster: cid && out.clusters[cid] ? cid : null,
    };
    for (const h of e.hosts) (out.hosts[h] ??= []).push(k);
  }
  return out;
}
