// What the MCP server and /api/v1/check read (dist/data/mcp-index.json): one row per kept endpoint
// with its latest verdict, the badge over its last three runs, the evidence and the input the Probe
// sent; the hosts and URLs the curation left out, with the rule; the selection rules. Nothing new is
// measured here: it is the same purchase log, judgeRow() and curated list the page is built from.
import type { CuratedFile } from "./curated/curate.js";
import { REASONS_EN, rulesFor } from "./curated/curate.js";
import { judgeRow, lastPerDay } from "./curated/publish.js";
import { CRITERIA_VERSION, type ShapeMap, type Verdict, badgeFromRuns, fromProbeRow } from "./verdict.js";
import type { KyaIndex } from "./kya/core.js";

type Row = Record<string, any> & { ts: string; kind: string; host: string };

/** Host as /scores/:host keys it: lowercase, no port, no leading www. */
export const normHost = (h: string) => h.toLowerCase().replace(/:\d+$/, "").replace(/^www\./, "");
/** Path without a trailing slash (the root stays "/"); query and fragment are not part of it. */
export const normPath = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p) || "/";

const SECRET_NAME = /(api[-_]?key|apikey|token|secret|passw(or)?d|auth|signature|private|session|cookie|bearer|credential)/i;
const SECRET_VALUE = /^(sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{8,}|^eyJ[A-Za-z0-9_-]{10,}\.|^0x[0-9a-fA-F]{64}$/;
const redactValue = (name: string, v: unknown): unknown => (SECRET_NAME.test(name) || (typeof v === "string" && SECRET_VALUE.test(v)) ? "[redacted]" : v);
function redact(v: unknown, name = ""): unknown {
  if (Array.isArray(v)) return v.map((x) => redact(x, name));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x, k)]));
  return redactValue(name, v);
}

/** The request the Probe sent, with anything that looks like a credential replaced. Never a payment header. */
export function sentInput(req: any) {
  if (!req) return null;
  let url = String(req.url ?? "");
  try {
    const u = new URL(url);
    for (const [k, v] of [...u.searchParams]) if (redactValue(k, v) !== v) u.searchParams.set(k, "[redacted]");
    url = u.toString();
  } catch {}
  return {
    method: req.method ?? "GET", url,
    query: redact(req.query ?? {}), body: redact(req.body ?? null),
    values: (req.values ?? []).map((x: any) => ({ in: x.in, name: x.name, value: redactValue(String(x.name ?? ""), x.value), from: x.from })),
    source: req.source ?? null, source_detail: req.source_detail ?? null,
  };
}

const atomicToUsd = (a: string | null | undefined) => (a && /^\d+$/.test(a) ? Number(a) / 1e6 : null);
export const explorerUrl = (chain: string | null, network: string | null, tx: string | null) => {
  if (!tx) return null;
  const c = `${chain ?? ""} ${network ?? ""}`;
  if (/solana/i.test(c)) return `https://solscan.io/tx/${tx}`;
  if (/polygon|eip155:137\b/i.test(c)) return `https://polygonscan.com/tx/${tx}`;
  if (/base|eip155:8453\b/i.test(c)) return `https://basescan.org/tx/${tx}`;
  return null;
};
export const networkName = (n: string | null) => (n == null ? null : /^solana/i.test(n) ? "solana" : /8453$|^base$/i.test(n) ? "base" : /137$|polygon/i.test(n) ? "polygon" : n);

export type IndexEndpoint = ReturnType<typeof endpointRow>;

function endpointRow(i: CuratedFile["items"][number], rows: Row[], shapes?: ShapeMap) {
  // One verdict per run date, oldest first, counted as /purchases counts them. The latest run stands
  // even when it measured nothing; earlier verdicts stay in the history.
  const runs = lastPerDay(rows).sort((a, b) => a.ts.localeCompare(b.ts)).map((row) => ({ ts: row.ts, row, v: judgeRow(row, shapes).verdict }));
  const last = runs.at(-1) ?? null;
  const lastMeasured = runs.filter((x) => x.v).at(-1) ?? null;
  // Like the cards on /purchases, no badge while the latest run is not measured.
  const b = last && !last.v ? { badge: null, runs: 0 } : badgeFromRuns(runs.map((x) => x.v));
  const u = new URL(i.url);
  const r = last?.row;
  const j = r ? judgeRow(r, shapes) : null;
  const pr = r ? fromProbeRow(r, shapes) : null;
  const sc = pr?.shape_check ?? null;
  const method = String(r?.request?.method ?? (i.bazaar?.input as any)?.method ?? "GET").toUpperCase();
  return {
    id: i.id, url: i.url, host: normHost(u.host), path: normPath(u.pathname), method,
    seller: i.operator_name, name: i.name, price_usd: i.price_usd, network: networkName(i.network ?? r?.network ?? null),
    badge: b.badge, badge_runs: b.runs,
    history: runs.map((x) => ({ date: x.ts.slice(0, 10), verdict: x.v })),
    latest: last && r
      ? {
          verdict: j!.verdict, date: last.ts.slice(0, 10), reason: j!.reason, criteria_version: j!.criteria_version,
          evidence: {
            amount_usd: atomicToUsd(r.amount), amount_atomic: r.amount ?? null, network: networkName(r.network ?? null), chain: r.chain ?? null,
            tx: r.tx ?? null, explorer_url: explorerUrl(r.chain ?? null, r.network ?? null, r.tx ?? null),
            chain_check: pr?.transfer ? { transfer_confirmed: pr.transfer.confirmed, how: pr.transfer.how } : { transfer_confirmed: r.onchain_ok ?? null, how: null },
            http_status: r.http_status ?? null, content_type: r.response_content_type ?? null, response_sha256: r.response_sha256 ?? null,
            shape_check: sc ? { published: sc.published, source: sc.source, checked: sc.checked, problems: sc.problems } : null,
          },
          sent_input: sentInput(r.request),
          request_tried: (r.request_tried as string[] | undefined) ?? null,
        }
      : null,
    published: {
      bazaar_input: !!(i.bazaar?.input || i.bazaar?.inputSchema),
      bazaar_output: !!(i.bazaar?.output || i.bazaar?.outputSchema),
      shape_known: (lastMeasured && fromProbeRow(lastMeasured.row, shapes)?.shape_check?.published === true) || !!shapes?.get(i.url) || !!(i.bazaar?.outputSchema),
    },
  };
}

export function mcpIndex(a: { records: Row[]; curated: CuratedFile | null; shapes?: ShapeMap; now: Date; criteria?: unknown; kya?: KyaIndex | null }) {
  const rows = a.records.filter((r) => r.kind === "paid" && r.pick === "curated" && !r.dry_run);
  const byId = new Map<string, Row[]>();
  for (const r of rows) (byId.get(String(r.curated_id)) ?? byId.set(String(r.curated_id), []).get(String(r.curated_id))!).push(r);
  const cur = a.curated;
  const endpoints = (cur?.items ?? []).map((i) => endpointRow(i, byId.get(i.id) ?? [], a.shapes));
  const excluded: Record<string, { scope: string; url: string | null; reason: string; reason_label: string; detail: string | null }[]> = {};
  for (const e of (cur?.excluded ?? []) as any[]) {
    if (!e.host) continue;
    (excluded[normHost(e.host)] ??= []).push({
      scope: e.scope, url: e.url ?? null, reason: e.reason, reason_label: (REASONS_EN as Record<string, string>)[e.reason] ?? e.reason, detail: e.detail ?? null,
    });
  }
  return {
    generated_at: a.now.toISOString(),
    criteria_version: CRITERIA_VERSION,
    criteria: a.criteria ?? null,
    curation: cur ? { generated_at: cur.generated_at, rules: { ja: rulesFor("ja"), en: rulesFor("en"), zh: rulesFor("zh") } } : null,
    endpoints,
    excluded,
    kya: a.kya ?? null,
  };
}
