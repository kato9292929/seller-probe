// Choosing the endpoints worth measuring (targets/curated.json). Pure: every input is passed in,
// so the same data gives the same list, and every endpoint left out keeps the reason it was.
import { exclusionReason, loadExclusions } from "../exclusions.js";
import { LIMITS, USDC } from "../config.js";
import { type BazaarItem, type OfficialFirstParty, type Operator, type Seller, hostOf } from "./sources.js";

export const PER_OPERATOR = 3;
export const MAX_ITEMS = 80;
/** Endpoints taken from each seller x402jp.com lists as 1P (always on the list). */
export const PINNED_PER_OPERATOR = 2;

export type CatalogEndpoint = {
  id: string; url: string; name: string | null; description: string | null; category: string | null; networks: string[]; source: string[]; source_url: string | null;
  /** The catalog's per-call price in USD (x402 Endpoint's full catalog), null when it lists none. */
  price_usd?: number | null;
};

export type CuratedItem = {
  id: string; // the x402 Endpoint id when the URL is in its catalog, else a hash of the URL
  operator: string; // operator key: the x402scan seller (payTo group) or the host
  operator_name: string;
  host: string;
  url: string;
  name: string | null;
  description: string | null;
  category: string | null;
  price_usd: number | null; // from the Bazaar accept (official USDC), null when unknown
  network: string | null;
  pay_to: string | null;
  /** Why this endpoint is on the list. */
  reasons: {
    listed_in: string[]; // which x402 Endpoint tables named the operator
    operator_tx: number | null;
    operator_buyers: number | null;
    operator_stats_source: string; // "x402 Endpoint Most-called (x402scan)" / "x402scan sellers, 7 days" / "none"
    endpoint_calls_30d: number | null;
    endpoint_payers_30d: number | null;
    endpoint_stats_source: string; // "CDP Bazaar quality (30 days)" / "none: not in the Bazaar"
  };
  /** The Bazaar's usage definition, kept so the weekly purchase does not refetch the Bazaar. */
  bazaar: Pick<BazaarItem, "input" | "inputSchema" | "output" | "outputSchema"> | null;
  x402_endpoint_id: string | null;
};

export type Exclusion = { scope: "operator" | "endpoint"; host: string; url?: string; operator?: string; reason: string; detail: string };

export type CuratedFile = {
  generated_at: string;
  sources: Record<string, string>;
  rules: string[];
  candidates: { operators: number; endpoints: number };
  excluded: Exclusion[];
  excluded_counts: Record<string, number>;
  cut_at_max: number;
  items: CuratedItem[];
};

// Reason codes (definitions on the page; Japanese labels in web/).
export const REASONS = {
  single_buyer: "buyer が 1",
  self_trade: "買い手の address が payTo と同じ（自己取引）",
  test_demo: "名前・説明に test / demo / example",
  reward_or_resale: "報酬キャンペーン・転売のみ",
  excluded_list: "除外リスト（くじ・賭博など）",
  same_pay_to: "同じ payTo の別ホスト（同じ運営者として数える）",
  per_operator_cap: "1運営者あたり3件を超えた",
  template_url: "URL がテンプレート（{id} や /:param）",
  no_endpoint: "エンドポイントが見つからない",
  over_max: "80件を超えた（tx の少ない順に切った）",
  pinned_excluded: "公式サイトの 1P だが除外リストに載っている",
  over_cap_alternative: "$0.05 超（同じ運営者の $0.05 以下を優先）",
  free_endpoint: "$0（無料。買うものがない）",
  not_for_sale: "売り物ではない URL（口座情報・利用履歴、動作確認、API の入口）",
  prepaid_only: "前払いの残高でしか使えない（最低額が $0.05 超）",
  personal_data: "個人の情報を返す（人物・連絡先の検索、個人のプロフィール）",
  no_price: "価格が載っておらず、402 でも価格が返らない",
} as const;
export type ReasonCode = keyof typeof REASONS;
export const REASONS_EN: Record<ReasonCode, string> = {
  single_buyer: "Only 1 buyer",
  self_trade: "Buyer address is the payTo (self-trade)",
  test_demo: "test / demo / example in the name or description",
  reward_or_resale: "Reward campaign or resale only",
  excluded_list: "Exclusion list (lotteries, gambling, …)",
  same_pay_to: "Another host with the same payTo (counted as one seller)",
  per_operator_cap: "More than 3 for one seller",
  template_url: "Template URL ({id} or /:param)",
  no_endpoint: "No endpoint found",
  over_max: "Beyond 80 (cut, lowest tx first)",
  pinned_excluded: "1P on x402jp.com, but on the exclusion list",
  over_cap_alternative: "Above $0.05 (the seller's endpoints at $0.05 or less come first)",
  free_endpoint: "$0 (free; nothing to buy)",
  not_for_sale: "Not something sold (account data, health checks, an API's root)",
  prepaid_only: "Usable only from a prepaid balance (minimum above $0.05)",
  personal_data: "Returns personal data (people or contact search, a person's profile)",
  no_price: "No price listed, and no price in its 402",
};
export const REASONS_ZH: Record<ReasonCode, string> = {
  single_buyer: "买家只有 1 个",
  self_trade: "买家地址与 payTo 相同（自我交易）",
  test_demo: "名称或说明中含 test / demo / example",
  reward_or_resale: "仅为奖励活动或转售",
  excluded_list: "排除列表（彩票、赌博等）",
  same_pay_to: "同一 payTo 的其他主机（算作同一卖家）",
  per_operator_cap: "超过每个卖家 3 个",
  template_url: "URL 是模板（{id} 或 /:param）",
  no_endpoint: "找不到端点",
  over_max: "超过 80 个（按 tx 由少到多截去）",
  pinned_excluded: "官网列为 1P，但在排除列表中",
  over_cap_alternative: "高于 $0.05（优先同一卖家 $0.05 以内的端点）",
  free_endpoint: "$0（免费，没有可购买的）",
  not_for_sale: "并非出售的 URL（账户信息・使用记录、健康检查、API 入口）",
  prepaid_only: "只能从预付余额使用（最低金额高于 $0.05）",
  personal_data: "返回个人信息（人物・联系方式搜索、个人资料）",
  no_price: "未标价，402 也未返回价格",
};

/** The selection rules as published, in each language (numbers from the constants above). */
export function rulesFor(lang: "ja" | "en" | "zh"): string[] {
  if (lang === "en")
    return [
      "Sellers are the hosts named in x402 Endpoint's Most-called top 50, the 13 known companies and the 16 other providers on their own domain. Hosts that x402scan groups under one payTo count as one seller.",
      `Excluded: only 1 buyer / buyer address equals the payTo (checked on Base USDC transfers) / test, demo, example / reward campaign or resale only (by wording, or one payTo across ${RESALE_GROUP_HOSTS}+ hosts with ${RESALE_GROUP_BUYERS} or fewer buyers) / the exclusion list.`,
      `At most ${PER_OPERATOR} per seller. Candidates come from the Bazaar (with 30-day calls) and x402 Endpoint's full catalog (with prices, no per-endpoint counts).`,
      `Sellers x402jp.com lists as 1P are always on the list, whatever their tx: up to ${PINNED_PER_OPERATOR} endpoints each, priced above $0 and at most $0.05, most called first (one endpoint, recorded as over the cap, when none is). Their places are taken first; the rest are filled as below.`,
      `Within a seller, endpoints priced above $0 and at most $0.05 come first, most called first (not cheapest first). A seller with none keeps a single endpoint (recorded as over the cap). Above ${MAX_ITEMS} in all, the ${MAX_ITEMS} from sellers with the most tx are kept.`,
      `URLs that are not sold (account data, readiness checks such as /health, an API's root), endpoints usable only from a prepaid balance, and endpoints that return personal data (people or contact search, a person's profile) are left out. One listed without a price is taken only when its 402, asked unpaid, gives a price.`,
    ];
  if (lang === "zh")
    return [
      "卖家为 x402 Endpoint 的 Most-called 前 50、自有域名的 13 家知名公司及其他 16 家提供商中列出的主机。x402scan 归入同一 payTo 的主机算作一个卖家。",
      `排除：买家只有 1 个／买家地址等于 payTo（通过 Base 的 USDC 转账确认）／test、demo、example／仅为奖励活动或转售（依据说明用语，或一个 payTo 跨 ${RESALE_GROUP_HOSTS} 个以上主机且买家不超过 ${RESALE_GROUP_BUYERS} 个）／排除列表。`,
      `每个卖家最多 ${PER_OPERATOR} 个。候选来自 Bazaar（有 30 天调用次数）和 x402 Endpoint 的完整目录（有价格，无端点级次数）。`,
      `官网 x402jp.com 列为 1P 的卖家，无论 tx 多少都必定纳入：每家最多 ${PINNED_PER_OPERATOR} 个，价格高于 $0 且不超过 $0.05，按调用次数由多到少（没有这类端点时保留 1 个，记为超出价格上限）。先为它们保留名额，其余名额按下述规则填充。`,
      `同一卖家内，优先价格高于 $0 且不超过 $0.05 的端点，按调用次数由多到少（不按价格由低到高）。没有这类端点的卖家只保留 1 个（记为超出价格上限）。总数超过 ${MAX_ITEMS} 个时，保留 tx 最多的卖家的 ${MAX_ITEMS} 个。`,
      `不纳入并非出售的 URL（账户信息・使用记录、/health 等健康检查、仅为 API 入口的 URL）、只能从预付余额使用的端点，以及返回个人信息的端点（人物・联系方式搜索、个人资料）。未标价的端点，仅在不付款的请求返回带价格的 402 时纳入。`,
    ];
  return [
    "運営者 = x402 Endpoint の Most-called 上位50・自社ドメインの13社・その他16社に載ったホスト。x402scan が同じ payTo でまとめるホストは1運営者。",
    `除外: buyer が 1／買い手 = payTo（Base の USDC 送金で確認）／test・demo・example／報酬キャンペーン・転売のみ（説明の語、または1つの payTo が${RESALE_GROUP_HOSTS}ホスト以上にまたがり buyer が${RESALE_GROUP_BUYERS}以下）／除外リスト。`,
    `1運営者あたり最大${PER_OPERATOR}件。候補は Bazaar（30日の呼び出し数あり）と x402 Endpoint の全カタログ（価格あり、エンドポイント単位の件数なし）。`,
    `公式サイト x402jp.com に 1P として載っている事業者は、x402 の取引件数に関係なく必ず入れる。1事業者あたり $0.05 以下（0 より大きい）のエンドポイントを呼び出し数の多い順に最大${PINNED_PER_OPERATOR}本（無ければ1本だけ、価格超過として記録）。この分の枠を先に確保し、残りの枠を以下のとおり埋める。`,
    `1運営者あたりは $0.05 以下（0 より大きい）の価格のエンドポイントを先に、呼び出し数の多い順に選ぶ（安い順は優先しない）。$0.05 以下が無い運営者は1件だけ（価格超過として記録）。全体で${MAX_ITEMS}件を超えたら、運営者の tx 数の多い順に${MAX_ITEMS}件。`,
    `売り物ではない URL（口座情報・利用履歴、/health などの動作確認、API の入口だけの URL）、前払いの残高でしか使えないもの、個人の情報を返すもの（人物・連絡先の検索、個人のプロフィール）は入れない。価格が載っていないものは、支払いなしの要求に 402 で価格が返ったときだけ入れる。`,
  ];
}

const TEST_RE = /\b(test(net|ing)?|demo|example|sample|sandbox|playground|hello[- ]?world|dummy|mock)\b/i;
const REWARD_RE = /\b(quests?|earn(ing)?|rewards?|airdrops?|points?|campaigns?|faucet|referral|giveaway|contests?)\b/i;
const RESALE_RE = /\b(resell(er|ing)?|resale|proxy for|re-?sells?|wrapper (around|for)|mirrors?)\b/i;
/** A payTo spread over this many hosts with this few buyers is a resale front, not a service bought by others. */
export const RESALE_GROUP_HOSTS = 10;
export const RESALE_GROUP_BUYERS = 5;
const TEMPLATE_RE = /%7B|%7D|[{}]|\/:[A-Za-z_]/i;

const CHECK_RE = /\/(health|healthz|ping|ready|readiness|readyz|livez|status|version)$/i;
const ACCOUNT_RE = /\/(account|accounts|me|balance|credits|billing|usage)(\/(sessions|transactions|usage|balance|history))?$/i;
const PERSON_PATH_RE = /(^|[\/_-])(people|persons?|contacts?|employees?|linkedin|skip-trace|background-check|(email|phone)-(finder|lookup|search))([\/_-]|$)|\/(users?|profiles?)\/(by|lookup|search|find)(\/|-|$)|(^|\/)(user|lead)s?-(profile|search|lookup|enrich)/i;
const PERSON_TEXT_RE = /\b(people|person|contact) (and contact )?(search|discovery|enrich\w*|lookup|finder|profile)|\bprofile enrichment\b|\buser profile\b|\b(find|search for|look up) (people|a person|contacts|someone)\b/i;
/** Returns data about a person (people or contact search, a profile): never bought, because the start of every response is published. */
export function personalData(url: string, description: string | null = null): string | null {
  const path = decodeURIComponent(new URL(url).pathname.replace(/%(?![0-9a-f]{2})/gi, "%25"));
  if (PERSON_PATH_RE.test(path)) return `returns personal data (${path})`;
  const m = description?.match(PERSON_TEXT_RE);
  return m ? `returns personal data ("${m[0]}")` : null;
}

const describe = (x: { b: BazaarItem | null; c: CatalogEndpoint | null }) => [x.b?.description, x.c?.name, x.c?.description].filter(Boolean).join(" / ") || null;

/** Not something a buyer pays for: account data, a readiness check, or the root of an API whose products are other URLs. */
export function notForSale(url: string, others: string[] = []): string | null {
  const u = new URL(url);
  const path = u.pathname.replace(/\/$/, "");
  if (path === "" || /^(\/api)?(\/v\d+)?$/i.test(path)) return `the API's root (${u.pathname})`;
  if (CHECK_RE.test(path)) return `a readiness check (${path})`;
  if (ACCOUNT_RE.test(path)) return `account data (${path})`;
  const base = `${u.origin}${path}/`;
  if (others.some((o) => o !== url && o.startsWith(base) && /\/x402(\/|$)/.test(path))) return `the root of other endpoints (${path})`;
  return null;
}

const usd = (amount: string | null) => (amount && /^\d+$/.test(amount) ? Number(amount) / 1e6 : null);
const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
};

/** The accept the probe would pay: official USDC on Base or Solana, cheapest first. */
export function usdcAccept(b: BazaarItem) {
  const ok = b.accepts.filter((a) => a.scheme === "exact" && a.asset && (a.asset.toLowerCase() === USDC.base.toLowerCase() || a.asset === USDC.solana));
  return ok.sort((x, y) => Number(BigInt(x.amount ?? "0") - BigInt(y.amount ?? "0")))[0] ?? null;
}

export type CurateInput = {
  operators: Operator[];
  bazaar: BazaarItem[];
  sellers: Map<string, Seller>;
  catalog: CatalogEndpoint[];
  /** host → address seen paying itself (buyer = payTo), from the chain; absent = not seen / not checked. */
  selfTrade: Map<string, { address: string; tx: string }>;
  exclusions?: ReturnType<typeof loadExclusions>;
  now?: Date;
  sources?: Record<string, string>;
  /** Listed without a price: what the 402 asked (USD), or null when it gave no price. Absent = not asked yet. */
  asked?: Map<string, number | null>;
  /** Hosts usable only from a prepaid balance, with why (config/seller-usage.json). */
  prepaidOnly?: Record<string, { why: string }>;
  /** Sellers x402jp.com lists as 1P: always on the list, whatever their tx (up to PINNED_PER_OPERATOR endpoints each). */
  pinned?: OfficialFirstParty[];
};

export function curate(inp: CurateInput): CuratedFile {
  const ex = inp.exclusions ?? loadExclusions();
  const excluded: Exclusion[] = [];
  const drop = (e: Exclusion) => excluded.push(e);

  // Operators: one row per host, merging the tables that name it.
  const byHost = new Map<string, { op: Operator; listed: Set<string> }>();
  for (const o of inp.operators) {
    const cur = byHost.get(o.host);
    if (!cur) byHost.set(o.host, { op: { ...o }, listed: new Set([o.source]) });
    else {
      cur.listed.add(o.source);
      if (o.source === "most_called") cur.op = { ...o, name: o.name };
    }
  }
  const bazaarBy = new Map<string, BazaarItem[]>();
  for (const b of inp.bazaar) (bazaarBy.get(b.host) ?? bazaarBy.set(b.host, []).get(b.host)!).push(b);
  const catalogBy = new Map<string, CatalogEndpoint[]>();
  for (const c of inp.catalog) {
    const h = hostOf(c.url);
    if (h) (catalogBy.get(h) ?? catalogBy.set(h, []).get(h)!).push(c);
  }
  const catalogByUrl = new Map(inp.catalog.map((c) => [c.url, c]));

  type Op = { host: string; name: string; listed: string[]; tx: number | null; buyers: number | null; statsSource: string; category: string | null; seller: Seller | undefined; key: string };
  const ops: Op[] = [];
  for (const { op, listed } of byHost.values()) {
    const seller = inp.sellers.get(op.host);
    const mc = op.source === "most_called";
    ops.push({
      host: op.host, name: op.name, listed: [...listed].sort(), category: op.category, seller,
      tx: mc ? op.tx_count : (seller?.tx_count ?? null),
      buyers: mc ? op.buyers : (seller?.unique_buyers ?? null),
      statsSource: mc ? "x402 Endpoint Most-called (x402scan)" : seller ? "x402scan sellers, 7 days" : "none",
      // Hosts x402scan groups under one seller (the same payTo) are one operator.
      key: seller && seller.recipients.length ? `payto:${[...seller.recipients].sort()[0]}` : `host:${op.host}`,
    });
  }
  ops.sort((a, b) => (b.tx ?? -1) - (a.tx ?? -1) || a.host.localeCompare(b.host));
  const candidateEndpoints = ops.reduce((n, o) => n + (bazaarBy.get(o.host)?.length || catalogBy.get(o.host)?.length || 0), 0);

  // Operator-level exclusions.
  const seenKey = new Map<string, string>();
  const keptOps: Op[] = [];
  const pinned = inp.pinned ?? [];
  const pinnedHosts = new Set(pinned.flatMap((p) => p.hosts));
  for (const o of ops) {
    // A seller x402jp.com lists as 1P is chosen apart (below), whatever its tx or buyers.
    if (pinnedHosts.has(o.host)) continue;
    const text = [o.name, ...(o.seller?.titles ?? []), ...(o.seller?.descriptions ?? [])].join(" \n ");
    const listedEx = exclusionReason({ host: o.host, url: `https://${o.host}/` }, ex);
    const st = inp.selfTrade.get(o.host);
    const reason: [ReasonCode, string] | null =
      listedEx ? ["excluded_list", listedEx]
      : inp.prepaidOnly?.[o.host] ? ["prepaid_only", inp.prepaidOnly[o.host].why]
      : o.buyers === 1 ? ["single_buyer", `buyers = 1 (${o.statsSource})`]
      : st ? ["self_trade", `${st.address} paid its own payTo (tx ${st.tx})`]
      : TEST_RE.test(`${o.host} ${o.name}`) ? ["test_demo", `name/host matches "${(`${o.host} ${o.name}`.match(TEST_RE) ?? [""])[0]}"`]
      : REWARD_RE.test(text) ? ["reward_or_resale", `description matches "${(text.match(REWARD_RE) ?? [""])[0]}"`]
      : RESALE_RE.test(text) ? ["reward_or_resale", `description matches "${(text.match(RESALE_RE) ?? [""])[0]}"`]
      : (o.seller?.hosts.length ?? 0) >= RESALE_GROUP_HOSTS && (o.seller?.unique_buyers ?? Infinity) <= RESALE_GROUP_BUYERS
        ? ["reward_or_resale", `one payTo across ${o.seller!.hosts.length} hosts with ${o.seller!.unique_buyers} buyer(s) (x402scan seller)`]
      : seenKey.has(o.key) ? ["same_pay_to", `same x402scan seller (payTo) as ${seenKey.get(o.key)}`]
      : null;
    if (reason) {
      drop({ scope: "operator", host: o.host, operator: o.name, reason: reason[0], detail: reason[1] });
      continue;
    }
    seenKey.set(o.key, o.host);
    keptOps.push(o);
  }

  // Endpoints per operator, from the Bazaar (with 30-day calls) and x402 Endpoint's full catalog.
  // Those the Probe can buy come first: priced above $0 and at most the per-call cap ($0.05), then unknown price (the
  // 402 decides), most called first. An operator with none of those keeps one endpoint (its most
  // called), recorded as over the cap, so it stays on the list without taking three places.
  let items: CuratedItem[] = [];
  const priceOf = (b: BazaarItem | null, c: CatalogEndpoint | null): number | null => {
    const acc = b ? usdcAccept(b) : null;
    if (acc) return usd(acc.amount);
    if (typeof c?.price_usd === "number") return c.price_usd;
    return (c && inp.asked?.get(c.url)) || (b && inp.asked?.get(b.resource)) || null;
  };
  // 0 buyable price; 1 unknown price; 2 unknown price at the host's root URL; 3 over the cap or $0.
  const tierOf = (p: number | null, url = "") => (p === null ? (new URL(url || "https://x/").pathname === "/" ? 2 : 1) : p > 0 && p <= LIMITS.catalogMaxPriceUsd ? 0 : 3);
  // http:// and https:// spellings of one endpoint are one endpoint (https kept).
  const canon = (u: string) => u.replace(/^http:\/\//i, "https://").replace(/\/$/, "");

  // x402jp.com's 1P sellers come first and always: up to PINNED_PER_OPERATOR endpoints each, priced
  // above $0 and at most the per-call cap, most called first. A seller with none at or under the cap
  // keeps its most called endpoint, recorded as over the cap (A2) when bought.
  const pinnedItems: CuratedItem[] = [];
  const pinnedKeys = new Set<string>();
  for (const p of pinned) {
    const host = p.hosts[0];
    if (!host) continue;
    const prepaid = p.hosts.map((h) => inp.prepaidOnly?.[h]?.why).find(Boolean);
    if (prepaid) {
      drop({ scope: "operator", host, operator: p.name, reason: "prepaid_only", detail: prepaid });
      continue;
    }
    const listedEx = p.hosts.map((h) => exclusionReason({ host: h, url: `https://${h}/` }, ex)).find(Boolean);
    if (listedEx) {
      drop({ scope: "operator", host, operator: p.name, reason: "pinned_excluded", detail: listedEx });
      continue;
    }
    const seller = p.hosts.map((h) => inp.sellers.get(h)).find(Boolean);
    const listedOp = ops.find((o) => p.hosts.includes(o.host));
    const key = seller && seller.recipients.length ? `payto:${[...seller.recipients].sort()[0]}` : `host:${host}`;
    pinnedKeys.add(key);
    const byUrl = new Map<string, { url: string; host: string; b: BazaarItem | null; c: CatalogEndpoint | null }>();
    for (const h of p.hosts) {
      for (const b of bazaarBy.get(h) ?? []) byUrl.set(canon(b.resource), { url: b.resource, host: h, b, c: catalogByUrl.get(b.resource) ?? null });
      for (const c of catalogBy.get(h) ?? []) if (!byUrl.has(canon(c.url))) byUrl.set(canon(c.url), { url: canon(c.url), host: h, b: null, c });
    }
    const pool = [...byUrl.values()]
      .filter((x) => !TEMPLATE_RE.test(x.url) && !exclusionReason({ host: x.host, url: x.url }, ex))
      .map((x) => ({ ...x, price: priceOf(x.b, x.c) }))
      .filter((x) => x.price !== 0 && !notForSale(x.url, [...byUrl.values()].map((y) => y.url)) && !personalData(x.url, describe(x)) && !(x.price === null && inp.asked?.get(x.url) === null))
      .sort((x, y) => tierOf(x.price, x.url) - tierOf(y.price, y.url) || (y.b?.calls30d ?? -1) - (x.b?.calls30d ?? -1) || x.url.localeCompare(y.url));
    if (!pool.length) {
      drop({ scope: "operator", host, operator: p.name, reason: "no_endpoint", detail: "1P on x402jp.com; no priced resource in the Bazaar or the x402 Endpoint catalog" });
      continue;
    }
    const buyable = pool.filter((x) => tierOf(x.price, x.url) < 3);
    const take = buyable.length ? buyable.slice(0, PINNED_PER_OPERATOR) : pool.slice(0, 1);
    for (const { url, host: h, b, c, price } of take) {
      const acc = b ? usdcAccept(b) : null;
      pinnedItems.push({
        id: c?.id ?? `u_${fnv(url)}`, operator: key, operator_name: p.name, host: h, url,
        name: c?.name ?? b?.serviceName ?? null, description: b?.description ?? c?.description ?? null, category: c?.category ?? listedOp?.category ?? null,
        price_usd: price, network: acc?.network ?? null, pay_to: acc?.payTo ?? null,
        reasons: {
          listed_in: ["x402jp_1p", ...(listedOp?.listed ?? [])],
          operator_tx: listedOp?.tx ?? seller?.tx_count ?? null,
          operator_buyers: listedOp?.buyers ?? seller?.unique_buyers ?? null,
          operator_stats_source: listedOp?.statsSource ?? (seller ? "x402scan sellers, 7 days" : "none"),
          endpoint_calls_30d: b?.calls30d ?? null, endpoint_payers_30d: b?.payers30d ?? null,
          endpoint_stats_source: b ? "CDP Bazaar quality (30 days)" : "none: not in the Bazaar",
        },
        bazaar: b ? { input: b.input, inputSchema: b.inputSchema, output: b.output, outputSchema: b.outputSchema } : null,
        x402_endpoint_id: c?.id ?? null,
      });
    }
    if (pool.length > take.length)
      drop({ scope: "endpoint", host, operator: p.name, reason: "per_operator_cap", detail: `${pool.length - take.length} more endpoint(s) not taken (1P on x402jp.com: up to ${PINNED_PER_OPERATOR} within $${LIMITS.catalogMaxPriceUsd}, most called first)` });
  }

  for (const o of keptOps) {
    if (pinnedKeys.has(o.key)) continue; // the same seller, already taken as 1P
    const byUrl = new Map<string, { url: string; b: BazaarItem | null; c: CatalogEndpoint | null }>();
    for (const b of bazaarBy.get(o.host) ?? []) byUrl.set(canon(b.resource), { url: b.resource, b, c: catalogByUrl.get(b.resource) ?? null });
    for (const c of catalogBy.get(o.host) ?? []) if (!byUrl.has(canon(c.url))) byUrl.set(canon(c.url), { url: canon(c.url), b: null, c });
    const pool = [...byUrl.values()]
      .map((x) => ({ ...x, price: priceOf(x.b, x.c) }))
      .sort((x, y) => tierOf(x.price, x.url) - tierOf(y.price, y.url) || (y.b?.calls30d ?? -1) - (x.b?.calls30d ?? -1) || x.url.localeCompare(y.url));
    const anyBuyable = pool.some((x) => tierOf(x.price, x.url) < 3 && !TEMPLATE_RE.test(x.url) && !notForSale(x.url) && !personalData(x.url, describe(x)) && !(x.price === null && inp.asked?.get(x.url) === null));
    const seen = new Set<string>();
    let n = 0;
    let capped = 0;
    for (const { url, b, c, price } of pool) {
      if (seen.has(url)) continue;
      seen.add(url);
      const text = `${url} ${b?.description ?? c?.description ?? ""} ${c?.name ?? ""}`;
      const why: [ReasonCode, string] | null =
        TEMPLATE_RE.test(url) ? ["template_url", url]
        : exclusionReason({ host: o.host, url }, ex) ? ["excluded_list", exclusionReason({ host: o.host, url }, ex)!]
        : personalData(url, describe({ b, c })) ? ["personal_data", personalData(url, describe({ b, c }))!]
        : notForSale(url, pool.map((x) => x.url)) ? ["not_for_sale", notForSale(url, pool.map((x) => x.url))!]
        : price === null && inp.asked?.get(url) === null ? ["no_price", "no price in the catalog or in its 402"]
        : b?.payers30d === 1 ? ["single_buyer", "Bazaar l30DaysUniquePayers = 1"]
        : TEST_RE.test(text) ? ["test_demo", `matches "${(text.match(TEST_RE) ?? [""])[0]}"`]
        : REWARD_RE.test(text) ? ["reward_or_resale", `matches "${(text.match(REWARD_RE) ?? [""])[0]}"`]
        : price === 0 ? ["free_endpoint", "catalog price $0"]
        : tierOf(price, url) === 3 && (anyBuyable || n >= 1) ? ["over_cap_alternative", `$${price} > $${LIMITS.catalogMaxPriceUsd}`]
        : n >= PER_OPERATOR ? ["per_operator_cap", `operator already has ${PER_OPERATOR}`]
        : null;
      if (why) {
        // The per-operator cap is not listed one by one (an operator can have thousands).
        if (why[0] === "per_operator_cap" || why[0] === "over_cap_alternative" || why[0] === "free_endpoint") capped++;
        else drop({ scope: "endpoint", host: o.host, url, operator: o.name, reason: why[0], detail: why[1] });
        continue;
      }
      n++;
      const acc = b ? usdcAccept(b) : null;
      items.push({
        id: c?.id ?? `u_${fnv(url)}`, operator: o.key, operator_name: o.name, host: o.host, url,
        name: c?.name ?? b?.serviceName ?? null, description: b?.description ?? c?.description ?? null, category: c?.category ?? o.category,
        price_usd: price, network: acc?.network ?? null, pay_to: acc?.payTo ?? null,
        reasons: {
          listed_in: o.listed, operator_tx: o.tx, operator_buyers: o.buyers, operator_stats_source: o.statsSource,
          endpoint_calls_30d: b?.calls30d ?? null, endpoint_payers_30d: b?.payers30d ?? null,
          endpoint_stats_source: b ? "CDP Bazaar quality (30 days)" : "none: not in the Bazaar",
        },
        bazaar: b ? { input: b.input, inputSchema: b.inputSchema, output: b.output, outputSchema: b.outputSchema } : null,
        x402_endpoint_id: c?.id ?? null,
      });
    }
    if (!pool.length) drop({ scope: "operator", host: o.host, operator: o.name, reason: "no_endpoint", detail: "no resource in the Bazaar or the x402 Endpoint catalog" });
    if (capped > 0) drop({ scope: "endpoint", host: o.host, operator: o.name, reason: "per_operator_cap", detail: `${capped} more endpoint(s) not taken (kept up to ${PER_OPERATOR}: within $${LIMITS.catalogMaxPriceUsd} first, most called first)` });
  }

  // Above 80: keep the operators with the most x402 Endpoint tx (then the endpoint's calls).
  const weight = (i: CuratedItem) => i.reasons.operator_tx ?? -1;
  items.sort((a, b) => weight(b) - weight(a) || (b.reasons.endpoint_calls_30d ?? -1) - (a.reasons.endpoint_calls_30d ?? -1) || a.url.localeCompare(b.url));
  // The 1P sellers' places are taken first; the rest are filled as before, by tx.
  const room = Math.max(0, MAX_ITEMS - pinnedItems.length);
  for (const i of items.slice(room)) drop({ scope: "endpoint", host: i.host, url: i.url, operator: i.operator_name, reason: "over_max", detail: `weight ${weight(i)}` });
  items = [...pinnedItems, ...items.slice(0, room)];

  const excluded_counts: Record<string, number> = {};
  for (const e of excluded) excluded_counts[e.reason] = (excluded_counts[e.reason] ?? 0) + 1;
  return {
    generated_at: (inp.now ?? new Date()).toISOString(),
    sources: inp.sources ?? {},
    rules: rulesFor("ja"),
    candidates: { operators: ops.length, endpoints: candidateEndpoints },
    excluded, excluded_counts, cut_at_max: MAX_ITEMS, items,
  };
}
