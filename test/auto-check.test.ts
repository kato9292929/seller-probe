import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { findAnomalies, issueBody, refusal, syncIssues, type Anomaly, type Issue, type Issues } from "../src/auto-check.js";
import { ROOT } from "../src/config.js";

// The real records: these rows are never rewritten.
const LOG = resolve(ROOT, "log");
const at = (ts: string, ended = false) => findAnomalies(LOG, new Date(ts), ended);
const kinds = (a: Anomaly[]) => a.map((x) => x.kind);

test("2026-12-23: the daily run where timeouts jumped is found, the day before is not", () => {
  assert.ok(!kinds(at("2026-12-22T23:59:59Z")).some((k) => k.startsWith("free_")));
  const a = at("2026-12-23T23:59:59Z").find((x) => x.kind === "free_timeouts");
  assert.equal(a?.date, "2026-12-23");
});

test("2026-12-24: the 402 count fell too", () => {
  const a = at("2026-12-24T23:59:59Z");
  assert.ok(kinds(a).includes("free_402_drop") && kinds(a).includes("free_timeouts"));
});

test("2026-12-21: the weekly purchase left no record", () => {
  const missing = (ts: string, ended?: boolean) => at(ts, ended).find((x) => x.kind === "paid_missing")?.date;
  assert.equal(missing("2026-12-21T12:21:00Z"), undefined, "the day is not over");
  assert.equal(missing("2026-12-21T12:22:00Z", true), "2026-12-21", "the run ended without a record");
  assert.equal(missing("2026-12-22T11:00:00Z"), "2026-12-21");
  assert.equal(missing("2026-12-15T11:00:00Z"), undefined, "2026-12-14 was recorded");
});

test("BlockRun's 400 in two weekly purchases in a row is found; what the Probe did not try is not", () => {
  const a = at("2026-12-14T23:59:59Z").find((x) => x.kind === "paid_refused_twice");
  const blockrun = a!.urls!.filter((u) => u.url.includes("blockrun.ai"));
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
  const a = (date: string): Anomaly => ({ kind: "free_timeouts", date, detail: date });
  assert.deepEqual(await syncIssues([a("2026-12-23")], api), ["opened free_timeouts"]);
  assert.deepEqual(await syncIssues([a("2026-12-23")], api), []);
  assert.deepEqual(await syncIssues([a("2026-12-24")], api), ["updated free_timeouts"]);
  assert.equal(issues.length, 1);
  assert.deepEqual(await syncIssues([], api), ["closed free_timeouts"]);
  assert.equal(issues[0]!.open, false);
  await syncIssues([a("2027-01-02")], api);
  assert.equal(issues.length, 2);
});

test("refused URLs share one issue, and only a newly refused URL is commented", async () => {
  const { issues, api } = fakeIssues();
  const a = (...urls: string[]): Anomaly => ({ kind: "paid_refused_twice", date: "d", detail: "x", urls: urls.map((url) => ({ url, reason: "HTTP 400 on POST, not 402" })) });
  await syncIssues([a("https://a.example/1", "https://a.example/2")], api);
  await syncIssues([a("https://a.example/1")], api);
  assert.equal(issues[0]!.comments.length, 0);
  await syncIssues([a("https://a.example/1", "https://a.example/3")], api);
  assert.equal(issues.length, 1);
  assert.equal(issues[0]!.comments.length, 1);
  assert.match(issues[0]!.comments[0]!, /a\.example\/3/);
  assert.doesNotMatch(issues[0]!.comments[0]!, /a\.example\/1/);
  assert.match(issueBody(a("https://a.example/`x")), /`https:\/\/a\.example\/ x`/);
});
