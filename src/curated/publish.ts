// What the page shows for the curated purchases (dist/data/curated.json): the definitions, the
// curation (candidates, exclusions by reason, the kept list), the latest purchase of each kept
// endpoint with its evidence, older bare-GET "paid, not delivered" purchases re-read into the same
// categories (read time only; log/ is not rewritten), and the self-checks of JIN and OSD apart.
import { outcomeOf } from "../outcome.js";
import type { CuratedFile } from "./curate.js";
import { REASONS, REASONS_EN, REASONS_ZH, rulesFor } from "./curate.js";
import { WITHHELD, hasPersonalData } from "../personal.js";
import { categorize } from "./judge.js";
import { type OperatorMeta, operatorCards } from "./operators.js";
import { CRITERIA_VERSION, type ShapeMap, VERDICTS, VERDICT_DEFINITION, VERDICT_LABEL, type Verdict, classify, fromProbeRow, fromSelfCheckRow, type RunResult, runResult } from "../verdict.js";

type Row = Record<string, unknown> & { ts: string; kind: string; host: string };

/** The request as published: method, URL, parameters and where each value came from. Never a payment header. */
const publicRequest = (r: any) =>
  r ? { method: r.method, url: r.url, query: r.query ?? {}, body: r.body ?? null, source: r.source, source_detail: r.source_detail, values: r.values ?? [] } : null;

/** One row under the current criteria (v2), with the v1 category kept next to it for comparison. */
export function judgeRow(r: Row, shapes?: ShapeMap) {
  const p = fromProbeRow(r, shapes);
  const v = p ? classify(p) : null;
  return { verdict: v?.verdict ?? null, reason: v?.reason ?? null, criteria_version: CRITERIA_VERSION, v1_category: categorize(r)?.category ?? null };
}

/** The Probe's own wallet, where a seller's response repeats it, is not shown on the page. */
function hideWallet(text: unknown, payer: unknown): string | null {
  if (typeof text !== "string") return null;
  return typeof payer === "string" && payer.length >= 32 ? text.replace(new RegExp(`(0x)?0*${payer.replace(/^0x/i, "")}`, "gi"), "[Probe wallet]") : text;
}

function evidence(r: Row, shapes?: ShapeMap) {
  const v = judgeRow(r, shapes);
  return {
    ts: r.ts, date: r.ts.slice(0, 10),
    category: v.verdict, category_label: v.verdict ? VERDICT_LABEL[v.verdict].ja : null, reason: v.reason, criteria_version: v.criteria_version, v1_category: v.v1_category,
    request: publicRequest(r.request), request_tried: (r.request_tried as string[] | undefined) ?? null,
    http_status: (r.http_status ?? null) as number | null, response_sha256: (r.response_sha256 ?? null) as string | null, response_bytes: (r.response_bytes ?? null) as number | null,
    content_type: (r.response_content_type ?? null) as string | null,
    tx: (r.tx ?? null) as string | null, chain: (r.chain ?? null) as string | null, network: (r.network ?? null) as string | null, pay_to: (r.pay_to ?? null) as string | null, amount: (r.amount ?? null) as string | null,
    onchain_ok: (r.onchain_ok ?? null) as boolean | null,
    shape_check: (r.shape_check ?? null) as unknown, checks: (r.checks as unknown[] | undefined) ?? null, body_head: hasPersonalData(r.body_head as string | null) ? WITHHELD : hideWallet(r.body_head, r.payer),
    error_body: hideWallet(r.error_body, r.payer), skipped: (r.skipped ?? null) as string | null,
  };
}

const zero = () => Object.fromEntries([...VERDICTS, "not_measured"].map((k) => [k, 0])) as Record<Verdict | "not_measured", number>;

/**
 * One row per endpoint and day, the last one: a dry run on the day of the purchase left a row without
 * a dry_run mark (2026-12-28, an endpoint that did not answer), which counted the endpoint twice.
 */
export function lastPerDay<T extends Row>(rows: T[]): T[] {
  const last = new Map<string, T>();
  for (const r of rows) {
    const k = `${r.ts.slice(0, 10)}|${r.curated_id}`;
    const cur = last.get(k);
    if (!cur || r.ts > cur.ts) last.set(k, r);
  }
  return [...last.values()];
}

export function curatedReport(a: { records: Row[]; selfChecks: Row[]; curated: CuratedFile | null; now: Date; operators?: OperatorMeta[]; shapes?: ShapeMap; criteria?: unknown }) {
  const curatedRows = lastPerDay(a.records.filter((r) => r.kind === "paid" && r.pick === "curated" && !r.dry_run));
  // The latest purchase of each endpoint, measured or not: an older verdict is not shown as this run's.
  const latest = new Map<string, Row>();
  for (const r of curatedRows) {
    const id = String(r.curated_id);
    const cur = latest.get(id);
    if (!cur || r.ts > cur.ts) latest.set(id, r);
  }
  const items = (a.curated?.items ?? []).map((i) => ({
    id: i.id, operator: i.operator_name, operator_key: i.operator, host: i.host, url: i.url, name: i.name, description: i.description, category: i.category,
    price_usd: i.price_usd, network: i.network ?? null, reasons: i.reasons,
    last: latest.has(i.id) ? evidence(latest.get(i.id)!, a.shapes) : null,
  }));
  const counts = zero();
  for (const it of items) if (it.last) counts[(it.last.category ?? "not_measured") as Verdict | "not_measured"]++;

  // Every run, judged with the current criteria only (weeks are compared within one version).
  const byDate = new Map<string, Row[]>();
  for (const r of curatedRows) (byDate.get(r.ts.slice(0, 10)) ?? byDate.set(r.ts.slice(0, 10), []).get(r.ts.slice(0, 10))!).push(r);
  const runs = [...byDate.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([date, rows]) => {
    const c = zero();
    const v1: Record<string, number> = {};
    for (const r of rows) {
      const j = judgeRow(r, a.shapes);
      c[(j.verdict ?? "not_measured") as Verdict | "not_measured"]++;
      if (j.v1_category) v1[j.v1_category] = (v1[j.v1_category] ?? 0) + 1;
    }
    return { date, criteria_version: CRITERIA_VERSION, endpoints: rows.length, counts: c, v1_counts: v1 };
  });
  // Each operator's result per run (runResult over its endpoints that run), oldest first.
  const opRuns = new Map<string, { date: string; verdict: RunResult | null }[]>();
  for (const [date, rows] of [...byDate.entries()].sort(([x], [y]) => x.localeCompare(y))) {
    const per = new Map<string, (Verdict | null)[]>();
    for (const r of rows) (per.get(String(r.operator)) ?? per.set(String(r.operator), []).get(String(r.operator))!).push(judgeRow(r, a.shapes).verdict);
    for (const [op, vs] of per) (opRuns.get(op) ?? opRuns.set(op, []).get(op)!).push({ date, verdict: runResult(vs) });
  }
  const lastRun = [...latest.values()].map((r) => r.ts).sort().at(-1) ?? null;

  // Older purchases (bare GET, before 2026-11-08) whose outcome was "paid, not delivered", re-read.
  const legacy: Record<string, { not_delivered: number; by_category: Partial<Record<Verdict, number>>; rows: { host: string; url: string; http_status: unknown; category: string; category_key: Verdict; reason: string }[] }> = {};
  for (const r of a.records) {
    if (r.kind !== "paid" || r.pick === "curated" || r.skipped || r.dry_run) continue;
    if (outcomeOf(r) !== "not_delivered") continue;
    const d = r.ts.slice(0, 10);
    const c = judgeRow(r, a.shapes);
    if (!c.verdict) continue;
    const g = (legacy[d] ??= { not_delivered: 0, by_category: {}, rows: [] });
    g.not_delivered++;
    g.by_category[c.verdict] = (g.by_category[c.verdict] ?? 0) + 1;
    g.rows.push({ host: r.host, url: String(r.url), http_status: r.http_status ?? null, category: VERDICT_LABEL[c.verdict].ja, category_key: c.verdict, reason: c.reason ?? "" });
  }

  // JIN and OSD: the operator's own sellers, measured by the self-check (not in the curated list).
  const own = new Map<string, Row>();
  for (const r of a.selfChecks) {
    if (r.kind !== "self_check") continue;
    const cur = own.get(r.host);
    if (!cur || r.ts > cur.ts) own.set(r.host, r);
  }
  const ownSellers = [...own.values()].map((r) => {
    const p = { ...((r.paid as Row | undefined) ?? {}), kind: "paid" } as Row;
    const pr = fromSelfCheckRow(r);
    const j = pr ? classify(pr) : null;
    const c = j?.verdict ? { category: j.verdict, reason: j.reason } : null;
    return {
      target: (r.target ?? r.host) as string, host: r.host, date: r.ts.slice(0, 10), url: (p.url ?? null) as string | null,
      category: c ? VERDICT_LABEL[c.category].ja : null, category_key: c?.category ?? null, reason: c?.reason ?? null, criteria_version: CRITERIA_VERSION,
      http_status: (p.http_status ?? null) as number | null, tx: (p.tx ?? null) as string | null, chain: (p.chain ?? null) as string | null,
      response_sha256: (p.response_sha256 ?? null) as string | null, receipt_ok: (p.receipt_ok ?? null) as boolean | null,
    };
  });

  const cur = a.curated;
  // Cards for the top of the page (one per operator, by x402 Endpoint tx), with the header's numbers.
  const cards = operatorCards(items, a.operators ?? [], opRuns);
  return {
    generated_at: a.now.toISOString(),
    last_run: lastRun,
    summary: { operators: cards.length, endpoints: items.length, purchased_on: lastRun ? lastRun.slice(0, 10) : null },
    cards,
    criteria_version: CRITERIA_VERSION,
    criteria: a.criteria ?? null,
    categories: VERDICTS.map((k) => ({
      key: k, stage: k[0], label: VERDICT_LABEL[k].ja, label_en: VERDICT_LABEL[k].en, label_zh: VERDICT_LABEL[k].zh,
      definition: VERDICT_DEFINITION[k].ja, definition_en: VERDICT_DEFINITION[k].en, definition_zh: VERDICT_DEFINITION[k].zh,
      count: counts[k],
    })),
    not_measured: counts.not_measured,
    runs,
    curation: cur
      ? {
          generated_at: cur.generated_at, rules: cur.rules, rules_i18n: { ja: rulesFor("ja"), en: rulesFor("en"), zh: rulesFor("zh") }, sources: cur.sources, candidates: cur.candidates, kept: cur.items.length,
          operators_kept: new Set(cur.items.map((i) => i.operator)).size,
          excluded_by_reason: Object.entries(cur.excluded_counts).map(([k, n]) => ({
            key: k, label: (REASONS as Record<string, string>)[k] ?? k, label_en: (REASONS_EN as Record<string, string>)[k] ?? k, label_zh: (REASONS_ZH as Record<string, string>)[k] ?? k, count: n,
          })),
          excluded_operators: cur.excluded.filter((e) => e.scope === "operator").map((e) => ({ host: e.host, name: e.operator, reason: (REASONS as Record<string, string>)[e.reason] ?? e.reason, reason_key: e.reason, detail: e.detail })),
        }
      : null,
    items,
    legacy_not_delivered: Object.entries(legacy).sort(([x], [y]) => x.localeCompare(y)).map(([date, g]) => ({ date, ...g, by_category: Object.entries(g.by_category).map(([k, n]) => ({ key: k, label: VERDICT_LABEL[k as Verdict].ja, count: n })) })),
    own_sellers: ownSellers,
  };
}
