// Checks the measurements themselves after each run (see .github/workflows/auto-check.yml).
// Reads log/ and kya/ only. What is wrong goes to status/anomalies.json and to one GitHub issue per kind: counts
// and dates only, never a seller's name or URL. `npm run auto-check -- --urls` lists the URLs locally.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LogRecord } from "./log.js";
import { classifyPaid } from "./outcome.js";

export type AnomalyKind = "free_missing" | "free_402_drop" | "free_timeouts" | "paid_missing" | "arkham_missing" | "paid_refused_twice";
export type Refused = { url: string; reason: string };
export type Anomaly = { kind: AnomalyKind; date: string; count: number; detail: string };

export const BASELINE_RUNS = 7;
export const MAX_402_DROP = 0.2;
export const MAX_TIMEOUT_SHARE = 0.1;
/** The weekly purchase is scheduled on Mondays, 04:41 UTC (paid-weekly.yml). */
const PURCHASE_WEEKDAY = 1;
/** First weekly purchase of the curated endpoints on its schedule. */
const PURCHASES_FROM = "2026-11-09";
/** Arkham lookups run after each weekly purchase (kya-weekly.yml) from this one on. */
const LOOKUPS_FROM = "2026-12-28";

type FreeDay = { date: string; total: number; n402: number; timeouts: number };
type PurchaseDay = { date: string; rows: LogRecord[] };
type Day = { free: FreeDay | null; purchase: PurchaseDay | null };

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => dayOf(new Date(Date.parse(date) + n * 86_400_000));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** One log file, up to `until`. A finished day never changes, so it is read once per process. */
const finished = new Map<string, Day>();
function readDay(dir: string, date: string, until: string): Day {
  const file = resolve(dir, `${date}.jsonl`);
  const whole = until.slice(0, 10) > date;
  const seen = whole ? finished.get(file) : undefined;
  if (seen) return seen;
  const latest = new Map<string, { n402: boolean; timeout: boolean }>(); // a second run on the same day replaces the first
  const rows: LogRecord[] = [];
  let paying = false; // a dry run sends nothing and so writes no paid_attempt, but some of its rows carry no dry_run mark
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    let r: LogRecord;
    try { r = JSON.parse(line); } catch { continue; } // a torn last line
    if (r.ts > until) continue;
    if (r.kind === "free") latest.set(`${r.host} ${r.url}`, { n402: r.status_402 === true, timeout: r.reachable === false && /time_?out/i.test(String(r.error ?? "")) });
    if (r.kind === "paid_attempt" && !r.dry_run) paying = true;
    if (r.kind === "paid" && r.curated_id && !r.dry_run) rows.push(r);
  }
  const all = [...latest.values()];
  const day: Day = {
    free: all.length ? { date, total: all.length, n402: all.filter((r) => r.n402).length, timeouts: all.filter((r) => r.timeout).length } : null,
    purchase: paying && rows.length ? { date, rows } : null,
  };
  if (whole) finished.set(file, day);
  return day;
}

/** Every daily run and weekly purchase recorded up to `asOf`, oldest first. */
function readDays(dir: string, asOf: Date): { free: FreeDay[]; purchases: PurchaseDay[] } {
  if (!existsSync(dir)) return { free: [], purchases: [] };
  const days = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) <= dayOf(asOf)).sort()
    .map((f) => readDay(dir, f.slice(0, 10), asOf.toISOString()));
  return { free: days.flatMap((d) => d.free ?? []), purchases: days.flatMap((d) => d.purchase ?? []) };
}

export type FreeVerdict = FreeDay & { baseline: number | null; dropped: boolean; timedOut: boolean };

/**
 * Each daily run against the median of the 7 runs before it that were not anomalous themselves, so a
 * breakage that lasts does not lower the bar it is measured by.
 */
export function judgeFree(days: FreeDay[]): FreeVerdict[] {
  const normal: number[] = [];
  return days.map((d) => {
    const baseline = normal.length >= BASELINE_RUNS ? median(normal.slice(-BASELINE_RUNS)) : null;
    const dropped = baseline !== null && d.n402 <= baseline * (1 - MAX_402_DROP);
    const timedOut = d.timeouts > d.total * MAX_TIMEOUT_SHARE;
    if (!dropped && !timedOut) normal.push(d.n402);
    return { ...d, baseline, dropped, timedOut };
  });
}

/**
 * Why the seller turned the purchase down before any payment moved; null otherwise. What the Probe
 * itself did not try (over the cap, no known input) is not a refusal.
 */
export function refusal(r: LogRecord): string | null {
  if (typeof r.skipped === "string") return /^HTTP \d+/.test(r.skipped) ? r.skipped : null;
  return classifyPaid(r) === "request_rejected" ? `HTTP ${r.http_status} after the payment was sent, nothing settled` : null;
}

/** URLs refused for the same reason in the last two weekly purchases. For local use: never published. */
export function refusedTwice(dir: string, asOf: Date): { dates: [string, string]; urls: Refused[] } | null {
  const { purchases } = readDays(dir, asOf);
  const [prev, last] = purchases.slice(-2);
  if (!prev || !last) return null;
  const earlier = new Map(prev.rows.map((r) => [r.url, refusal(r)]));
  const urls = last.rows
    .map((r) => ({ url: String(r.url), reason: refusal(r) }))
    .filter((r): r is Refused => r.reason !== null && earlier.get(r.url) === r.reason)
    .sort((a, b) => (a.url < b.url ? -1 : 1));
  return { dates: [prev.date, last.date], urls };
}

/** The last day up to `asOf` on which an Arkham lookup was answered (kya/arkham-*.json). */
export function lastLookup(dir: string, asOf: Date): string | null {
  if (!existsSync(dir)) return null;
  const at = readdirSync(dir)
    .filter((f) => /^arkham-\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .flatMap((f) => (JSON.parse(readFileSync(resolve(dir, f), "utf8")).records as { checked_at: string }[]).map((r) => r.checked_at))
    .filter((t) => t <= asOf.toISOString()).sort().at(-1);
  return at ? at.slice(0, 10) : null;
}

export type Ended = "free" | "paid" | "kya" | null;

/** `ended`: today's scheduled run that has just ended, so its day need not end before it is judged. */
export function findAnomalies(dir: string, asOf: Date, ended: Ended = null, kyaDir = resolve(dir, "../kya")): Anomaly[] {
  const { free, purchases } = readDays(dir, asOf);
  const out: Anomaly[] = [];
  const today = dayOf(asOf);
  const yesterday = addDays(today, -1);

  // The latest day due, and the days before it back to the last record. A gap that ended only with
  // today's run is still told once.
  const recorded = new Set(free.map((d) => d.date));
  let day = ended === "free" ? today : yesterday;
  if (recorded.has(day)) day = addDays(day, -1);
  const missing: string[] = [];
  for (; free[0] && day > free[0].date && !recorded.has(day); day = addDays(day, -1)) missing.unshift(day);
  if (missing.length) {
    const span = missing.length === 1 ? missing[0]! : `${missing[0]}から${missing.at(-1)}まで`;
    out.push({ kind: "free_missing", date: missing.at(-1)!, count: missing.length, detail: `毎日の計測の記録がlog/にない：${span}（${missing.length}日）。` });
  }

  const now = judgeFree(free).at(-1);
  if (now?.dropped) {
    out.push({ kind: "free_402_drop", date: now.date, count: now.n402, detail: `${now.date}に402を返したホストは${now.n402}件で、異常のなかった直近${BASELINE_RUNS}回の中央値${now.baseline}件より${pct(1 - now.n402 / now.baseline!)}少ない。` });
  }
  if (now?.timedOut) {
    out.push({ kind: "free_timeouts", date: now.date, count: now.timeouts, detail: `${now.date}のタイムアウトは${now.total}件のうち${now.timeouts}件（${pct(now.timeouts / now.total)}）。` });
  }

  const lastDue = (from: string) => {
    let d = from;
    while (new Date(d).getUTCDay() !== PURCHASE_WEEKDAY) d = addDays(d, -1);
    return d;
  };
  const due = lastDue(ended === "paid" || ended === "kya" ? today : yesterday);
  const lastPurchase = purchases.at(-1)?.date;
  if (due >= PURCHASES_FROM && !(lastPurchase && lastPurchase >= due)) {
    out.push({ kind: "paid_missing", date: due, count: 1, detail: `${due}に予定していた週次購入の記録がlog/にない（最後の記録は${lastPurchase ?? "なし"}）。` });
  }

  const lookupDue = lastDue(ended === "kya" ? today : yesterday);
  const looked = lastLookup(kyaDir, asOf);
  if (lookupDue >= LOOKUPS_FROM && !(looked && looked >= lookupDue)) {
    out.push({ kind: "arkham_missing", date: lookupDue, count: 1, detail: `${lookupDue}に予定していたArkhamの照会の記録がkya/にない（最後の記録は${looked ?? "なし"}）。` });
  }

  const refused = refusedTwice(dir, asOf);
  if (refused?.urls.length) {
    const [prev, last] = refused.dates;
    out.push({ kind: "paid_refused_twice", date: last, count: refused.urls.length, detail: `${prev}と${last}の週次購入で、${refused.urls.length}件が同じ理由で決済の前に断られた。` });
  }
  return out;
}

// --- GitHub issues: at most one open issue per kind -------------------------------------------------

export const LABEL = "auto-check";
const TITLE: Record<AnomalyKind, string> = {
  free_missing: "毎日の計測：記録がない日がある",
  free_402_drop: "毎日の計測：402の件数が20%以上減った",
  free_timeouts: "毎日の計測：タイムアウトが10%を超えた",
  paid_missing: "週次購入：予定日の記録がない",
  arkham_missing: "Arkhamの照会：予定日の記録がない",
  paid_refused_twice: "Probeの送り方の点検が必要",
};
const marker = (k: AnomalyKind) => `<!-- auto-check:${k} -->`;

export const issueBody = (a: Anomaly): string => [
  marker(a.kind), `<!-- count:${a.count} -->`, a.detail,
  ...(a.kind === "paid_refused_twice" ? ["", "対象は手元で`npm run auto-check -- --urls`を実行すると出る。"] : []),
  "", "直ると自動で閉じる。記録は`status/anomalies.json`にもある。",
].join("\n");

export type Issue = { number: number; body: string | null };
export type Issues = {
  listOpen(): Promise<Issue[]>;
  create(title: string, body: string): Promise<void>;
  update(n: number, body: string): Promise<void>;
  comment(n: number, body: string): Promise<void>;
  close(n: number): Promise<void>;
};

const countIn = (body: string) => Number(/<!-- count:(\d+) -->/.exec(body)?.[1] ?? 0);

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
      const before = countIn(issue.body!);
      await api.update(issue.number, body);
      // Editing a body notifies nobody.
      if (kind === "paid_refused_twice" && a.count > before) await api.comment(issue.number, `${before}件から${a.count}件に増えた（${a.date}）。`);
      did.push(`updated ${kind}`);
    }
  }
  return did;
}
