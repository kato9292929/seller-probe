// Operator cards for the top of the page: one card per curated operator, with its name, 1P/3P,
// logo (targets/operators.json, written by `npm run logos`) and the result of its purchases.
// Pure: no I/O.
import { BASE, keyOf, normNetwork, normPayTo } from "../kya/core.js";
import { type RunResult, VERDICTS, VERDICT_LABEL, type Verdict, badgeFromRuns, countedRuns, isPaymentStage, runResult } from "../verdict.js";

/** A service in kato9292929/endpoint's data/services.json (the source x402jp.com uses). */
export type OfficialService = {
  slug: string; name: string; party: "1P" | "3P"; domain: string | null; category: string | null;
  hosts: string[]; via: string[]; logo: string | null;
};

export type OperatorMeta = {
  operator: string; slug: string; name: string; party: "1P" | "3P"; via: string[]; domain: string | null; category: string | null;
  official_slug: string | null;
  /** /logos/<file> in web/public, or null for an initials tile. */
  logo: string | null;
  logo_source: "official" | "domain" | "initials";
};

const norm = (h: string) => h.toLowerCase().replace(/^www\./, "");

/** The official service that lists one of these hosts (1P before 3P), else null. */
export function matchOfficial(hosts: string[], services: OfficialService[]): OfficialService | null {
  const want = new Set(hosts.map(norm));
  const hits = services.filter((s) => s.hosts.some((h) => want.has(norm(h))));
  return hits.find((s) => s.party === "1P") ?? hits[0] ?? null;
}

/** The registrable domain, roughly: the last two labels (three for a two-letter second level like co.jp). */
/** Shared hosting: a subdomain there is the operator's own deployment, so the whole host is its "domain". */
const HOSTING = /\.(vercel\.app|workers\.dev|pages\.dev|railway\.app|netlify\.app|onrender\.com|herokuapp\.com|fly\.dev|deno\.dev|replit\.app|github\.io)$/;

export function registrable(host: string): string {
  if (HOSTING.test(norm(host))) return norm(host);
  const p = norm(host).split(".");
  const n = p.length >= 3 && p[p.length - 2].length <= 3 && p[p.length - 1].length === 2 ? 3 : 2;
  return p.slice(-n).join(".");
}

export const slugOf = (host: string) => norm(host).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Initials for a tile: two letters, as the official site's "OP" for OpenAI. */
export const initials = (name: string) => (name.replace(/[^A-Za-z0-9]/g, "").slice(0, 2) || "?").toUpperCase();

/**
 * The result badge (criteria v3), from the seller's last three measured runs: runResult() for each run,
 * then a result two or more runs share, "varies" when none does, and with fewer than three runs the
 * latest with the number of runs on record. "none": never bought, or never measured.
 */
export type Badge = RunResult | "varies" | "none";
export const badgeLabel = (b: Badge): string =>
  b === "varies" ? "結果が週ごとに変わる" : b === "partial" ? "一部届いた" : b === "mixed" ? "届いた・結果は混在" : b === "none" ? "未測定" : VERDICT_LABEL[b].ja;

type ItemIn = {
  id: string; operator_key: string; host: string; url: string; price_usd: number | null; category: string | null; network?: string | null;
  reasons: { operator_tx: number | null; operator_buyers: number | null };
  last: { category: string | null; network?: string | null; pay_to?: string | null } | null;
};

export type OperatorCard = {
  operator: string; slug: string; name: string; party: "1P" | "3P"; via: string | null; host: string; domain: string | null; category: string | null;
  logo: string | null; logo_source: OperatorMeta["logo_source"]; initials: string;
  badge: Badge; badge_label: string;
  /** Runs the badge is drawn from (3, or fewer when fewer are on record). */
  badge_runs: number;
  /** The run verdicts the badge came from, oldest first. */
  badge_from: { date: string; verdict: RunResult | null }[];
  /** The network it is paid on, shown when two cards share a name. */
  network: "Base" | "Solana" | null;
  endpoints: number;
  /** Endpoints whose latest purchase reached payment (stage B or C). */
  bought: number;
  /** Of those, delivered (C2, C3, C4, or B4 without a transfer). */
  delivered: number;
  /** Of those, delivered as published (C3). */
  as_described: number;
  price_min: number | null;
  /** Delivered although no transfer happened (B4). */
  delivered_without_payment: number;
  /** When no endpoint reached payment: why (the stage-A verdicts), else null. */
  not_bought_reason: string | null;
  not_bought_codes: { code: string; price?: number }[];
  tx: number | null; buyers: number | null;
  /** The receiving addresses its 402s gave in the latest purchases. */
  pay_tos: { network: "Base" | "Solana"; address: string }[];
  item_ids: string[];
};

const isVerdict = (c: string | null | undefined): c is Verdict => !!c && (VERDICTS as readonly string[]).includes(c);

function notBoughtCodes(its: ItemIn[]): { code: string; price?: number }[] {
  const out: { code: string; price?: number }[] = [];
  const over = its.filter((i) => i.last?.category === "A2").map((i) => i.price_usd).filter((x): x is number => typeof x === "number");
  for (const c of ["A2", "A1", "A3"] as const)
    if (its.some((i) => i.last?.category === c)) out.push(c === "A2" && over.length ? { code: c, price: Math.min(...over) } : { code: c });
  // Asked at least once, but no purchase could be tried (the request got no 402): not measured.
  if (its.some((i) => i.last && !i.last.category)) out.unshift({ code: "not_measured" });
  if (!out.length) out.push({ code: "not_yet" });
  return out;
}
const notBoughtReason = (its: ItemIn[]) =>
  notBoughtCodes(its).map((c) => (c.code === "not_yet" ? "まだ購入していない" : c.code === "not_measured" ? "未測定（Probe側で購入を試せていない）" : `${VERDICT_LABEL[c.code as Verdict].ja}${c.price ? `（$${c.price}）` : ""}`)).join("・");

/** From the endpoints' own network, else from the payTo in the operator key (0x… is Base here, else Solana). */
export function networkOf(key: string, its: Pick<ItemIn, "network" | "last">[]): "Base" | "Solana" | null {
  const net = its.map((i) => i.last?.network ?? i.network).find(Boolean) ?? "";
  if (/8453|^base$/i.test(net)) return "Base";
  if (/^solana/i.test(net)) return "Solana";
  const addr = key.match(/^payto:([a-z0-9]+)$/i)?.[1];
  return !addr ? null : /^0x[0-9a-f]{40}$/i.test(addr) ? "Base" : addr.length >= 32 && addr.length <= 44 ? "Solana" : null;
}

/** Each address the endpoints' latest purchases were asked to pay, once. */
function payTosOf(its: Pick<ItemIn, "last">[]): OperatorCard["pay_tos"] {
  const out = new Map<string, OperatorCard["pay_tos"][number]>();
  for (const { last } of its) {
    const network = normNetwork(last?.network);
    const address = network && normPayTo(network, last?.pay_to);
    if (network && address) out.set(keyOf(network, address), { network: network === BASE ? "Base" : "Solana", address });
  }
  return [...out.values()];
}

const titleCase = (s: string | null) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : null);

/** One card per operator, ordered by the operator's x402 Endpoint tx count (most first). */
export function operatorCards(items: ItemIn[], metas: OperatorMeta[], runs: Map<string, { date: string; verdict: RunResult | null }[]> = new Map()): OperatorCard[] {
  const metaBy = new Map(metas.map((m) => [m.operator, m]));
  const groups = new Map<string, ItemIn[]>();
  for (const i of items) (groups.get(i.operator_key) ?? groups.set(i.operator_key, []).get(i.operator_key)!).push(i);
  const cards: OperatorCard[] = [];
  for (const [key, its] of groups) {
    const m = metaBy.get(key);
    const first = its[0];
    const name = m?.name ?? first.host;
    const cats = its.map((i) => i.last?.category ?? null);
    const prices = its.map((i) => i.price_usd).filter((p): p is number => typeof p === "number");
    const paidStage = cats.filter((c) => isVerdict(c) && isPaymentStage(c));
    const opRuns = runs.get(key) ?? [];
    const b = badgeFromRuns(opRuns.map((r) => r.verdict));
    // Never got as far as paying any endpoint, and at least one request got no 402: not measured.
    // The same when none of the endpoints now on the list has been asked yet: earlier runs were of other URLs.
    const untried = !paidStage.length && (its.some((i) => i.last && !i.last.category) || its.every((i) => !i.last));
    const badge: Badge = untried ? "none" : b.badge ?? (cats.some(isVerdict) ? (runResult(cats.filter(isVerdict)) ?? "none") : "none");
    const none = !paidStage.length;
    cards.push({
      operator: key, slug: m?.slug ?? slugOf(first.host), name, party: m?.party ?? "1P", via: m?.party === "3P" ? (m.via[0] ?? null) : null,
      host: first.host, domain: m?.domain ?? registrable(first.host), category: titleCase(m?.category ?? first.category),
      logo: m?.logo ?? null, logo_source: m?.logo_source ?? "initials", initials: initials(name),
      badge, badge_label: badgeLabel(badge), badge_runs: b.runs, badge_from: countedRuns(opRuns, (r) => r.verdict),
      network: networkOf(key, its),
      endpoints: its.length, bought: paidStage.length, delivered: cats.filter((c) => c === "C2" || c === "C3" || c === "C4" || c === "B4").length, as_described: cats.filter((c) => c === "C3").length,
      price_min: prices.length ? Math.min(...prices) : null,
      delivered_without_payment: cats.filter((c) => c === "B4").length,
      not_bought_reason: none ? notBoughtReason(its) : null,
      not_bought_codes: none ? notBoughtCodes(its) : [],
      tx: first.reasons.operator_tx, buyers: first.reasons.operator_buyers,
      pay_tos: payTosOf(its),
      item_ids: its.map((i) => i.id),
    });
  }
  // Operators the Probe actually bought from come first (by tx), then the ones it could not buy.
  return cards.sort((a, b) => Number(a.bought === 0) - Number(b.bought === 0) || (b.tx ?? -1) - (a.tx ?? -1) || a.name.localeCompare(b.name));
}
