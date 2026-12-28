import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { findAnomalies, issueBody, judgeFree, refusal, refusedTwice, syncIssues, type Anomaly, type Issue, type Issues } from "../src/auto-check.js";
import { ROOT } from "../src/config.js";

// The real records: these rows are never rewritten.
const LOG = resolve(ROOT, "log");
const at = (ts: string, ended: "free" | "paid" | null = null) => findAnomalies(LOG, new Date(ts), ended);
const kinds = (a: Anomaly[]) => a.map((x) => x.kind);

test("2026-12-23: the daily run where timeouts jumped is found, the day before is not", () => {
  const before = kinds(at("2026-12-22T23:59:59Z"));
  assert.ok(!before.includes("free_timeouts") && !before.includes("free_402_drop"));
  const a = at("2026-12-23T23:59:59Z").find((x) => x.kind === "free_timeouts");
  assert.equal(a?.date, "2026-12-23");
});

test("2026-12-24: the 402 count fell too", () => {
  const a = at("2026-12-24T23:59:59Z");
  assert.ok(kinds(a).includes("free_402_drop") && kinds(a).includes("free_timeouts"));
});

test("a day without a daily record is found: cancelled (2026-12-27), failed (12-17 to 12-21), never started (12-02)", () => {
  const gap = (ts: string, ended: "free" | null = null) => {
    const a = at(ts, ended).find((x) => x.kind === "free_missing");
    return a && [a.date, a.count];
  };
  assert.equal(gap("2026-12-19T03:00:00Z")?.[0], "2026-12-18", "today is not over");
  assert.deepEqual(gap("2026-12-17T09:49:00Z", "free"), ["2026-12-17", 1], "the run ended without a record");
  assert.deepEqual(gap("2026-12-22T10:37:00Z", "free"), ["2026-12-21", 5], "told once more by the run that ended the gap");
  assert.equal(gap("2026-12-23T11:21:00Z", "free"), undefined);
  assert.deepEqual(gap("2026-12-03T23:00:00Z", "free"), ["2026-12-02", 1]);
  assert.deepEqual(gap("2026-12-27T15:46:00Z", "free"), ["2026-12-27", 1]);
});

test("anomalous days stay out of the median, however long the breakage lasts", () => {
  const day = (i: number, n402: number, timeouts = 0) => ({ date: String(i), total: 1000, n402, timeouts });
  const days = [...Array.from({ length: 7 }, (_, i) => day(i, 500)), ...Array.from({ length: 30 }, (_, i) => day(7 + i, 100)), day(37, 480), day(38, 490, 200), day(39, 470)];
  const v = judgeFree(days);
  assert.ok(v.slice(7, 37).every((d) => d.dropped && d.baseline === 500));
  assert.deepEqual(v.slice(37).map((d) => [d.dropped, d.timedOut, d.baseline]), [[false, false, 500], [false, true, 500], [false, false, 500]]);
});

test("2026-12-21: the weekly purchase left no record", () => {
  const missing = (ts: string, ended: "paid" | null = null) => at(ts, ended).find((x) => x.kind === "paid_missing")?.date;
  assert.equal(missing("2026-12-21T12:21:00Z"), undefined, "the day is not over");
  assert.equal(missing("2026-12-21T12:22:00Z", "paid"), "2026-12-21", "the run ended without a record");
  assert.equal(missing("2026-12-22T11:00:00Z"), "2026-12-21");
  assert.equal(missing("2026-12-15T11:00:00Z"), undefined, "2026-12-14 was recorded");
});

test("2026-12-28: a manual dry run is not the weekly purchase", () => {
  const a = at("2026-12-28T19:46:40Z", "paid");
  assert.equal(a.find((x) => x.kind === "paid_missing")?.date, "2026-12-28");
  assert.equal(a.find((x) => x.kind === "paid_refused_twice")?.date, "2026-12-14", "still the last two purchases");
});

test("Arkham lookups: missing after a scheduled purchase is found, and a recorded lookup clears it", () => {
  const dir = mkdtempSync(join(tmpdir(), "kya-"));
  const missing = (ts: string, ended: "paid" | "kya" | null = null) => findAnomalies(LOG, new Date(ts), ended, dir).find((x) => x.kind === "arkham_missing")?.date;
  assert.equal(missing("2026-12-27T23:00:00Z"), undefined, "before the first run");
  assert.equal(missing("2026-12-28T18:00:00Z", "paid"), undefined, "the lookups start after the purchase ends");
  assert.equal(missing("2026-12-28T19:00:00Z", "kya"), "2026-12-28", "the run ended without a lookup");
  assert.equal(missing("2026-12-29T11:00:00Z"), "2026-12-28");
  writeFileSync(join(dir, "arkham-2026-12-28.json"), JSON.stringify({ records: [] }));
  assert.equal(missing("2026-12-29T11:00:00Z"), "2026-12-28", "a file without an answer is not a lookup");
  writeFileSync(join(dir, "arkham-2026-12-28.json"), JSON.stringify({ records: [{ address: "0xabc", operator: "Example Co", checked_at: "2026-12-28T19:00:00.000Z" }] }));
  assert.equal(missing("2026-12-28T19:10:00Z", "kya"), undefined);
  assert.equal(missing("2027-01-04T20:00:00Z", "kya"), "2027-01-04");
  assert.doesNotMatch(JSON.stringify(findAnomalies(LOG, new Date("2027-01-04T20:00:00Z"), "kya", dir)), /0xabc|Example Co/);
});

test("BlockRun's 400 in two weekly purchases in a row is found; what the Probe did not try is not", () => {
  const asOf = new Date("2026-12-14T23:59:59Z");
  const { urls } = refusedTwice(LOG, asOf)!;
  assert.equal(findAnomalies(LOG, asOf).find((x) => x.kind === "paid_refused_twice")?.count, urls.length);
  const blockrun = urls.filter((u) => u.url.includes("blockrun.ai"));
  assert.deepEqual(blockrun, [
    "https://blockrun.ai/api/v1/images/generations",
    "https://sol.blockrun.ai/api/v1/chat/completions",
    "https://sol.blockrun.ai/api/v1/images/generations",
  ].map((url) => ({ url, reason: "HTTP 400 on POST, not 402" })));
  const row = { ts: "", kind: "paid" as const, host: "h" };
  assert.equal(refusal({ ...row, skipped: "not paid: amount 150000 > per-call cap 50000" }), null);
  assert.equal(refusal({ ...row, skipped: "no_usage: 402: no definition" }), null);
  assert.equal(refusal({ ...row, http_status: 200, tx: "0x1", response_bytes: 9 }), null);
});

function fakeIssues() {
  const issues: (Issue & { open: boolean; comments: string[] })[] = [];
  const get = (n: number) => issues.find((i) => i.number === n)!;
  const api: Issues = {
    listOpen: async () => issues.filter((i) => i.open),
    create: async (_t, body) => void issues.push({ number: issues.length + 1, body, open: true, comments: [] }),
    update: async (n, body) => void (get(n).body = body),
    comment: async (n, body) => void get(n).comments.push(body),
    close: async (n) => void (get(n).open = false),
  };
  return { issues, api };
}

test("one open issue per kind: updated while it lasts, closed when gone, opened again when it returns", async () => {
  const { issues, api } = fakeIssues();
  const a = (date: string): Anomaly => ({ kind: "free_timeouts", date, count: 1, detail: date });
  assert.deepEqual(await syncIssues([a("2026-12-23")], api), ["opened free_timeouts"]);
  assert.deepEqual(await syncIssues([a("2026-12-23")], api), []);
  assert.deepEqual(await syncIssues([a("2026-12-24")], api), ["updated free_timeouts"]);
  assert.equal(issues.length, 1);
  assert.deepEqual(await syncIssues([], api), ["closed free_timeouts"]);
  assert.equal(issues[0]!.open, false);
  await syncIssues([a("2027-01-02")], api);
  assert.equal(issues.length, 2);
});

test("the refused-purchase issue is commented only when the count grows", async () => {
  const { issues, api } = fakeIssues();
  const a = (count: number): Anomaly => ({ kind: "paid_refused_twice", date: "d", count, detail: `${count}` });
  for (const n of [2, 1, 3]) await syncIssues([a(n)], api);
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0]!.comments, ["1件から3件に増えた（d）。"]);
});

test("nothing published names a seller: no URL or host from the records", () => {
  for (const ts of ["2026-11-30T23:59:59Z", "2026-12-14T23:59:59Z", "2026-12-26T23:59:59Z"]) {
    const found = at(ts);
    assert.ok(found.length);
    const text = JSON.stringify(found) + found.map(issueBody).join();
    assert.doesNotMatch(text, /https?:|[a-z0-9-]+\.(ai|com|dev|io|net|xyz|app|network|org)\b/i);
  }
});
