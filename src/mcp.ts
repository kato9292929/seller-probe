// Seller Probe as a remote MCP server (https://probe.x402jp.com/mcp, streamable HTTP, no auth,
// read-only) and the REST and badge routes beside it. It reads what the page is built from
// (dist/data/mcp-index.json, written by npm run build); it buys nothing and holds no key.
// The only outbound call is check_my_endpoint's one unpaid GET (the same as /check?url=).
import { readFile } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { type CheckLang, type ProbeRecord, checkSeller, rateLimit, validateTarget } from "./check.js";
import type { IndexEndpoint } from "./mcp-index.js";
import { normHost, normPath } from "./mcp-index.js";
import { VERDICTS, VERDICT_DEFINITION, VERDICT_LABEL, type Verdict } from "./verdict.js";
import type { KyaIndex } from "./kya/core.js";
import { KYA_METHOD } from "./kya/method.js";

export const SITE = "https://probe.x402jp.com";
export const SERVER_NAME = "io.github.kato9292929/seller-probe";

type Index = {
  generated_at: string; criteria_version: string; criteria: any;
  curation: { generated_at: string; rules: Record<CheckLang, string[]> } | null;
  endpoints: IndexEndpoint[];
  excluded: Record<string, { scope: string; url: string | null; reason: string; reason_label: string; detail: string | null }[]>;
  kya?: KyaIndex | null;
};

// ---------------------------------------------------------------- data

let cache: { at: number; index: Index } | null = null;
/** The index, from the deployed files (or the site itself), kept 5 minutes per instance. */
export async function loadIndex(origin: string, now = Date.now()): Promise<Index> {
  if (cache && now - cache.at < 300_000) return cache.index;
  let index: Index | null = null;
  for (const p of [resolvePath(process.cwd(), "dist/data/mcp-index.json"), resolvePath(process.cwd(), "data/mcp-index.json")]) {
    try {
      index = JSON.parse(await readFile(p, "utf8"));
      break;
    } catch {}
  }
  if (!index) {
    const r = await fetch(`${origin}/data/mcp-index.json`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`index unavailable (${r.status})`);
    index = (await r.json()) as Index;
  }
  cache = { at: now, index };
  return index;
}
export const setIndexForTest = (index: Index | null) => {
  cache = index ? { at: Date.now() + 1e12, index } : null;
};

// ---------------------------------------------------------------- matching and wording

export type Target = { scheme: string; host: string; path: string; method: string };
/** scheme + host + path + method; query and fragment ignored; host as /scores/:host keys it. */
export function targetOf(raw: string, method = "GET"): Target | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  return { scheme: u.protocol.replace(/:$/, ""), host: normHost(u.host), path: normPath(u.pathname), method: (method || "GET").toUpperCase() };
}

export function match(index: Index, t: Target) {
  const sameHost = index.endpoints.filter((e) => e.host === t.host);
  const ep = t.scheme === "https" ? sameHost.find((e) => e.path === t.path && e.method === t.method) ?? null : null;
  return { kind: (ep ? "endpoint" : sameHost.length ? "host_only" : "none") as "endpoint" | "host_only" | "none", endpoint: ep, host_endpoints: sameHost };
}

export type Recommendation = "pay_ok" | "pay_ok_unverified" | "caution" | "do_not_pay" | "may_not_settle" | "unknown";
/** The table, and nothing else, decides. */
export function recommend(badge: Verdict | "varies" | null | undefined): Recommendation {
  if (badge === "C3") return "pay_ok";
  if (badge === "C4") return "pay_ok_unverified";
  if (badge === "C2" || badge === "varies") return "caution";
  if (badge === "C1") return "do_not_pay";
  if (badge && badge.startsWith("B")) return "may_not_settle";
  return "unknown";
}
const REC_TEXT: Record<Recommendation, Record<CheckLang, string>> = {
  pay_ok: { en: "Paying looks fine: the last purchases were delivered as published.", ja: "支払ってよい：直近の購入は説明どおり届いた。", zh: "可以付款：最近的购买按说明交付。" },
  pay_ok_unverified: { en: "Delivered, but the seller publishes no output shape to check it against.", ja: "届いているが、seller が出力の形を公開していないため中身は確認できない。", zh: "已交付，但卖家未公开输出格式，无法核对内容。" },
  caution: { en: "Caution: delivered not as published, or the last three purchases disagree.", ja: "注意：説明と違う形で届いた、または直近3回の結果が一致しない。", zh: "注意：交付内容与说明不符，或最近三次结果不一致。" },
  do_not_pay: { en: "Do not pay: the Probe paid on chain and nothing was delivered.", ja: "支払わない：Probe はオンチェーンで支払ったが届かなかった。", zh: "不要付款：Probe 已链上付款但未交付。" },
  may_not_settle: { en: "The payment may not go through: no transfer reached the chain last time.", ja: "決済が通らない可能性：前回は送金がチェーンに載らなかった。", zh: "付款可能无法完成：上次没有转账上链。" },
  unknown: { en: "No purchase record: the Probe has not bought this endpoint (or stopped before paying).", ja: "購入記録なし：Probe はこのエンドポイントを買っていない（または支払い前に止まった）。", zh: "无购买记录：Probe 未购买该端点（或在付款前停止）。" },
};
/** The Probe asked, but could not try a purchase (the request got no 402): says nothing about the seller. */
const NOT_MEASURED_TEXT: Record<CheckLang, string> = {
  en: "Not measured: the Probe could not try the purchase on its side. This says nothing about the seller.",
  ja: "未測定：Probe側で購入を試せていない。seller の良し悪しを示すものではない。",
  zh: "未测量：Probe 一侧未能尝试购买。这不说明卖家的好坏。",
};
const notMeasured = (e: IndexEndpoint) => !!e.latest && !e.latest.verdict;
/** The last purchase that got a verdict. */
const lastJudged = (e: IndexEndpoint) => e.history.filter((h) => h.verdict).at(-1)?.date ?? null;
const NOT_MEASURED: Record<CheckLang, string> = { en: "Not measured", ja: "未測定", zh: "未测量" };
const RECS: Recommendation[] = ["pay_ok", "pay_ok_unverified", "caution", "do_not_pay", "may_not_settle", "unknown"];
const REC_RULE: Record<Recommendation, string> = {
  pay_ok: "C3", pay_ok_unverified: "C4", caution: "C2, varies", do_not_pay: "C1", may_not_settle: "B1, B2, B3, B4", unknown: "A1, A2, A3, not measured, no record",
};

const label = (v: Verdict | "varies" | null | undefined, lang: CheckLang) =>
  v == null ? null : v === "varies" ? { en: "Varies across the last three purchases", ja: "直近3回で結果が分かれる", zh: "最近三次结果不一" }[lang] : VERDICT_LABEL[v][lang];
export const pageUrl = (e: IndexEndpoint | null) => (e ? `${SITE}/purchases#ep-${e.id}` : `${SITE}/purchases`);

function endpointView(e: IndexEndpoint, lang: CheckLang) {
  const l = e.latest;
  return {
    url: e.url, method: e.method, seller: e.seller, price_usd: e.price_usd, network: e.network,
    latest_verdict: l?.verdict ? { code: l.verdict, label: label(l.verdict, lang), date: l.date, reason: l.reason } : null,
    badge: e.badge ? { code: e.badge, label: label(e.badge, lang), purchases_counted: e.badge_runs } : null,
    recommendation: recommend(e.badge),
    recommendation_text: notMeasured(e) ? NOT_MEASURED_TEXT[lang] : REC_TEXT[recommend(e.badge)][lang],
    not_measured: notMeasured(e) ? { date: l!.date, reason: l!.reason } : null,
    evidence: l
      ? {
          amount_usd: l.evidence.amount_usd, network: l.evidence.network, tx: l.evidence.tx, explorer_url: l.evidence.explorer_url,
          chain_check: l.evidence.chain_check, http_status: l.evidence.http_status, content_type: l.evidence.content_type,
          shape_check: l.evidence.shape_check, criteria_version: l.criteria_version,
        }
      : null,
    probe_sent_input: l?.sent_input ?? null,
    history: e.history,
    probe_page: pageUrl(e),
  };
}

const SANCTIONED_TEXT: Record<CheckLang, string> = {
  en: "Do not pay: the payTo address is on a sanctions list (Chainalysis sanctions oracle or the OFAC SDN list).",
  ja: "払わない：payTo のアドレスが制裁リスト（Chainalysis の制裁オラクルか OFAC の SDN リスト）に載っている。",
  zh: "不要付款：payTo 地址在制裁名单上（Chainalysis 制裁预言机或 OFAC SDN 名单）。",
};

/** The payTo KYA for a host (null when the free probe has never seen it publish a payTo). */
export function kyaView(index: Index, host: string) {
  const k = index.kya;
  const keys = k?.hosts[host];
  if (!k || !keys?.length) return null;
  const pts = keys.map((x) => k.pay_tos[x]).filter(Boolean);
  const cid = pts.map((p) => p.cluster).find(Boolean) ?? null;
  const c = cid ? k.clusters[cid] : null;
  let verdicts: Record<string, number> | null = null;
  if (c) {
    const hs = new Set(c.hosts);
    verdicts = {};
    for (const e of index.endpoints) {
      if (!hs.has(normHost(new URL(e.url).host))) continue;
      const v = e.latest ? (e.latest.verdict ?? "not_measured") : "no_purchase";
      verdicts[v] = (verdicts[v] ?? 0) + 1;
    }
  }
  const sanctioned = pts.some((p) => p.sanctioned === true) ? true : pts.length && pts.every((p) => p.sanctioned === false) ? false : null;
  const ind = pts.map((p) => p.independent_senders_30d).filter((n): n is number => n != null);
  return {
    pay_to: pts.map((p) => ({ network: p.network, address: p.pay_to })),
    sanctioned,
    cluster: c ? { id: cid, hosts: c.n_hosts, verdicts } : null,
    independent_senders_30d: ind.length ? ind.reduce((a, b) => a + b, 0) : null,
    checked_at: k.checked_at,
  };
}

/** check_seller_before_paying (and GET /api/v1/check). */
export function checkBeforePaying(index: Index, raw: string, method: string | undefined, lang: CheckLang) {
  const r = checkBeforePayingBase(index, raw, method, lang);
  if ("error" in r) return r;
  const kya = kyaView(index, normHost(new URL(r.query.url).host));
  // Only a sanctions hit changes the recommendation; the rest of the KYA is information.
  if (kya?.sanctioned === true) return { ...r, recommendation: "do_not_pay" as Recommendation, recommendation_text: SANCTIONED_TEXT[lang], kya };
  return { ...r, kya };
}

function checkBeforePayingBase(index: Index, raw: string, method: string | undefined, lang: CheckLang) {
  const t = targetOf(raw, method);
  if (!t) return { error: { en: "Not a readable URL", ja: "URL として読めません", zh: "无法识别为 URL" }[lang] };
  const m = match(index, t);
  const base = { query: { url: `${t.scheme}://${t.host}${t.path}`, method: t.method }, match: m.kind, criteria_version: index.criteria_version, data_as_of: index.generated_at };
  if (m.endpoint) return { ...base, ...endpointView(m.endpoint, lang) };
  const note =
    m.kind === "host_only"
      ? { en: "This exact endpoint (path and method) is not on the Probe's list; other endpoints of the same host are. Their results say nothing certain about this one.", ja: "このエンドポイント（パスとメソッド）は対象外。同じホストの別エンドポイントは対象で、その結果はこのエンドポイントについて確かなことを言わない。", zh: "该端点（路径和方法）不在名单中；同一主机的其他端点在名单中，其结果不能确定说明该端点。" }[lang]
      : { en: "The Probe has no record for this host.", ja: "このホストの記録はない。", zh: "没有该主机的记录。" }[lang];
  return {
    ...base, recommendation: "unknown" as Recommendation, recommendation_text: REC_TEXT.unknown[lang], note,
    same_host_endpoints: m.host_endpoints.map((e) => ({
      url: e.url, method: e.method, badge: e.badge, badge_label: notMeasured(e) ? NOT_MEASURED[lang] : label(e.badge, lang), last_purchase: e.badge ? lastJudged(e) : null, probe_page: pageUrl(e),
    })),
    probe_page: pageUrl(null),
  };
}

/** Next Monday (UTC), the weekly purchase day. */
export function nextMonday(now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + (((8 - d.getUTCDay()) % 7) || 7));
  return d.toISOString().slice(0, 10);
}

/** What the seller still has to publish for C3, from the record and the live 402. */
export function c3Gaps(e: IndexEndpoint | null, live: Awaited<ReturnType<typeof checkSeller>> | null, lang: CheckLang) {
  const T = (m: Record<CheckLang, string>) => m[lang];
  const input402 = live?.items.find((i) => i.id === "input");
  const inputPublished = !!e?.published.bazaar_input || input402?.status === "pass" || input402?.status === "info";
  const outputPublished = !!e?.published.bazaar_output || !!e?.published.shape_known || e?.latest?.evidence.shape_check?.published === true;
  const amount402 = (() => {
    const d = live?.items.find((i) => i.id === "fields")?.detail ?? "";
    const m = /amount (\d+)/.exec(d);
    return m ? Number(m[1]) / 1e6 : null;
  })();
  const catalog = e?.price_usd ?? null;
  const priceMatches = amount402 == null || catalog == null ? null : Math.abs(amount402 - catalog) < 1e-9;
  return [
    {
      item: "input_shape_published", ok: inputPublished,
      fix: inputPublished ? null : T({ en: "Publish the input: Bazaar discovery `input` / `inputSchema`, or the 402's `extensions.bazaar.info.input` with a schema and example values.", ja: "入力を公開する：Bazaar の `input` / `inputSchema`、または 402 の `extensions.bazaar.info.input` にスキーマと例の値を書く。", zh: "公开输入：在 Bazaar 的 `input` / `inputSchema`，或 402 的 `extensions.bazaar.info.input` 中写明模式和示例值。" }),
    },
    {
      item: "output_shape_published", ok: outputPublished,
      fix: outputPublished ? null : T({ en: "Publish the output shape: Bazaar `output` / `outputSchema` (required fields and types) or the 402's `extensions.bazaar.info.output`. Without it the best verdict is C4.", ja: "出力の形を公開する：Bazaar の `output` / `outputSchema`（必須項目と型）、または 402 の `extensions.bazaar.info.output`。無いと最高でも C4。", zh: "公开输出格式：Bazaar 的 `output` / `outputSchema`（必填字段和类型），或 402 的 `extensions.bazaar.info.output`。没有则最高为 C4。" }),
    },
    {
      item: "amount_402_matches_catalog", ok: priceMatches, amount_402_usd: amount402, catalog_price_usd: catalog,
      fix: priceMatches === false ? T({ en: "Make the 402's amount equal the price in the Bazaar catalog.", ja: "402 の amount を Bazaar カタログの価格と一致させる。", zh: "使 402 的 amount 与 Bazaar 目录中的价格一致。" }) : null,
    },
  ];
}

export function listingStatus(index: Index, t: Target, e: IndexEndpoint | null, now: Date, lang: CheckLang) {
  if (e) return { listed: true, curation_date: index.curation?.generated_at?.slice(0, 10) ?? null, next_purchase: nextMonday(now) };
  const ex = index.excluded[t.host] ?? [];
  const byUrl = ex.find((x) => {
    if (!x.url) return false;
    const u = targetOf(x.url);
    return !!u && u.path === t.path;
  });
  const hit = byUrl ?? ex.find((x) => x.scope === "operator") ?? ex[0] ?? null;
  return {
    listed: false, curation_date: index.curation?.generated_at?.slice(0, 10) ?? null,
    excluded_by: hit ? { rule: hit.reason, label: hit.reason_label, detail: hit.detail, scope: byUrl ? "endpoint" : hit.scope } : null,
    note: hit ? null : { en: "Not among the candidates: the host is not in x402 Endpoint's Most-called top 50, the known-company lists, or the Bazaar candidates of the last curation.", ja: "候補に入っていない：前回の選定で x402 Endpoint の Most-called 上位50・自社ドメイン一覧・Bazaar の候補に無かった。", zh: "不在候选中：上次选定时该主机不在 x402 Endpoint 的 Most-called 前 50、自有域名列表或 Bazaar 候选中。" }[lang],
    selection_rules: index.curation?.rules[lang] ?? [],
  };
}

export function findVerified(index: Index, a: { query?: string; network?: string; max_price?: number; include_unverified?: boolean }) {
  const q = a.query?.trim().toLowerCase();
  const ok = new Set(a.include_unverified ? ["C3", "C4"] : ["C3"]);
  return index.endpoints
    .filter((e) => e.badge && ok.has(e.badge))
    .filter((e) => !q || [e.seller, e.name, e.url, e.host].some((s) => s && s.toLowerCase().includes(q)))
    .filter((e) => !a.network || e.network === a.network)
    .filter((e) => a.max_price == null || (e.price_usd != null && e.price_usd <= a.max_price))
    .sort((x, y) => (x.price_usd ?? Infinity) - (y.price_usd ?? Infinity) || x.url.localeCompare(y.url))
    .map((e) => ({ seller: e.seller, method: e.method, path: e.path, url: e.url, price_usd: e.price_usd, network: e.network, badge: e.badge, last_purchase: lastJudged(e), probe_page: pageUrl(e) }));
}

export function methodology(index: Index, lang: CheckLang) {
  return {
    criteria_version: index.criteria_version,
    criteria_versions: index.criteria?.versions ?? null,
    verdicts: VERDICTS.map((k) => ({ code: k, label: VERDICT_LABEL[k][lang], definition: VERDICT_DEFINITION[k][lang] })),
    badge: { en: "The badge is the verdict that two of the last three weekly purchases agree on; otherwise 'varies'. With fewer than three purchases, the latest one (with the count). Requests that got no 402 before any payment are not measured and do not count; while the latest one is not measured there is no badge.", ja: "バッジは直近3回の週次購入のうち2回以上一致した判定。一致しなければ varies。3回未満なら最新の判定（回数つき）。決済の前に402が返らなかった要求は未測定とし、数えない。直近が未測定の間はバッジを出さない。", zh: "徽章为最近三次每周购买中至少两次一致的判定；否则为 varies。不足三次时为最新判定（附次数）。付款前未返回 402 的请求视为未测量，不计入。最近一次未测量时不显示徽章。" }[lang],
    recommendation_table: RECS.map((r) => ({ recommendation: r, from_badge: REC_RULE[r], meaning: REC_TEXT[r][lang] })),
    selection_rules: index.curation?.rules[lang] ?? [],
    cadence: { en: "Every Monday the Probe buys each listed endpoint once with its own wallet. The list itself is chosen again on the 1st of each month.", ja: "毎週月曜、Probe は自分のウォレットで対象の各エンドポイントを1回ずつ買う。対象の一覧は毎月1日に選び直す。", zh: "每周一 Probe 用自己的钱包将名单中的每个端点各购买一次。名单每月 1 日重新选定。" }[lang],
    curation_date: index.curation?.generated_at?.slice(0, 10) ?? null,
    kya: KYA_METHOD[lang],
    data_as_of: index.generated_at,
    page: `${SITE}/purchases`,
  };
}

// ---------------------------------------------------------------- check_my_endpoint (also /quest/api/my-endpoint)

type LiveReport = Awaited<ReturnType<typeof checkSeller>>;
type LiveRefused = { refused: string; retry_after_seconds?: number };


const liveSeen = new Map<string, number>();

/** Whether a live check may run now: https, a public host, once per host per minute. Counts the check when it may. */
export async function liveGate(url: string, lang: CheckLang, resolve?: Parameters<typeof validateTarget>[1]): Promise<{ url: URL } | LiveRefused> {
  const v = await validateTarget(url, resolve, lang);
  if ("error" in v) return { refused: v.error };
  const w = rateLimit(liveSeen, normHost(v.url.host));
  if (w) return { refused: { en: `One live check per host per minute (wait ${w} s)`, ja: `同じホストのライブ検査は 1 分に 1 回まで（あと ${w} 秒）`, zh: `同一主机的实时检查每分钟 1 次（还需 ${w} 秒）` }[lang], retry_after_seconds: w };
  return { url: v.url };
}

/** The live check itself: one unpaid GET (checkSeller), with the Probe's record for the host. */
export async function runLive(url: URL, origin: string, lang: CheckLang, live?: typeof checkSeller): Promise<LiveReport> {
  const probeRecord = async (h: string) => {
    const r = await fetch(`${origin}/data/hosts/${encodeURIComponent(h)}.json`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    return r?.ok ? ((await r.json()) as ProbeRecord) : null;
  };
  return (live ?? checkSeller)(url, { probeRecord, lang });
}

export function myEndpointReport(index: Index, url: string, method: string | undefined, lang: CheckLang, live: LiveReport | LiveRefused | null, now: Date) {
  const record = checkBeforePaying(index, url, method, lang);
  const t = targetOf(url, method);
  const e = t ? match(index, t).endpoint : null;
  const liveReport = live && "items" in live ? live : null;
  return {
    record,
    live_check: liveReport ? { checked_at: liveReport.checked_at, items: liveReport.items.map((i) => ({ id: i.id, label: i.label, status: i.status, detail: i.detail, fix: i.fix })) } : live,
    missing_for_c3: c3Gaps(e, liveReport, lang),
    listing: t ? listingStatus(index, t, e, now, lang) : null,
  };
}

// ---------------------------------------------------------------- limits and logs

const PER_IP_PER_MIN = 30;
const ipHits = new Map<string, number[]>();
/** Per-IP calls per minute (best effort, per instance). Returns seconds to wait, or 0 and counts the call. */
export function ipLimit(ip: string, now = Date.now(), max = PER_IP_PER_MIN): number {
  const hits = (ipHits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= max) {
    ipHits.set(ip, hits);
    return Math.max(1, Math.ceil((60_000 - (now - hits[0])) / 1000));
  }
  hits.push(now);
  ipHits.set(ip, hits);
  if (ipHits.size > 10_000) for (const [k, v] of ipHits) if (!v.some((t) => now - t < 60_000)) ipHits.delete(k);
  return 0;
}
export const resetLimitsForTest = () => {
  ipHits.clear();
  liveSeen.clear();
};

/** One line per query: host, path, method, tool, time. Never the query string, a body or an address. */
export function logQuery(tool: string, raw: string | undefined, method: string | undefined, sink: (s: string) => void = console.log) {
  const t = raw ? targetOf(raw, method) : null;
  sink(JSON.stringify({ evt: "query", tool, host: t?.host ?? null, path: t?.path ?? null, method: t?.method ?? null, time: new Date().toISOString() }));
}

export const clientIp = (req: Request) => (req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim();

// ---------------------------------------------------------------- MCP

const langSchema = z.enum(["en", "ja", "zh"]).default("en").describe("Language of labels and text: en (default), ja or zh. Codes A1–C4 are the same in every language.");
const out = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o, null, 1) }], structuredContent: o as Record<string, unknown> });
const limited = (wait: number, lang: CheckLang) =>
  out({ rate_limited: true, retry_after_seconds: wait, message: { en: `Rate limit reached (${PER_IP_PER_MIN} calls per minute per IP). Retry in ${wait} s.`, ja: `上限に達しました（IP ごとに毎分 ${PER_IP_PER_MIN} 回）。${wait} 秒後に再試行してください。`, zh: `已达上限（每个 IP 每分钟 ${PER_IP_PER_MIN} 次）。请在 ${wait} 秒后重试。` }[lang] });

export type Deps = { ip: string; origin: string; now?: () => Date; live?: typeof checkSeller; resolve?: Parameters<typeof validateTarget>[1]; log?: (s: string) => void };

export function buildServer(d: Deps) {
  const server = new McpServer(
    { name: SERVER_NAME, title: "Seller Probe", version: "1.0.0", websiteUrl: SITE },
    { instructions: "Seller Probe buys x402 endpoints every week with its own wallet and records what came back. Call check_seller_before_paying with the URL and method before paying any x402 endpoint. do_not_pay: do not pay. caution / may_not_settle / unknown: show the reason to the user, then decide. Read-only, free, no key." },
  );
  const ro = { readOnlyHint: true, openWorldHint: false, idempotentHint: true, destructiveHint: false };
  const idx = () => loadIndex(d.origin);

  server.registerTool("check_seller_before_paying", {
    title: "Check an x402 seller before paying",
    description: "Before paying an x402 endpoint, look up Seller Probe's purchase record for it: the latest verdict (A1–C4) and date, the badge over the last three weekly purchases, a recommendation (pay_ok / pay_ok_unverified / caution / do_not_pay / may_not_settle / unknown), the evidence (amount, network, tx with explorer link, chain check, shape check) and the exact input the Probe sent. Matches scheme + host + path + method; query strings are ignored.",
    inputSchema: { url: z.string().describe("The endpoint URL you are about to pay, e.g. https://api.exa.ai/search"), method: z.string().default("GET").describe("HTTP method you will use (GET, POST, …)"), lang: langSchema },
    annotations: ro,
  }, async ({ url, method, lang }) => {
    const wait = ipLimit(d.ip);
    if (wait) return limited(wait, lang);
    logQuery("check_seller_before_paying", url, method, d.log);
    return out(checkBeforePaying(await idx(), url, method, lang));
  });

  server.registerTool("check_my_endpoint", {
    title: "Check my x402 endpoint (for sellers)",
    description: "For sellers: your endpoint's Seller Probe record plus a live check (one unpaid GET; https and public hosts only; once per host per minute) with a fix for each item, what is still missing for C3 (input shape, output shape, 402 amount vs catalog price, and where to publish them), whether the endpoint is on the Probe's list (with the curation date) or which selection rule left it out, and the next purchase date when listed.",
    inputSchema: { url: z.string().describe("Your endpoint URL (https)"), method: z.string().default("GET"), lang: langSchema },
    annotations: { ...ro, openWorldHint: true, idempotentHint: false },
  }, async ({ url, method, lang }) => {
    const wait = ipLimit(d.ip);
    if (wait) return limited(wait, lang);
    logQuery("check_my_endpoint", url, method, d.log);
    const index = await idx();
    const gate = await liveGate(url, lang, d.resolve);
    const live = "refused" in gate ? gate : await runLive(gate.url, d.origin, lang, d.live);
    return out(myEndpointReport(index, url, method, lang, live, d.now?.() ?? new Date()));
  });

  server.registerTool("find_verified_endpoints", {
    title: "Find x402 endpoints delivered as published",
    description: "List endpoints whose current Seller Probe badge is C3 (delivered as published), optionally C4 too (delivered, shape not published). Filter by text, network (base / solana) and max price. Sorted by price, cheapest first.",
    inputSchema: {
      query: z.string().optional().describe("Text to match in the seller, name or URL"),
      network: z.enum(["base", "solana"]).optional(),
      max_price: z.number().nonnegative().optional().describe("Maximum price per call in USD"),
      include_unverified: z.boolean().default(false).describe("Also include C4 (delivered, output shape not published)"),
      lang: langSchema,
    },
    annotations: ro,
  }, async (a) => {
    const wait = ipLimit(d.ip);
    if (wait) return limited(wait, a.lang);
    logQuery("find_verified_endpoints", undefined, undefined, d.log);
    const index = await idx();
    const rows = findVerified(index, a);
    return out({ count: rows.length, criteria_version: index.criteria_version, data_as_of: index.generated_at, endpoints: rows });
  });

  server.registerTool("get_methodology", {
    title: "Seller Probe methodology",
    description: "The current criteria version, the definition of each verdict code (A1–C4), how the badge is formed, the recommendation table, the endpoint selection rules and the purchase cadence.",
    inputSchema: { lang: langSchema },
    annotations: ro,
  }, async ({ lang }) => out(methodology(await idx(), lang)));

  server.registerResource("methodology", "seller-probe://methodology", {
    title: "Seller Probe methodology", description: "Criteria, verdict definitions, recommendation table, selection rules, cadence (English).", mimeType: "application/json",
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(methodology(await idx(), "en"), null, 1) }] }));

  return server;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
};

/** /mcp: stateless streamable HTTP, one server per request. */
export async function handleMcp(req: Request, deps: Partial<Deps> = {}): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const origin = new URL(req.url).origin;
  const server = buildServer({ ip: clientIp(req), origin, ...deps });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const res = await transport.handleRequest(req);
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "no-store", ...extra } });
const langOf = (v: string | null): CheckLang => (v === "ja" || v === "zh" ? v : "en");

/** GET /api/v1/check?url=…&method=…&lang=… — check_seller_before_paying over REST. */
export async function handleRestCheck(req: Request, deps: { log?: (s: string) => void } = {}): Promise<Response> {
  const self = new URL(req.url);
  const lang = langOf(self.searchParams.get("lang"));
  const raw = self.searchParams.get("url");
  if (!raw) return json(400, { error: "Give a url: GET /api/v1/check?url=https://…&method=POST" });
  const wait = ipLimit(clientIp(req));
  if (wait) return json(429, { rate_limited: true, retry_after_seconds: wait }, { "retry-after": String(wait) });
  const method = self.searchParams.get("method") ?? "GET";
  logQuery("rest_check", raw, method, deps.log);
  const r = checkBeforePaying(await loadIndex(self.origin), raw, method, lang);
  return json("error" in r ? 400 : 200, r);
}

// ---------------------------------------------------------------- badge

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const BADGE_COLOR: Record<string, string> = { C3: "#2e7d32", C4: "#1565c0", C2: "#ef6c00", C1: "#c62828", varies: "#ef6c00", B: "#8d6e63", A: "#757575", none: "#9e9e9e" };

/** The SVG for GET /badge?url=…&method=…: verdict label (English) and last purchase date, linking to the Probe page. */
export function badgeSvg(index: Index, raw: string | null, method: string | null) {
  const t = raw ? targetOf(raw, method ?? "GET") : null;
  const e = t ? match(index, t).endpoint : null;
  const code = e?.badge ?? null;
  const value = code && e?.latest ? `${label(code, "en")} · ${e.latest.date}` : e && notMeasured(e) ? NOT_MEASURED.en : "Not checked yet";
  const color = BADGE_COLOR[code ? (code.startsWith("A") ? "A" : code.startsWith("B") ? "B" : code) : "none"] ?? BADGE_COLOR.none;
  const left = "Seller Probe";
  const w = (s: string) => Math.round(s.length * 6.4 + 12);
  const lw = w(left), rw = w(value);
  const href = pageUrl(e);
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${lw + rw}" height="20" role="img" aria-label="${esc(`${left}: ${value}`)}"><title>${esc(`${left}: ${value}`)}</title><a xlink:href="${esc(href)}" href="${esc(href)}" target="_blank"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${rw}" height="20" fill="${color}"/><g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11"><text x="${lw / 2}" y="14">${esc(left)}</text><text x="${lw + rw / 2}" y="14">${esc(value)}</text></g></a></svg>`;
}

export async function handleBadge(req: Request): Promise<Response> {
  const self = new URL(req.url);
  const svg = badgeSvg(await loadIndex(self.origin), self.searchParams.get("url"), self.searchParams.get("method"));
  return new Response(svg, { status: 200, headers: { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" } });
}
