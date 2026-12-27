// Checks the measurements themselves after each run (see .github/workflows/auto-check.yml).
// Reads log/ only. What is wrong goes to status/anomalies.json and to one GitHub issue per kind.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LogRecord } from "./log.js";
import { classifyPaid } from "./outcome.js";

export type AnomalyKind = "free_402_drop" | "free_timeouts" | "paid_missing" | "paid_refused_twice";
export type Refused = { url: string; reason: string };
export type Anomaly = { kind: AnomalyKind; date: string; detail: string; urls?: Refused[] };

export const BASELINE_RUNS = 7;
export const MAX_402_DROP = 0.2;
export const MAX_TIMEOUT_SHARE = 0.1;
/** The weekly purchase is scheduled on Mondays, 04:41 UTC (paid-weekly.yml). */
const PURCHASE_WEEKDAY = 1;
/** First weekly purchase of the curated endpoints on its schedule. */
const PURCHASES_FROM = "2026-11-09";

type FreeDay = { date: string; total: number; n402: number; timeouts: number };
type PurchaseDay = { date: string; rows: LogRecord[] };

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => dayOf(new Date(Date.parse(date) + n * 86_400_000));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** The latest daily runs and weekly purchases recorded up to `asOf`, newest first. */
export function readDays(dir: string, asOf: Date): { free: FreeDay[]; purchases: PurchaseDay[] } {
  const free: FreeDay[] = [];
  const purchases: PurchaseDay[] = [];
  if (!existsSync(dir)) return { free, purchases };
  const files = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) <= dayOf(asOf)).sort().reverse();
  for (const f of files) {
    if (free.length > BASELINE_RUNS && purchases.length >= 2) break;
    const date = f.slice(0, 10);
    const latest = new Map<string, LogRecord>(); // a second run on the same day replaces the first
    const rows: LogRecord[] = [];
    for (const line of readFileSync(resolve(dir, f), "utf8").split("\n")) {
      if (!line) continue;
      let r: LogRecord;
      try { r = JSON.parse(line); } catch { continue; } // a torn last line
      if (r.ts > asOf.toISOString()) continue;
      if (r.kind === "free") latest.set(`${r.host} ${r.url}`, r);
      if (r.kind === "paid" && r.curated_id && !r.dry_run) rows.push(r);
    }
    if (latest.size) {
      const all = [...latest.values()];
      free.push({
        date, total: all.length, n402: all.filter((r) => r.status_402 === true).length,
        timeouts: all.filter((r) => r.reachable === false && /time_?out/i.test(String(r.error ?? ""))).length,
      });
    }
    if (rows.length) purchases.push({ date, rows });
  }
  return { free, purchases };
}

/**
 * Why the seller turned the purchase down before any payment moved; null otherwise. What the Probe
 * itself did not try (over the cap, no known input) is not a refusal.
 */
export function refusal(r: LogRecord): string | null {
  if (typeof r.skipped === "string") return /^HTTP \d+/.test(r.skipped) ? r.skipped : null;
  return classifyPaid(r) === "request_rejected" ? `HTTP ${r.http_status} after the payment was sent, nothing settled` : null;
}

/** `purchaseEnded`: today's scheduled weekly purchase is over, so its day need not end first. */
export function findAnomalies(dir: string, asOf: Date, purchaseEnded = false): Anomaly[] {
  const { free, purchases } = readDays(dir, asOf);
  const out: Anomaly[] = [];

  const [now, ...before] = free;
  if (now) {
    const base = before.slice(0, BASELINE_RUNS);
    if (base.length === BASELINE_RUNS) {
      const m = median(base.map((d) => d.n402));
      if (now.n402 <= m * (1 - MAX_402_DROP)) {
        out.push({ kind: "free_402_drop", date: now.date, detail: `402を返したホストは${now.n402}件で、直近${BASELINE_RUNS}回の中央値${m}件より${pct(1 - now.n402 / m)}少ない。` });
      }
    }
    if (now.timeouts > now.total * MAX_TIMEOUT_SHARE) {
      out.push({ kind: "free_timeouts", date: now.date, detail: `タイムアウトは${now.total}件のうち${now.timeouts}件（${pct(now.timeouts / now.total)}）。` });
    }
  }

  const today = dayOf(asOf);
  let due = purchaseEnded ? today : addDays(today, -1);
  while (new Date(due).getUTCDay() !== PURCHASE_WEEKDAY) due = addDays(due, -1);
  if (due >= PURCHASES_FROM && !(purchases[0] && purchases[0].date >= due)) {
    out.push({ kind: "paid_missing", date: due, detail: `${due}に予定していた週次購入の記録がlog/にない（最後の記録は${purchases[0]?.date ?? "なし"}）。` });
  }

  const [last, prev] = purchases;
  if (last && prev) {
    const earlier = new Map(prev.rows.map((r) => [r.url, refusal(r)]));
    const urls = last.rows
      .map((r) => ({ url: String(r.url), reason: refusal(r) }))
      .filter((r): r is Refused => r.reason !== null && earlier.get(r.url) === r.reason)
      .sort((a, b) => (a.url < b.url ? -1 : 1));
    if (urls.length) out.push({ kind: "paid_refused_twice", date: last.date, detail: `${prev.date}と${last.date}の週次購入で、${urls.length}件が同じ理由で決済の前に断られた。`, urls });
  }
  return out;
}

// --- GitHub issues: at most one open issue per kind -------------------------------------------------

export const LABEL = "auto-check";
const TITLE: Record<AnomalyKind, string> = {
  free_402_drop: "毎日の計測：402の件数が20%以上減った",
  free_timeouts: "毎日の計測：タイムアウトが10%を超えた",
  paid_missing: "週次購入：予定日の記録がない",
  paid_refused_twice: "週次購入：同じ理由で2週続けて決済の前に断られた",
};
const marker = (k: AnomalyKind) => `<!-- auto-check:${k} -->`;
const code = (s: string) => "`" + s.replace(/[`\r\n]/g, " ") + "`";

export function issueBody(a: Anomaly): string {
  const list = a.urls?.map((u) => `- ${code(u.url)}：${code(u.reason)}`) ?? [];
  return [marker(a.kind), a.detail, ...(list.length ? ["Probeの送り方が原因のこともある。", "", ...list] : []), "", "直ると自動で閉じる。記録は`status/anomalies.json`にもある。"].join("\n");
}

export type Issue = { number: number; body: string | null };
export type Issues = {
  listOpen(): Promise<Issue[]>;
  create(title: string, body: string): Promise<void>;
  update(n: number, body: string): Promise<void>;
  comment(n: number, body: string): Promise<void>;
  close(n: number): Promise<void>;
};

const urlsIn = (body: string) => new Set([...body.matchAll(/^- (`[^`]+`)：/gm)].map((m) => m[1]!));

/** Opens, updates or closes issues so that they match what was found. Returns what it did. */
export async function syncIssues(found: Anomaly[], api: Issues): Promise<string[]> {
  const open = await api.listOpen();
  const did: string[] = [];
  for (const kind of Object.keys(TITLE) as AnomalyKind[]) {
    const mine = open.filter((i) => i.body?.includes(marker(kind)));
    const a = found.find((x) => x.kind === kind);
    if (!a) {
      for (const i of mine) {
        await api.comment(i.number, "今回の点検では出なくなったので閉じる。");
        await api.close(i.number);
        did.push(`closed ${kind}`);
      }
      continue;
    }
    const body = issueBody(a);
    const [issue] = mine;
    if (!issue) {
      await api.create(TITLE[kind], body);
      did.push(`opened ${kind}`);
    } else if (issue.body !== body) {
      const known = urlsIn(issue.body!);
      await api.update(issue.number, body);
      const added = [...urlsIn(body)].filter((u) => !known.has(u)); // editing a body notifies nobody
      if (added.length) await api.comment(issue.number, ["新しく加わったURL：", "", ...added.map((u) => `- ${u}`)].join("\n"));
      did.push(`updated ${kind}`);
    }
  }
  return did;
}
