import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { curatedReport } from "../src/curated/publish.js";
import { initials, matchOfficial, operatorCards, registrable } from "../src/curated/operators.js";
import { mcpIndex } from "../src/mcp-index.js";
import { checkBeforePaying } from "../src/mcp.js";
import { badgeFromRuns, runResult } from "../src/verdict.js";

test("badge (criteria v3): endpoints that disagree are not read as the worst; the badge is what 2 of the last 3 runs share", () => {
  assert.equal(runResult(["C3", "C3"]), "C3");
  assert.equal(runResult(["C3", "A2"]), "C3", "an endpoint stopped before payment does not count when others reached payment");
  assert.equal(runResult(["C3", null]), "C3", "a request that got no 402 is not measured and does not count");
  assert.equal(runResult(["C3", "C2"]), "mixed");
  assert.equal(runResult(["C3", "B1"]), "partial");
  assert.equal(runResult(["C3", "C1"]), "C1", "paid and not delivered is always shown");
  assert.equal(runResult(["B1", "B3"]), "B3");
  assert.equal(runResult(["A2", "A1"]), "A2");
  assert.equal(runResult([null]), null);
  assert.deepEqual(badgeFromRuns(["C1", "C3", "C3"]), { badge: "C3", runs: 3 });
  assert.deepEqual(badgeFromRuns(["C3", "C1", "B3"]), { badge: "varies", runs: 3 });
  assert.deepEqual(badgeFromRuns(["B3", "C3", "C1", "C1"]), { badge: "C1", runs: 3 }, "only the last three");
  assert.deepEqual(badgeFromRuns(["C3", "C1"]), { badge: "C1", runs: 2 }, "under three runs: the latest, with the count");
  assert.deepEqual(badgeFromRuns([null]), { badge: null, runs: 0 });
  assert.deepEqual(badgeFromRuns(["A2", "A2", "C3"]), { badge: "C3", runs: 1 }, "weeks without a payment do not count once one was sent");
  assert.deepEqual(badgeFromRuns(["C3", "partial", "A1", "A1", "C3"]), { badge: "C3", runs: 3 });
  assert.deepEqual(badgeFromRuns(["A1", "A2", "A2"]), { badge: "A2", runs: 3 }, "never paid: why not");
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

test("sellers the Probe never tried to pay are 'not measured', never 'not paid' (records of 2026-12-07 and 12-14)", () => {
  const row = (o: Record<string, unknown>): any => ({ kind: "paid", pick: "curated", ...o });
  const item = (id: string, operator: string) => ({ id, operator, operator_name: operator, host: `${operator}.io`, url: `https://${operator}.io/${id}`, name: null, description: null, category: null, price_usd: 0.01, network: null, reasons: { operator_tx: 1, operator_buyers: 1 } });
  const ok = { http_status: 200, response_bytes: 10, tx: "0xa", onchain_ok: true, authorization_used: true, chain: "base", shape_check: { published: true, checked: ["type"], problems: [] } };
  const records = ["2026-11-30", "2026-12-07", "2026-12-14"].flatMap((d) => [
    row({ ts: `${d}T12:00:00Z`, curated_id: "chat", operator: "blockrun", ...ok }),
    row({ ts: `${d}T12:01:00Z`, curated_id: "image", operator: "blockrun", http_status: 400, skipped: "HTTP 400 on POST, not 402" }),
    row({ ts: `${d}T12:00:00Z`, curated_id: "v1", operator: "venice", http_status: 404, skipped: "HTTP 404 on GET, not 402" }),
    row({ ts: `${d}T12:00:00Z`, curated_id: "sol", operator: "blockrun-sol", http_status: 400, skipped: "HTTP 400 on POST, not 402" }),
    row({ ts: `${d}T12:00:00Z`, curated_id: "i2i", operator: "blockrun-sol", skipped: "no_usage: nothing" }),
    row({ ts: `${d}T12:00:00Z`, curated_id: "a", operator: "half", ...ok }),
    row({ ts: `${d}T12:00:00Z`, curated_id: "b", operator: "half", http_status: 502, tx: null }),
  ]);
  const curated: any = { items: [item("chat", "blockrun"), item("image", "blockrun"), item("v1", "venice"), item("sol", "blockrun-sol"), item("i2i", "blockrun-sol"), item("a", "half"), item("b", "half")], excluded: [], excluded_counts: {}, candidates: {}, rules: [], sources: [] };
  const rep = curatedReport({ records, selfChecks: [], curated, now: new Date("2026-12-15T00:00:00Z") });
  const card = (op: string) => rep.cards.find((c) => c.operator === op)!;
  assert.deepEqual([card("blockrun").badge, card("blockrun").bought, card("blockrun").delivered], ["C3", 1, 1]);
  assert.deepEqual([card("venice").badge, card("venice").badge_label, card("venice").not_bought_reason], ["none", "未測定", "未測定（Probe側で購入を試せていない）"]);
  assert.equal(card("blockrun-sol").badge, "none");
  assert.deepEqual([card("half").badge, card("half").delivered, card("half").bought], ["partial", 1, 2]);
  assert.equal(rep.not_measured, 3);
  assert.equal(rep.categories.find((c) => c.key === "B1")!.count, 0);
  // the check API and MCP read the same records
  const index: any = mcpIndex({ records, curated, now: new Date("2026-12-15T00:00:00Z") });
  const v: any = checkBeforePaying(index, "https://venice.io/v1", "GET", "ja");
  assert.deepEqual([v.badge, v.latest_verdict, v.recommendation], [null, null, "unknown"]);
  assert.match(v.recommendation_text, /^未測定：Probe側で購入を試せていない/);
  assert.match(v.not_measured.reason, /HTTP 404/);
  const c: any = checkBeforePaying(index, "https://blockrun.io/chat", "GET", "en");
  assert.deepEqual([c.recommendation, c.not_measured], ["pay_ok", null]);
});

test("cards: the receiving addresses of the latest purchases, each once, without the zero address", () => {
  const evm = "0x" + "Ab".repeat(20);
  const sol = "9mY1Qw4cAeWJZbUzS8y4Bkz7r4P1kN9cZ2n1V5wS8xYy";
  const it = (id: string, network: string | null, pay_to: string | null) => ({ id, operator_key: "k", host: "a.com", url: "https://a.com/" + id, price_usd: 0.01, category: null, reasons: { operator_tx: null, operator_buyers: null }, last: { category: "C3", network, pay_to } });
  const [c] = operatorCards([it("1", "eip155:8453", evm), it("2", "base", evm.toLowerCase()), it("3", "solana", sol), it("4", "base", "0x" + "0".repeat(40)), it("5", null, null)], []);
  assert.deepEqual(c.pay_tos, [{ network: "Base", address: evm.toLowerCase() }, { network: "Solana", address: sol }]);
});

test("run counts: one row per endpoint and day, the last; the latest run stands even when it measured nothing", () => {
  const item = (id: string) => ({ id, operator: "op", operator_name: "Op", host: "op.io", url: `https://op.io/${id}`, name: id, description: null, category: "compute", price_usd: 0.001, network: null, reasons: {} });
  const row = (x: any) => ({ kind: "paid", pick: "curated", host: "op.io", url: "https://op.io/x", operator: "op", http_status: null, tx: null, ...x });
  const records: any[] = [
    row({ curated_id: "a", ts: "2026-12-14T21:00:00Z", skipped: "no_usage: nothing" }),
    row({ curated_id: "a", ts: "2026-12-28T19:45:00Z", skipped: "unreachable: timeout" }), // a dry run's row without the mark
    row({ curated_id: "b", ts: "2026-12-28T19:46:00Z", dry_run: true, skipped: "dry_run: signed, not sent" }),
    row({ curated_id: "a", ts: "2026-12-28T20:21:00Z", skipped: "unreachable: timeout" }),
    row({ curated_id: "b", ts: "2026-12-28T20:22:00Z", skipped: "no_usage: nothing" }),
  ];
  const curated: any = { items: [item("a"), item("b")], excluded: [], excluded_counts: {}, candidates: {}, rules: [], sources: [] };
  const rep = curatedReport({ records, selfChecks: [], curated, now: new Date("2026-12-29T00:00:00Z") });
  const run = rep.runs.at(-1)!;
  assert.deepEqual([run.endpoints, run.counts.not_measured, run.counts.A1], [2, 1, 1]);
  assert.deepEqual([rep.not_measured, rep.categories.find((c) => c.key === "A1")!.count], [1, 1]);
  assert.equal(rep.items.find((i) => i.id === "a")!.last!.date, "2026-12-28");
});

test("check API: a latest purchase that was not measured is reported as such, not with an older verdict", () => {
  const item = { id: "w", operator: "w", operator_name: "W", host: "w.io", url: "https://w.io/chat", name: "chat", category: "compute", price_usd: 0.001, network: null, reasons: {}, bazaar: null };
  const row = (x: any) => ({ kind: "paid", pick: "curated", curated_id: "w", host: "w.io", url: "https://w.io/chat", operator: "w", http_status: null, tx: null, ...x });
  const ok = { http_status: 200, response_bytes: 10, tx: "0xa", onchain_ok: true, authorization_used: true, chain: "base", shape_check: { published: true, checked: ["type"], problems: [] } };
  const curated: any = { items: [item], excluded: [], excluded_counts: {}, candidates: {}, rules: [], sources: [] };
  const check = (records: any[]): any => checkBeforePaying(mcpIndex({ records, curated, now: new Date("2026-12-29T00:00:00Z") }) as any, "https://w.io/chat", "GET", "en");
  const timeout = row({ ts: "2026-12-28T20:21:00Z", skipped: "unreachable: timeout" });
  for (const [earlier, verdict] of [[{ skipped: "no_usage: nothing" }, "A1"], [ok, "C3"]] as const) {
    const v = check([row({ ts: "2026-12-14T21:00:00Z", ...earlier }), timeout]);
    assert.deepEqual([v.latest_verdict, v.badge, v.recommendation, v.not_measured.date], [null, null, "unknown", "2026-12-28"]);
    assert.match(v.not_measured.reason, /timeout/);
    assert.match(v.recommendation_text, /^Not measured/);
    assert.deepEqual(v.history, [{ date: "2026-12-14", verdict }, { date: "2026-12-28", verdict: null }]);
  }
  const back = check([timeout, row({ ts: "2026-12-29T00:00:00Z", ...ok })]);
  assert.deepEqual([back.latest_verdict.code, back.not_measured], ["C3", null]);
});
