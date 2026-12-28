import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type ArkhamRecord, BASE, type PayToEntry, type Transfer, hashAddr } from "../src/kya/core.js";
import { alternate, buildFlows, buildGraph, mapData, senderRef, sharedSenders } from "../src/kya/graph.js";

const A = (n: number) => "0x" + n.toString(16).padStart(40, "a");
const [P1, P2, P3, PROBE, OWNER] = [A(1), A(2), A(3), A(90), A(91)];
const NOW = new Date("2026-12-28T12:00:00Z");
const DAY0 = Date.parse("2026-12-10T00:00:00Z") / 1000;
const pay = (from: string, to: string, usd: number, day = 0): Transfer => ({ from, to, amount: BigInt(Math.round(usd * 1e6)), ts: DAY0 + day * 86_400 });
const transfers = new Map<string, Transfer[]>([
  [P1, [pay(A(10), P1, 1), pay(A(10), P1, 2, 3), pay(A(11), P1, 5), pay(A(12), P1, 7), pay(PROBE, P1, 0.05), pay(OWNER, P1, 1), pay(P1, A(10), 1)]],
  [P2, [pay(A(10), P2, 4), pay(A(20), P2, 1), pay(PROBE, P2, 0.05), pay(OWNER, P2, 1)]],
  [P3, [pay(PROBE, P3, 0.05)]],
]);
const entries: PayToEntry[] = [["a.example", P1], ["b.example", P2], ["c.example", P3]].map(([h, p]) => ({ network: BASE, pay_to: p!, hosts: [h!], n_hosts: 1, last_seen: "" }));
const flows = buildFlows(transfers, [PROBE.toUpperCase().replace("0X", "0x"), OWNER]);
const rec = (address: string, role: ArkhamRecord["role"], operator: string | null, label_kind: ArkhamRecord["label_kind"]): ArkhamRecord => ({ address, network: BASE, role, checked_at: "2026-12-28T00:00:00Z", labeled: true, operator, entity_id: null, entity_type: null, label_kind });
const graph = (arkham: ArkhamRecord[] = [], secret: string | null = "secret") => buildGraph({ flows, entries, arkham, secret, now: NOW, days: 30 });

test("graph: a wallet that paid two payTos is one sender, the rest are summed per payTo", () => {
  const g = graph();
  assert.deepEqual(g.pay_tos.map((p) => p.hosts[0]), ["a.example", "b.example"]);
  assert.deepEqual(g.senders, [{ id: "S-0001", name: null, pay_tos: 2 }]);
  assert.deepEqual(g.pay_tos[0]!.others, { senders: 2, n: 2, usd: 12 });
  assert.deepEqual(g.pay_tos[1]!.others, { senders: 1, n: 1, usd: 1 });
  assert.deepEqual(g.links.map((l) => [l.pay_to, l.n, l.usd]), [["P-0001", 2, 3], ["P-0002", 1, 4]]);
  assert.deepEqual([g.links[0]!.first, g.links[0]!.last], ["2026-12-10", "2026-12-13"]);
});

test("graph: the Probe's and the owner's wallets are not in it, whatever their letter case", () => {
  assert.equal(flows.has(P3), false, "only the Probe paid it");
  for (const s of flows.values()) for (const a of [PROBE, OWNER]) assert.equal(s.has(a), false);
  const probe = JSON.parse(readFileSync(new URL("../config/probe-wallets.json", import.meta.url), "utf8")).evm;
  assert.ok(readFileSync(new URL("../docs/wallet.md", import.meta.url), "utf8").includes(probe[0]));
});

test("graph: no address and no hash of one is written, and only business labels name a sender", () => {
  const named = JSON.stringify(graph([rec(senderRef(A(10), "secret"), "sender", "Example Exchange", "entity"), rec(P1, "pay_to", "Example Co", "entity")]));
  assert.match(named, /"name":"Example Exchange"/);
  assert.match(named, /"operator":"Example Co"/);
  assert.doesNotMatch(JSON.stringify(graph([rec(senderRef(A(10), "secret"), "sender", null, "person_withheld")])), /Example|person/);
  assert.doesNotMatch(JSON.stringify(graph([rec(senderRef(A(10), "secret"), "sender", "Example Exchange", "entity")], null)), /Example/, "no key: no name");
  for (const text of [named, JSON.stringify(mapData(graph(), []))]) {
    assert.doesNotMatch(text, /0x[0-9a-f]{6}|h-[0-9a-f]{8}|k-[0-9a-f]{8}/i);
    for (const a of [A(10), A(11), P1, PROBE, OWNER]) assert.ok(!text.includes(a.slice(2)) && !text.includes(hashAddr(a)));
  }
  assert.notEqual(senderRef(A(10), "secret"), senderRef(A(10), "other"));
});

test("graph: sender numbers are drawn again on every run", () => {
  const many = new Map([P1, P2].map((p) => [p, Array.from({ length: 200 }, (_, i) => pay(A(1000 + i), p, i + 1))]));
  const f = buildFlows(many, []);
  const amounts = () => buildGraph({ flows: f, entries, arkham: [], secret: null, now: NOW, days: 30 }).links.filter((l) => l.pay_to === "P-0001").map((l) => l.usd).join();
  assert.notEqual(amounts(), amounts());
});

test("lookups: shared senders, most payTos first, take turns with payTos", () => {
  assert.deepEqual(sharedSenders(flows), [{ address: A(10), payTos: 2 }]);
  assert.deepEqual([...alternate([1, 2, 3], ["a"])], [1, "a", 2, 3]);
});

test("map data: weekly sellers are marked with what their latest purchases returned", () => {
  const item = (host: string, category: string | null) => ({ host, operator: host, last: category === null ? null : { category } });
  const of = (items: Parameters<typeof mapData>[1]) => mapData(graph(), items).pay_tos.map((p) => [p.curated, p.result]);
  assert.deepEqual(of([item("a.example", "C3"), item("a.example", "B1")]), [[true, "partial"], [false, null]]);
  assert.deepEqual(of([item("a.example", "C4"), item("b.example", "C1")]), [[true, "delivered"], [true, "not_delivered"]]);
  assert.deepEqual(of([item("a.example", "A1")]), [[true, null], [false, null]]);
});
