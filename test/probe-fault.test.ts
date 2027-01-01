import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveHost } from "../src/dns.js";
import { probeFree } from "../src/probe-free.js";
import { isProbeTimeout } from "../src/probe-fault.js";
import { scoreHosts, type Weights } from "../src/score.js";

const w: Weights = JSON.parse(readFileSync(new URL("../config/weights.json", import.meta.url), "utf8"));
const now = new Date("2026-12-28T00:00:00Z");
const good = { kind: "free", reachable: true, status_402: true, fields_valid: true, asset_known: true, payto_stable: true, latency_402_ms: 500 };
const down = { kind: "free", reachable: false, status_402: false, fields_valid: false, asset_known: false, payto_stable: null, latency_402_ms: null, error: "timeout" };
const row = (ts: string, r: object, host = "a") => ({ ts, host, ...r }) as any;

test("timeouts of the DNS backlog are left out; earlier ones, other errors and rows after the fix count", () => {
  assert.equal(isProbeTimeout(row("2026-12-24T12:00:00Z", down)), true);
  assert.equal(isProbeTimeout(row("2026-12-24T12:00:00Z", { ...down, error: "fetch failed (UND_ERR_CONNECT_TIMEOUT)" })), true);
  assert.equal(isProbeTimeout(row("2026-12-22T10:20:00Z", down)), false);
  assert.equal(isProbeTimeout(row("2026-12-24T12:00:00Z", { ...down, error: "fetch failed (ENOTFOUND)" })), false);
  assert.equal(isProbeTimeout(row("2026-12-29T12:00:00Z", { ...down, dns_ms: 12 })), false);
});

test("score: a seller that only timed out on the Probe's side keeps its score; one never measured gets none", () => {
  const out = scoreHosts([row("2026-12-22T10:00:00Z", good), row("2026-12-24T12:00:00Z", down), row("2026-12-26T12:00:00Z", down, "new")], w, now);
  assert.equal(out.length, 1);
  assert.equal(out[0].score, 100);
  assert.equal(out[0].n_free, 1);
  assert.equal(out[0].last_free_at, "2026-12-22T10:00:00Z");
});

test("a name that does not resolve is recorded with the resolver's code and never requested", async () => {
  const fail = async () => { throw Object.assign(new Error("x"), { code: "ESERVFAIL" }); };
  const res = await resolveHost("gone.example", { resolve4: fail, resolve6: fail } as any, 0);
  assert.deepEqual([res.ok, res.code], [false, "ESERVFAIL"]);
  const real = globalThis.fetch;
  let called = 0;
  globalThis.fetch = (async () => { called++; return new Response(); }) as any;
  try {
    const r = await probeFree({ host: "gone.example", url: "https://gone.example/", endpoint_id: "x", price_usd: 0, networks: [] } as any, () => null, async () => ({ ok: false, code: "ESERVFAIL", ms: 7 }));
    assert.equal(called, 0);
    assert.deepEqual([r.reachable, r.error, r.dns_ms], [false, "dns failed (ESERVFAIL)", 7]);
  } finally {
    globalThis.fetch = real;
  }
});

test("a name with only an AAAA record resolves", async () => {
  const res = await resolveHost("v6.example", { resolve4: async () => { throw Object.assign(new Error("x"), { code: "ENODATA" }); }, resolve6: async () => ["::1"] } as any, 0);
  assert.equal(res.ok, true);
});

test("a name that only points at the discard address does not resolve; a missing name is not asked for AAAA", async () => {
  const code = (c: string) => async () => { throw Object.assign(new Error("x"), { code: c }); };
  const gone = await resolveHost("gone.workers.dev", { resolve4: code("ETIMEOUT"), resolve6: async () => ["100::"] } as any);
  assert.deepEqual([gone.ok, gone.code], [false, "DISCARD_ADDRESS"]);
  let asked6 = false;
  const none = await resolveHost("none.example", { resolve4: code("ENOTFOUND"), resolve6: async () => { asked6 = true; return []; } } as any);
  assert.deepEqual([none.code, asked6], ["ENOTFOUND", false]);
});

test("a name that fails without a settled answer is asked once more", async () => {
  let n = 0;
  const flaky = { resolve4: async () => { if (n++ === 0) throw Object.assign(new Error("x"), { code: "ETIMEOUT" }); return ["192.0.2.1"]; }, resolve6: async () => { throw Object.assign(new Error("x"), { code: "ETIMEOUT" }); } };
  const res = await resolveHost("seller.example", flaky as any, 0);
  assert.deepEqual([res.ok, n], [true, 2]);
});
