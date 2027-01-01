import assert from "node:assert/strict";
import { test } from "node:test";
import { runStatus } from "../src/run-status.js";

const recs = [
  { ts: "2026-12-16T03:20:00Z", kind: "free" },
  { ts: "2026-12-14T04:50:00Z", kind: "paid" },
  { ts: "2026-12-21T04:50:00Z", kind: "paid", dry_run: true },
];

test("last success comes from the newest free / non-dry-run paid record", () => {
  const s = runStatus(recs, {});
  assert.equal(s.last_free, "2026-12-16T03:20:00Z");
  assert.equal(s.last_paid, "2026-12-14T04:50:00Z");
  assert.deepEqual(s.failing, []);
});

test("a failure newer than the last success marks the workflow failing; an older one does not", () => {
  const f = {
    "free-probe": { failed_at: "2026-12-17T03:30:00.000Z", run_url: "https://example.invalid/run/1" },
    "paid-probe": { failed_at: "2026-12-10T05:00:00.000Z", run_url: null },
    curate: { failed_at: "2026-12-01T03:00:00.000Z", run_url: null },
  };
  const s = runStatus(recs, f);
  assert.deepEqual(s.failing.sort(), ["curate", "free-probe"]);
  assert.equal(s.failures["free-probe"].run_url, "https://example.invalid/run/1");
});
