import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { curatedReport } from "../src/curated/publish.js";
import { initials, matchOfficial, operatorCards, registrable } from "../src/curated/operators.js";
import { badgeFromRuns, worstOf } from "../src/verdict.js";

test("badge (criteria v2): each run is the worst among its endpoints; the badge is what 2 of the last 3 runs share", () => {
  assert.equal(worstOf(["C3", "C3"]), "C3");
  assert.equal(worstOf(["C3", "A2"]), "C3", "an endpoint stopped before payment does not count when others reached payment");
  assert.equal(worstOf(["C3", "C2"]), "C2");
  assert.equal(worstOf(["C2", "C1"]), "C1");
  assert.equal(worstOf(["C3", "B1"]), "B1");
  assert.equal(worstOf(["A2", "A1"]), "A2");
  assert.equal(worstOf([null]), null);
  assert.deepEqual(badgeFromRuns(["C1", "C3", "C3"]), { badge: "C3", runs: 3 });
  assert.deepEqual(badgeFromRuns(["C3", "C1", "B3"]), { badge: "varies", runs: 3 });
  assert.deepEqual(badgeFromRuns(["B3", "C3", "C1", "C1"]), { badge: "C1", runs: 3 }, "only the last three");
  assert.deepEqual(badgeFromRuns(["C3", "C1"]), { badge: "C1", runs: 2 }, "under three runs: the latest, with the count");
  assert.deepEqual(badgeFromRuns([null]), { badge: null, runs: 0 });
});

test("cards: one per operator, ordered by x402 Endpoint tx; counts and lowest price; initials like 'OP'", () => {
  const it = (id: string, op: string, tx: number, cat: string, price: number) => ({
    id, operator_key: op, host: `${op}.io`, url: `https://${op}.io/${id}`, price_usd: price, category: "data",
    reasons: { operator_tx: tx, operator_buyers: 5 }, last: { category: cat },
  });
  const cards = operatorCards(
    [it("a1", "small", 10, "C3", 0.002), it("b1", "big", 900, "C3", 0.01), it("b2", "big", 900, "A2", 0.08), it("b3", "big", 900, "C3", 0.001)],
    [{ operator: "big", slug: "big", name: "Big API", party: "3P", via: ["gw.example"], domain: "big.io", category: "media", official_slug: "big-via", logo: "/logos/big.png", logo_source: "official" }],
  );
  assert.deepEqual(cards.map((c) => c.operator), ["big", "small"]);
  assert.deepEqual([cards[0].endpoints, cards[0].bought, cards[0].as_described, cards[0].price_min, cards[0].badge_label], [3, 2, 2, 0.001, "届いた・説明どおり"]);
  assert.deepEqual([cards[0].party, cards[0].via, cards[0].category], ["3P", "gw.example", "Media"]);
  assert.equal(cards[1].logo_source, "initials");
  // operators bought from come first; an unbought one says why; delivered-without-payment is counted apart
  const more = operatorCards(
    [it("m1", "messari", 5000, "A2", 0.75), it("a1", "agent", 10, "C3", 0.002), it("a2", "agent", 10, "B4", 0.002)],
    [],
    new Map([["agent", [{ date: "2026-11-23", verdict: "C3" }, { date: "2026-11-30", verdict: "B4" }, { date: "2026-12-07", verdict: "C3" }]]]),
  );
  assert.deepEqual(more.map((c) => c.operator), ["agent", "messari"]);
  assert.equal(more[1].not_bought_reason, "価格超過（$0.75）");
  assert.deepEqual([more[0].bought, more[0].as_described, more[0].delivered_without_payment, more[0].badge, more[0].badge_runs], [2, 1, 1, "C3", 3]);
  assert.equal(initials("OpenAI"), "OP");
  assert.equal(registrable("agent-kiosk.vercel.app"), "agent-kiosk.vercel.app", "a hosting subdomain is its own domain");
  assert.equal(registrable("api.nansen.ai"), "nansen.ai");
  assert.equal(matchOfficial(["www.api-xpay.com"], [{ slug: "x", name: "X Pay", party: "1P", domain: "api-xpay.com", category: null, hosts: ["api-xpay.com"], via: [], logo: null }])?.name, "X Pay");
});

test("the header's numbers come from the data: operators, endpoints and the purchase date", () => {
  const curated = JSON.parse(readFileSync(new URL("../targets/curated.json", import.meta.url), "utf8"));
  const ops = existsSync(new URL("../targets/operators.json", import.meta.url)) ? JSON.parse(readFileSync(new URL("../targets/operators.json", import.meta.url), "utf8")).operators : [];
  const rows = [{ kind: "paid", pick: "curated", curated_id: curated.items[0].id, host: curated.items[0].host, ts: "2026-11-08T13:24:00Z", skipped: "not paid: amount 20000 > per-call cap 10000" }];
  const r = curatedReport({ records: rows as any, selfChecks: [], curated, now: new Date("2026-11-09T00:00:00Z"), operators: ops });
  assert.equal(r.summary.endpoints, curated.items.length);
  assert.equal(r.summary.operators, new Set(curated.items.map((i: any) => i.operator)).size);
  assert.equal(r.summary.purchased_on, "2026-11-08");
  assert.equal(r.cards.length, r.summary.operators);
  // every logo the cards name is a committed file (no logo is loaded from another site)
  for (const c of r.cards) if (c.logo) assert.ok(existsSync(new URL(`../web/public${c.logo}`, import.meta.url)), c.logo);
});

test("every label the page shows from the data has English and Chinese", async () => {
  const { VERDICTS, VERDICT_LABEL, VERDICT_DEFINITION } = await import("../src/verdict.js");
  const { REASONS, REASONS_EN, REASONS_ZH, rulesFor } = await import("../src/curated/curate.js");
  for (const k of VERDICTS) for (const m of [VERDICT_LABEL[k], VERDICT_DEFINITION[k]]) assert.ok(m.ja && m.en && m.zh, k);
  for (const k of Object.keys(REASONS)) for (const m of [REASONS_EN, REASONS_ZH] as Record<string, string>[]) assert.ok(m[k], k);
  assert.equal(rulesFor("en").length, rulesFor("ja").length);
  assert.equal(rulesFor("zh").length, rulesFor("ja").length);
  assert.ok(rulesFor("en").every((r) => !/[ぁ-んァ-ヶ]/.test(r)));
});
