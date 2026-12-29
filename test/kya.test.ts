import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  BASE, MAX_LINK_FANOUT, SOLANA, ZERO_ADDRESS, addTransfer, buildClusters, buildPayToIndex, hashAddr, keyOf, kyaIndex, normNetwork,
  sdnAddresses, sdnEvm, sdnSolana, summarizeDeposits, type DepositSummary, type PayToIndex, type Transfer,
} from "../src/kya/core.js";
import { kyaTable } from "../src/kya/table.js";
import { baseBlockAt } from "../src/chains/base-time.js";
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
  const c = buildClusters(idx, deposits, NOW);
  assert.match(c.note, /not evidence of fraud/);
  const of = (p: string) => c.clusters.find((x) => x.pay_tos.some((q) => q.pay_to === p))!;
  assert.equal(of(A(1)).id, of("So1anaPayTo11111111111111111111111111111111").id); // same host
  assert.equal(of(A(2)).id, of(A(3)).id); // same destination
  assert.deepEqual(of(A(2)).hosts, ["b.example", "c.example"]);
  assert.notEqual(of(A(50)).id, of(A(51)).id); // router fans out to 11 payTos: no link
  assert.ok(!JSON.stringify(c).includes(A(900).slice(2)), "destination published unhashed");
});

test("2-6 check: kya block on the response; a sanctioned payTo turns the recommendation into do_not_pay", () => {
  const idx = fixtureIndex();
  const deposits = [dep(A(2), [hashAddr(A(900))]), dep(A(3), [hashAddr(A(900))])];
  const kya = kyaIndex({
    index: idx, deposits,
    sanctions: [{ network: BASE, pay_to: A(1), sanctioned: false, sources: [] }, { network: SOLANA, pay_to: "So1anaPayTo11111111111111111111111111111111", sanctioned: false, sources: [] }, { network: BASE, pay_to: A(3), sanctioned: true, sources: ["ofac_sdn"] }],
    clusters: buildClusters(idx, deposits, NOW), checkedAt: NOW.toISOString(),
  });
  const index: any = { generated_at: NOW.toISOString(), criteria_version: "v2", criteria: null, curation: null, excluded: {}, kya,
    endpoints: [{ url: "https://b.example/x", method: "GET", latest: { verdict: "A1" }, badge: "A1", host: "b.example" }] };
  const a: any = checkBeforePaying(index, "https://a.example/q", "GET", "en");
  assert.equal(a.kya.sanctioned, false);
  assert.equal(a.kya.pay_to.length, 2);
  assert.equal(a.recommendation, "unknown");
  const b: any = kyaView(index, "b.example");
  assert.deepEqual(Object.keys(b).sort(), ["checked_at", "cluster", "independent_senders_30d", "pay_to", "sanctioned"]);
  assert.deepEqual(b.cluster.verdicts, { A1: 1 });
  assert.equal(b.cluster.hosts, 2);
  const c: any = checkBeforePaying(index, "https://c.example/q", "GET", "en");
  assert.equal(c.kya.sanctioned, true);
  assert.equal(c.recommendation, "do_not_pay");
  assert.match(c.recommendation_text, /sanctions/);
  assert.equal((checkBeforePaying(index, "https://unknown.example/", "GET", "en") as any).kya, null);
  assert.equal(keyOf(BASE, A(1)), `${BASE}|${A(1)}`);
});

test("the zero address is left out of the index, the deposits and the clusters", () => {
  const row = (host: string, pay_to: string) => ({ kind: "free", host, ts: NOW.toISOString(), network: BASE, pay_to });
  const ix = buildPayToIndex([row("a.example", ZERO_ADDRESS), row("b.example", A(1)), row("c.example", A(2))], NOW, 7);
  assert.deepEqual(ix.entries.map((e) => e.pay_to), [A(1), A(2)]);
  const s = [A(1), A(2)].map((p) => summarizeDeposits(BASE, p, [{ from: ZERO_ADDRESS, to: p, amount: 5n, ts: 1 }, { from: A(5), to: p, amount: 7n, ts: 2 }, { from: p, to: ZERO_ADDRESS, amount: 3n, ts: 3 }]));
  assert.deepEqual([s[0]!.deposits_30d, s[0]!.senders_30d, s[0]!.destinations.length], [1, 1, 0]);
  const old = s.map((x) => ({ ...x, destinations: [hashAddr(ZERO_ADDRESS)], earliest_sender: null }));
  const entry = { network: BASE, pay_to: ZERO_ADDRESS, hosts: ["b.example"], n_hosts: 1, last_seen: NOW.toISOString() } as const;
  const c = buildClusters({ ...ix, entries: [...ix.entries, { ...entry, hosts: ["b.example"] }] }, old, NOW);
  assert.deepEqual(c.clusters.map((x) => x.pay_tos.length), [1, 1]);
});

test("2-2 the 30-day window starts at the right block though Base's block interval changed", async () => {
  // 2 s per block up to block 1,000, then 0.2 s (whole seconds, five blocks each).
  const timeOf = async (b: number) => (b <= 1000 ? 2 * b : 2000 + Math.floor((b - 1000) / 5));
  for (const ts of [0, 500, 1999, 2000, 2001, 2600]) {
    const b = await baseBlockAt(ts, 5000, timeOf);
    assert.ok((await timeOf(b)) >= ts && (b === 0 || (await timeOf(b - 1)) < ts), `${ts} → ${b}`);
  }
});

test("2-2 transfers summed per pair give the same deposits as one by one", () => {
  const me = A(100);
  const each: Transfer[] = [
    { from: A(1), to: me, amount: 10_000n, ts: 5 }, { from: A(2), to: me, amount: 20_000n, ts: 3 }, { from: A(2), to: me, amount: 5_000n, ts: 9 },
    { from: me, to: A(2), amount: 1_000n, ts: 10 }, { from: me, to: A(9), amount: 30_000n, ts: 11 }, { from: A(2), to: me, amount: 7n, ts: 1 },
  ];
  const pairs = new Map<string, Transfer>();
  for (const t of each) addTransfer(pairs, t);
  assert.equal(pairs.size, 4);
  assert.deepEqual(pairs.get(`${A(2)}|${me}`), { from: A(2), to: me, amount: 25_007n, ts: 1, n: 3, last: 9 });
  assert.deepEqual(summarizeDeposits(BASE, me, [...pairs.values()]), summarizeDeposits(BASE, me, each));
});

test("2-2 deposits: the Probe's own payments are not counted", () => {
  const me = A(100);
  const s = summarizeDeposits(BASE, me, [{ from: A(7), to: me, amount: 10_000n, ts: 1 }, { from: A(1), to: me, amount: 20_000n, ts: 2 }], false, new Set([A(7)]));
  assert.deepEqual([s.deposits_30d, s.amount_30d_usdc, s.senders_30d, s.independent_senders_30d, s.earliest_sender], [1, 0.02, 1, 1, hashAddr(A(1))]);
});

test("KYA table: every card in its order; not counted, zero and minimum are told apart; no period, no table", () => {
  const S = "9mY1Qw4cAeWJZbUzS8y4Bkz7r4P1kN9cZ2n1V5wS8xYy";
  const card = (n: string) => ({ operator: n, name: n.toUpperCase(), item_ids: [n] });
  const item = (n: string) => ({ id: n, host: `www.${n}.com` });
  const paid = (n: string, network: string, pay_to: string, ts = "2026-12-28T00:00:00Z") => ({ kind: "paid", curated_id: n, host: `www.${n}.com`, network, pay_to, ts });
  const records = [paid("b", "base", A(2)), paid("b", "base", A(9), "2026-12-01T00:00:00Z"), paid("a", BASE, A(1)), paid("s", SOLANA, S)];
  const index = buildPayToIndex([...records, { kind: "free", host: "b.com", ts: "2026-12-28T00:00:00Z", network: "base", pay_to: A(2) }, { kind: "free", host: "x.com", ts: "2026-12-28T00:00:00Z", network: "base", pay_to: A(2) }, { kind: "free", host: "f.com", ts: "2026-12-28T00:00:00Z", network: "base", pay_to: A(3) }], NOW, 30);
  const d = (network: DepositSummary["network"], pay_to: string, n: number, truncated = false): DepositSummary => ({ network, pay_to, deposits_30d: n, amount_30d_usdc: n / 100, senders_30d: n && 1, independent_senders_30d: n && 1, destinations: [], earliest_sender: null, truncated });
  const deposits = { from: "2026-11-24T12:00:00Z", to: "2026-12-24T12:00:00Z", pay_tos: [d(BASE, A(1), 0), d(BASE, A(2), 5), d(SOLANA, S, 60, true)] };
  const a = { cards: ["b", "a", "s", "f", "none"].map(card), items: ["b", "a", "s", "f", "none"].map(item), records, index, deposits };
  const t = kyaTable(a)!;
  assert.deepEqual(t.rows.map((r) => [r.name, r.network, r.pay_to, r.deposits, r.independent_senders, r.truncated, r.other_hosts]), [
    ["B", "Base", A(2), 5, 1, false, ["x.com"]],
    ["A", "Base", A(1), 0, 0, false, []],
    ["S", "Solana", S, 60, null, true, []],
    ["F", "Base", A(3), null, null, false, []],
    ["NONE", null, null, null, null, false, []],
  ]);
  assert.equal(kyaTable({ ...a, deposits: { pay_tos: deposits.pay_tos } }), null);
});
