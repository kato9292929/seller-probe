import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { spentFrom } from "../src/budget.js";
import { ZERO_ADDRESS, purchasePayTos } from "../src/kya/core.js";
import { ArkhamBuyer } from "../src/kya/arkham.js";
import { ArkhamFile } from "../src/kya/arkham-file.js";
import {
  ARKHAM_RESERVE, BASE, MAX_LINK_FANOUT, SOLANA, arkhamQueue, arkhamRunCap, arkhamSpendable, buildClusters, buildPayToIndex, hashAddr, keyOf, kyaIndex, normNetwork, parseArkham,
  sdnAddresses, sdnEvm, sdnSolana, summarizeDeposits, type ArkhamRecord, type DepositSummary, type PayToIndex,
} from "../src/kya/core.js";
import { checkBeforePaying, kyaView } from "../src/mcp.js";

const NOW = new Date("2026-12-24T12:00:00Z");
const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/kya/${n}`, import.meta.url), "utf8"));
const A = (n: number) => "0x" + n.toString(16).padStart(40, "0");

test("2-1 index: recorded free rows → one entry per payTo, networks normalized, hosts grouped", () => {
  const rows = fx("free-rows.json");
  const idx = buildPayToIndex(rows, NOW, 7);
  const distinct = new Set(rows.map((r: any) => `${normNetwork(r.network)}|${normNetwork(r.network) === BASE ? r.pay_to.toLowerCase() : r.pay_to}`));
  assert.equal(idx.entries.length, distinct.size);
  for (const e of idx.entries) {
    assert.ok(e.network === BASE || e.network === SOLANA);
    assert.equal(e.n_hosts, e.hosts.length);
    if (e.network === BASE) assert.equal(e.pay_to, e.pay_to.toLowerCase());
  }
  // The latest observation per host wins.
  const two = buildPayToIndex([
    { kind: "free", host: "h", ts: "2026-12-20T00:00:00Z", network: "base", pay_to: A(1) },
    { kind: "free", host: "h", ts: "2026-12-23T00:00:00Z", network: "eip155:8453", pay_to: A(2) },
    { kind: "free", host: "g", ts: "2026-12-23T00:00:00Z", network: "eip155:8453", pay_to: A(2) },
  ], NOW, 7);
  assert.deepEqual(two.entries.map((e) => [e.pay_to, e.hosts]), [[A(2), ["g", "h"]]]);
});

test("2-2 deposits: counts, amount, circular senders removed, no raw address in the output", () => {
  const me = A(100);
  const s = summarizeDeposits(BASE, me, [
    { from: A(1), to: me, amount: 10_000n, ts: 5 },
    { from: A(2), to: me, amount: 20_000n, ts: 3 },
    { from: A(2), to: me, amount: 5_000n, ts: 9 },
    { from: me, to: A(2), amount: 1_000n, ts: 10 }, // A(2) received from the payTo: circular
    { from: me, to: A(9), amount: 30_000n, ts: 11 },
  ]);
  const { raw, ...out } = s;
  assert.equal(out.deposits_30d, 3);
  assert.equal(out.amount_30d_usdc, 0.035);
  assert.equal(out.senders_30d, 2);
  assert.equal(out.independent_senders_30d, 1);
  assert.equal(out.earliest_sender, hashAddr(A(2)));
  assert.deepEqual(out.destinations, [hashAddr(A(2)), hashAddr(A(9))].sort());
  const text = JSON.stringify(out);
  for (const a of [A(1), A(2), A(9)]) assert.ok(!text.includes(a.slice(2)), "raw address leaked");
  assert.equal(raw.earliest, A(2));
});

test("2-4 sanctions: OFAC SDN digital currency addresses parsed per chain", () => {
  const csv = `36,"X","entity",,,,,,,,,"Digital Currency Address - ETH 0x098B716B8Aaf21512996dC57EB0615e2383E2f96; Digital Currency Address - SOL 9mY1Qw4cAeWJZbUzS8y4Bkz7r4P1kN9cZ2n1V5wS8xYy; Digital Currency Address - XBT 1abc"`;
  const sdn = sdnAddresses(csv);
  assert.ok(sdnEvm(sdn).has("0x098b716b8aaf21512996dc57eb0615e2383e2f96"));
  assert.ok(sdnSolana(sdn).has("9mY1Qw4cAeWJZbUzS8y4Bkz7r4P1kN9cZ2n1V5wS8xYy"));
  assert.equal(sdnEvm(sdn).size, 1);
});

test("2-3 Arkham: business label kept, person label withheld, queue by deposits, 90-day refresh, caps", () => {
  assert.deepEqual(parseArkham({ arkhamEntity: { name: "Coinbase", id: "coinbase", type: "cex" } }), { labeled: true, operator: "Coinbase", entity_id: "coinbase", entity_type: "cex", label_kind: "entity" });
  assert.equal(parseArkham({ arkhamEntity: { name: "Some Person", id: "p", type: "individual" } }).operator, null);
  assert.equal(parseArkham({ address: A(1) }).labeled, false);
  const d = (p: string, amount: number, n = 1) => ({ network: BASE, pay_to: p, deposits_30d: n, amount_30d_usdc: amount, senders_30d: n, independent_senders_30d: n, destinations: [], earliest_sender: null, truncated: false }) as DepositSummary;
  const q = arkhamQueue([d(A(1), 5), d(A(2), 50), d(A(3), 0, 0), d(A(4), 9)], [
    { address: A(4), network: BASE, role: "pay_to", checked_at: "2026-12-01T00:00:00Z", labeled: false, operator: null, entity_id: null, entity_type: null, label_kind: "none" },
    { address: A(1), network: BASE, role: "pay_to", checked_at: "2026-08-01T00:00:00Z", labeled: false, operator: null, entity_id: null, entity_type: null, label_kind: "none" },
  ], NOW);
  assert.deepEqual(q.map((x) => x.pay_to), [A(2), A(1)]); // A(3): no deposits; A(4): checked 23 days ago
  // A truncated payTo goes first, even with a small (or no) counted amount.
  const t = { ...d(A(5), 0.4), truncated: true };
  const t0 = { ...d(A(6), 0, 0), truncated: true };
  assert.deepEqual(arkhamQueue([d(A(2), 50), t, t0], [], NOW).map((x) => x.pay_to), [A(5), A(6), A(2)]);
  assert.equal(arkhamRunCap(true), 20_000_000n);
  assert.equal(arkhamRunCap(false), 5_000_000n);
});

function quoteFetcher(amount = "200000", body = { arkhamEntity: { name: "Example Exchange", id: "ex", type: "cex" } }) {
  const f = fx("arkham-402.json");
  const pr = JSON.parse(Buffer.from(f.payment_required, "base64").toString());
  for (const a of pr.accepts) a.amount = amount;
  const header = Buffer.from(JSON.stringify(pr)).toString("base64");
  const calls: string[] = [];
  const fetcher = (async (_u: string, init: any) => {
    const paid = Object.keys(init.headers).some((h) => /payment-signature|x-payment/i.test(h));
    calls.push(paid ? "paid" : "quote");
    if (!paid) return new Response("{}", { status: 402, headers: { "payment-required": header } });
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}
const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const; // test key, no funds

test("2-3 Arkham buyer: pays the recorded $0.20 quote, writes the attempt first, stops at the run cap", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kya-"));
  const file = join(dir, "attempts.jsonl");
  const { fetcher, calls } = quoteFetcher();
  const buyer = new ArkhamBuyer(KEY, 400_000n, 0n, file, () => NOW, fetcher);
  const r = await buyer.lookup(A(1), BASE);
  assert.equal(r?.operator, "Example Exchange");
  assert.deepEqual(calls, ["quote", "paid"]);
  const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].kind, "kya_attempt");
  assert.equal(lines[0].amount, "200000");
  assert.ok(!readFileSync(file, "utf8").match(/signature|authorization/i), "no signed payment in the attempts file");
  assert.ok(await buyer.lookup(A(2), BASE));
  assert.equal(await buyer.lookup(A(3), BASE), null); // $0.40 run cap reached: nothing more is signed
  assert.equal(calls.length, 4);
  // Attempts count toward the Probe's 7-day budget.
  assert.equal(spentFrom(lines.concat(readFileSync(file, "utf8").trim().split("\n").slice(2).map((l) => JSON.parse(l))) as any, NOW), 400_000n);
});

test("2-3 Arkham buyer: a quote other than $0.20 is refused before signing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kya-"));
  const file = join(dir, "attempts.jsonl");
  const { fetcher, calls } = quoteFetcher("2000000");
  const buyer = new ArkhamBuyer(KEY, 20_000_000n, 0n, file, () => NOW, fetcher);
  await assert.rejects(buyer.lookup(A(1), BASE), /quoted 2000000/);
  assert.deepEqual(calls, ["quote"]);
  assert.equal(existsSync(file), false);
});

test("2-3 Arkham buyer: never spends past the wallet balance", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "kya-")), "attempts.jsonl");
  const { fetcher, calls } = quoteFetcher();
  const buyer = new ArkhamBuyer(KEY, 20_000_000n, 0n, file, () => NOW, fetcher, 350_000n);
  assert.ok(await buyer.lookup(A(1), BASE));
  assert.equal(await buyer.lookup(A(2), BASE), null);
  assert.equal(calls.length, 2);
  assert.equal(buyer.spent, 200_000n);
  assert.match(buyer.halted!, /balance/);
});

test("2-3 Arkham buyer: a refused payment stops the run; other failures stop it after 3 in a row", async () => {
  const run = async (status: number, n: number) => {
    const file = join(mkdtempSync(join(tmpdir(), "kya-")), "attempts.jsonl");
    const { fetcher } = quoteFetcher();
    let paid = 0;
    const failing = (async (u: string, init: any) => {
      const r = await fetcher(u, init);
      if (r.status === 402) return r;
      paid++;
      return new Response(JSON.stringify({ error: `settle failed for ${A(7)}` }), { status });
    }) as unknown as typeof fetch;
    const buyer = new ArkhamBuyer(KEY, 20_000_000n, 0n, file, () => NOW, failing);
    for (let i = 0; i < n; i++) await assert.rejects(buyer.lookup(A(i + 1), BASE), /after payment/);
    assert.equal(await buyer.lookup(A(90), BASE), null);
    assert.equal(paid, n);
    assert.equal(buyer.spent, 200_000n * BigInt(n));
    const last = JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1)!);
    assert.deepEqual([last.http_status, last.error_body], [status, '{"error":"settle failed for [removed]"}'], "the reason is kept, addresses are not");
  };
  await run(402, 1);
  await run(500, 3);
});

function fixtureIndex(): PayToIndex {
  return {
    generated_at: NOW.toISOString(), source: "test", window_days: 7,
    entries: [
      { network: BASE, pay_to: A(1), hosts: ["a.example"], n_hosts: 1, last_seen: NOW.toISOString() },
      { network: SOLANA, pay_to: "So1anaPayTo11111111111111111111111111111111", hosts: ["a.example"], n_hosts: 1, last_seen: NOW.toISOString() },
      { network: BASE, pay_to: A(2), hosts: ["b.example"], n_hosts: 1, last_seen: NOW.toISOString() },
      { network: BASE, pay_to: A(3), hosts: ["c.example"], n_hosts: 1, last_seen: NOW.toISOString() },
      ...Array.from({ length: MAX_LINK_FANOUT + 1 }, (_, i) => ({ network: BASE, pay_to: A(50 + i), hosts: [`f${i}.example`], n_hosts: 1, last_seen: NOW.toISOString() })),
    ] as PayToIndex["entries"],
  };
}
const dep = (p: string, destinations: string[], earliest: string | null = null): DepositSummary => ({
  network: BASE, pay_to: p, deposits_30d: 1, amount_30d_usdc: 1, senders_30d: 1, independent_senders_30d: 1, destinations, earliest_sender: earliest, truncated: false,
});

test("2-5 clusters: shared host and shared destination link payTos; a wallet fanning out to many payTos does not", () => {
  const idx = fixtureIndex();
  const shared = hashAddr(A(900));
  const router = hashAddr(A(901));
  const deposits = [dep(A(2), [shared]), dep(A(3), [shared], hashAddr(A(902))), ...idx.entries.slice(4).map((e) => dep(e.pay_to, [router]))];
  const c = buildClusters(idx, deposits, new Map([[hashAddr(A(902)), "Example Exchange"]]), NOW);
  assert.match(c.note, /not evidence of fraud/);
  const of = (p: string) => c.clusters.find((x) => x.pay_tos.some((q) => q.pay_to === p))!;
  assert.equal(of(A(1)).id, of("So1anaPayTo11111111111111111111111111111111").id); // same host
  assert.equal(of(A(2)).id, of(A(3)).id); // same destination
  assert.deepEqual(of(A(2)).hosts, ["b.example", "c.example"]);
  assert.deepEqual(of(A(3)).linked_entities, ["Example Exchange"]);
  assert.notEqual(of(A(50)).id, of(A(51)).id); // router fans out to 11 payTos: no link
  assert.ok(!JSON.stringify(c).includes(A(900).slice(2)), "destination published unhashed");
});

test("2-6 check: kya block on the response; a sanctioned payTo turns the recommendation into do_not_pay", () => {
  const idx = fixtureIndex();
  const deposits = [dep(A(2), [hashAddr(A(900))]), dep(A(3), [hashAddr(A(900))])];
  const kya = kyaIndex({
    index: idx, deposits,
    sanctions: [{ network: BASE, pay_to: A(1), sanctioned: false, sources: [] }, { network: SOLANA, pay_to: "So1anaPayTo11111111111111111111111111111111", sanctioned: false, sources: [] }, { network: BASE, pay_to: A(3), sanctioned: true, sources: ["ofac_sdn"] }],
    arkham: [{ address: A(2), network: BASE, role: "pay_to", checked_at: NOW.toISOString(), labeled: true, operator: "Example Co", entity_id: "ex", entity_type: "service", label_kind: "entity" }],
    clusters: buildClusters(idx, deposits, new Map(), NOW), checkedAt: NOW.toISOString(),
  });
  const index: any = { generated_at: NOW.toISOString(), criteria_version: "v2", criteria: null, curation: null, excluded: {}, kya,
    endpoints: [{ url: "https://b.example/x", method: "GET", latest: { verdict: "A1" }, badge: "A1", host: "b.example" }] };
  const a: any = checkBeforePaying(index, "https://a.example/q", "GET", "en");
  assert.equal(a.kya.sanctioned, false);
  assert.equal(a.kya.pay_to.length, 2);
  assert.equal(a.recommendation, "unknown");
  const b: any = kyaView(index, "b.example");
  assert.equal(b.operator, "Example Co");
  assert.deepEqual(b.cluster.verdicts, { A1: 1 });
  assert.equal(b.cluster.hosts, 2);
  const c: any = checkBeforePaying(index, "https://c.example/q", "GET", "en");
  assert.equal(c.kya.sanctioned, true);
  assert.equal(c.recommendation, "do_not_pay");
  assert.match(c.recommendation_text, /sanctions/);
  assert.equal((checkBeforePaying(index, "https://unknown.example/", "GET", "en") as any).kya, null);
  assert.equal(keyOf(BASE, A(1)), `${BASE}|${A(1)}`);
});

test("2-3 lookups leave $4 in the wallet, which covers a full weekly purchase", () => {
  const curated = JSON.parse(readFileSync(new URL("../targets/curated.json", import.meta.url), "utf8")).items.length;
  assert.ok(ARKHAM_RESERVE > BigInt(curated) * 50_000n);
  assert.equal(arkhamSpendable(10_546_738n), 6_546_738n);
  for (const b of [null, 0n, 3_999_999n, 4_000_000n]) assert.equal(arkhamSpendable(b), 0n);
});

test("2-3 the Arkham file is saved after every lookup, and a second run on the same day adds to it", () => {
  const path = join(mkdtempSync(join(tmpdir(), "kya-")), "arkham-2026-12-28.json");
  const read = () => JSON.parse(readFileSync(path, "utf8"));
  const rec = (n: number, operator: string | null): ArkhamRecord => ({
    address: A(n), network: BASE, role: "pay_to", checked_at: NOW.toISOString(), labeled: operator !== null, operator, entity_id: null, entity_type: null, label_kind: operator ? "entity" : "none",
  });
  const first = new ArkhamFile(path, "t1", 20_000_000n);
  first.save(200_000n, rec(1, "Example Co"));
  assert.deepEqual([read().looked_up, read().labeled, read().spent_usd], [1, 1, 0.2]);
  first.save(400_000n); // paid, but the answer failed
  first.save(600_000n, rec(2, null));
  const second = new ArkhamFile(path, "t2", 5_000_000n);
  second.save(200_000n, rec(3, "Example Two"));
  const f = read();
  assert.deepEqual([f.looked_up, f.labeled, f.spent_usd, f.checked_at], [3, 2, 0.8, "t2"]);
  assert.deepEqual(f.records.map((r: ArkhamRecord) => r.address), [A(1), A(2), A(3)]);
  assert.deepEqual(second.added.map((r) => r.address), [A(3)]);
});

test("2-3 lookups start with the payTos of the latest weekly purchase", () => {
  const row = (ts: string, network: string, pay_to: string | null, curated_id: string | undefined = "c") => ({ kind: "paid", ts, network, pay_to, curated_id });
  const first = purchasePayTos([
    row("2026-12-14T21:00:00Z", BASE, A(8)), row("2026-12-28T20:17:00Z", "base", A(2)), row("2026-12-28T20:17:01Z", BASE, A(2)),
    row("2026-12-28T20:17:02Z", BASE, null), row("2026-12-28T20:17:03Z", BASE, ZERO_ADDRESS), { ...row("2026-12-28T20:17:04Z", BASE, A(9)), curated_id: undefined },
    row("2026-12-28T20:17:05Z", BASE, A(3)),
  ]);
  assert.deepEqual(first.map((x) => x.pay_to), [A(2), A(3)]);
  const d = (pay_to: string, amount: number) => ({ ...summarizeDeposits(BASE, pay_to, []), deposits_30d: 1, amount_30d_usdc: amount });
  const q = arkhamQueue([d(ZERO_ADDRESS, 1e8), d(A(1), 50), d(A(2), 5)], [], NOW, first);
  assert.deepEqual(q.map((x) => x.pay_to), [A(2), A(3), A(1)]);
});

test("the zero address is left out of the index, the deposits and the clusters", () => {
  const row = (host: string, pay_to: string) => ({ kind: "free", host, ts: NOW.toISOString(), network: BASE, pay_to });
  const ix = buildPayToIndex([row("a.example", ZERO_ADDRESS), row("b.example", A(1)), row("c.example", A(2))], NOW, 7);
  assert.deepEqual(ix.entries.map((e) => e.pay_to), [A(1), A(2)]);
  const s = [A(1), A(2)].map((p) => summarizeDeposits(BASE, p, [{ from: ZERO_ADDRESS, to: p, amount: 5n, ts: 1 }, { from: A(5), to: p, amount: 7n, ts: 2 }, { from: p, to: ZERO_ADDRESS, amount: 3n, ts: 3 }]));
  assert.deepEqual([s[0]!.deposits_30d, s[0]!.senders_30d, s[0]!.destinations.length], [1, 1, 0]);
  const old = s.map((x) => ({ ...x, destinations: [hashAddr(ZERO_ADDRESS)], earliest_sender: null }));
  const entry = { network: BASE, pay_to: ZERO_ADDRESS, hosts: ["b.example"], n_hosts: 1, last_seen: NOW.toISOString() } as const;
  const c = buildClusters({ ...ix, entries: [...ix.entries, { ...entry, hosts: ["b.example"] }] }, old, new Map(), NOW);
  assert.deepEqual(c.clusters.map((x) => x.pay_tos.length), [1, 1]);
});
