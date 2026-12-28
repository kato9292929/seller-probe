// Who paid whom: the wallets that sent USDC to the payTos the Probe knows (kya/graph-*.json, /map).
// Built from the transfers the deposit count already read; Base only.
//
// Privacy: a sender is written as S-0001…, drawn at random on every run. The table from address to
// number exists only inside buildGraph: it is never returned, saved or logged. No address, and no
// hash of one (a public chain's addresses can all be hashed and compared), is written.
import { createHmac, randomInt } from "node:crypto";
import { type ArkhamRecord, BASE, type PayToEntry, type Transfer, keyOf } from "./core.js";

/** Block 0 of Base; one block every 2 seconds since. */
const BASE_GENESIS = 1_686_789_347;
const dayOfBlock = (block: number) => new Date((BASE_GENESIS + 2 * block) * 1000).toISOString().slice(0, 10);

type Flow = { n: number; amount: bigint; first: number; last: number };
/** payTo → sender → what it paid (raw addresses; kept in memory only). */
export type Flows = Map<string, Map<string, Flow>>;

/** Deposits by payTo and sender. `exclude`: wallets left out as senders (the Probe's and the owner's). */
export function buildFlows(byPayTo: Map<string, Transfer[]>, exclude: Iterable<string>): Flows {
  const out = new Set([...exclude].map((a) => a.toLowerCase()));
  const flows: Flows = new Map();
  for (const [payTo, transfers] of byPayTo) {
    const senders = new Map<string, Flow>();
    for (const t of transfers) {
      const from = t.from.toLowerCase();
      if (t.to.toLowerCase() !== payTo || from === payTo || out.has(from)) continue;
      const at = t.ts ?? 0;
      const f = senders.get(from);
      if (!f) senders.set(from, { n: 1, amount: t.amount, first: at, last: at });
      else {
        f.n++;
        f.amount += t.amount;
        f.first = Math.min(f.first, at);
        f.last = Math.max(f.last, at);
      }
    }
    if (senders.size) flows.set(payTo, senders);
  }
  return flows;
}

/** Senders that paid two payTos or more, most payTos first. */
export function sharedSenders(flows: Flows): { address: string; payTos: number }[] {
  const count = new Map<string, number>();
  for (const senders of flows.values()) for (const a of senders.keys()) count.set(a, (count.get(a) ?? 0) + 1);
  return [...count].filter(([, n]) => n > 1).map(([address, payTos]) => ({ address, payTos })).sort((a, b) => b.payTos - a.payTos || (a.address < b.address ? -1 : 1));
}

/**
 * How a looked-up sender is written in kya/arkham-*.json, so that it is not paid for twice: an HMAC
 * keyed with the Probe's own secret, which nobody else can compute from the chain's addresses.
 */
export const senderRef = (address: string, secret: string) => "k-" + createHmac("sha256", `kya-sender-v1|${secret}`).update(address.toLowerCase()).digest("hex").slice(0, 24);

export type GraphPayTo = { id: string; hosts: string[]; operator: string | null; others: { senders: number; n: number; usd: number } | null };
export type GraphSender = { id: string; name: string | null; pay_tos: number };
export type GraphLink = { sender: string; pay_to: string; n: number; usd: number; first: string; last: string };
export type GraphFile = {
  generated_at: string; window_days: number; network: typeof BASE; note: string;
  pay_tos: GraphPayTo[]; senders: GraphSender[]; links: GraphLink[];
};
const NOTE = "USDC received on Base by the payTos the Probe knows. May include transfers other than x402. Shows connections; it is not evidence of fraud. Sender numbers are drawn again on every run.";
const usd = (a: bigint) => Number(a) / 1e6;

function shuffled<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

export function buildGraph(a: { flows: Flows; entries: PayToEntry[]; arkham: ArkhamRecord[]; secret: string | null; now: Date; days: number }): GraphFile {
  // Arkham's business labels only; person labels never reach these fields (parseArkham).
  const label = new Map<string, string>();
  for (const r of [...a.arkham].sort((x, y) => (x.checked_at < y.checked_at ? -1 : 1))) {
    if (r.label_kind === "entity" && r.operator) label.set(r.role === "sender" ? r.address : keyOf(r.network, r.address), r.operator);
    else label.delete(r.role === "sender" ? r.address : keyOf(r.network, r.address));
  }
  const nameOf = (address: string) => label.get(keyOf(BASE, address)) ?? (a.secret ? label.get(senderRef(address, a.secret)) : undefined) ?? null;

  const shared = shuffled(sharedSenders(a.flows));
  const idOf = new Map(shared.map((s, i) => [s.address, `S-${String(i + 1).padStart(4, "0")}`]));
  const hostsOf = new Map(a.entries.filter((e) => e.network === BASE).map((e) => [e.pay_to, e.hosts]));
  const pay_tos: GraphPayTo[] = [];
  const links: GraphLink[] = [];
  for (const [payTo, senders] of [...a.flows].sort((x, y) => (hostsOf.get(x[0])?.[0] ?? "").localeCompare(hostsOf.get(y[0])?.[0] ?? ""))) {
    const id = `P-${String(pay_tos.length + 1).padStart(4, "0")}`;
    const others = { senders: 0, n: 0, amount: 0n };
    for (const [address, f] of senders) {
      const sender = idOf.get(address);
      if (sender) links.push({ sender, pay_to: id, n: f.n, usd: usd(f.amount), first: dayOfBlock(f.first), last: dayOfBlock(f.last) });
      else {
        others.senders++;
        others.n += f.n;
        others.amount += f.amount;
      }
    }
    pay_tos.push({ id, hosts: hostsOf.get(payTo) ?? [], operator: nameOf(payTo), others: others.senders ? { senders: others.senders, n: others.n, usd: usd(others.amount) } : null });
  }
  links.sort((x, y) => (x.sender < y.sender ? -1 : x.sender > y.sender ? 1 : x.pay_to < y.pay_to ? -1 : 1));
  return {
    generated_at: a.now.toISOString(), window_days: a.days, network: BASE, note: NOTE, pay_tos,
    senders: shared.map((s) => ({ id: idOf.get(s.address)!, name: nameOf(s.address), pay_tos: s.payTos })), links,
  };
}

/** One payTo, one shared sender, one payTo…: neither list waits for the whole of the other. */
export function* alternate<A, B>(a: A[], b: B[]): Generator<A | B> {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i < a.length) yield a[i]!;
    if (i < b.length) yield b[i]!;
  }
}

export type PayToResult = "delivered" | "partial" | "not_delivered";
export type MapPayTo = Omit<GraphPayTo, "hosts"> & { hosts: string[]; n_hosts: number; curated: boolean; result: PayToResult | null };
export type MapData = Omit<GraphFile, "pay_tos" | "note"> & { pay_tos: MapPayTo[] };

/** What /map loads: the graph with the weekly purchase's sellers marked and their latest results. */
export function mapData(g: GraphFile, items: { host: string; operator: string; last: { category: string | null } | null }[]): MapData {
  const by = new Map<string, { operator: string; got: number; not: number }>();
  for (const i of items) {
    const h = by.get(i.host.toLowerCase()) ?? { operator: i.operator, got: 0, not: 0 };
    const c = i.last?.category ?? "";
    if (/^C[234]$/.test(c)) h.got++;
    else if (/^(C1|B\d)$/.test(c)) h.not++;
    by.set(i.host.toLowerCase(), h);
  }
  const { note: _note, pay_tos, ...rest } = g;
  return {
    ...rest,
    pay_tos: pay_tos.map((p) => {
      const mine = p.hosts.filter((h) => by.has(h.toLowerCase()));
      const got = mine.reduce((n, h) => n + by.get(h.toLowerCase())!.got, 0);
      const not = mine.reduce((n, h) => n + by.get(h.toLowerCase())!.not, 0);
      return {
        ...p, hosts: [...mine, ...p.hosts.filter((h) => !mine.includes(h))].slice(0, 5), n_hosts: p.hosts.length, curated: mine.length > 0,
        result: got && not ? "partial" : got ? "delivered" : not ? "not_delivered" : null,
      };
    }),
  };
}
