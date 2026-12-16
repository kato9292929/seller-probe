import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mcpIndex, sentInput } from "../src/mcp-index.js";
import { badgeSvg, checkBeforePaying, findVerified, handleMcp, ipLimit, logQuery, nextMonday, recommend, resetLimitsForTest, setIndexForTest, targetOf } from "../src/mcp.js";

const item = (id: string, url: string, price: number, extra: Record<string, unknown> = {}) => ({
  id, operator: `host:${new URL(url).host}`, operator_name: new URL(url).host, host: new URL(url).host, url, name: id, description: null, category: null,
  price_usd: price, network: "eip155:8453", pay_to: null, reasons: {} as any, bazaar: null, x402_endpoint_id: null, ...extra,
});
const paid = (curated_id: string, url: string, ts: string, over: Record<string, unknown> = {}) => ({
  kind: "paid", pick: "curated", curated_id, host: new URL(url).host, url, ts, network: "eip155:8453", chain: "base", amount: "7000",
  tx: "0x" + "ab".repeat(32), onchain_ok: true, http_status: 200, response_content_type: "application/json", body_head: '{"results":[]}', response_sha256: "00",
  request: { method: "POST", url, query: {}, body: { query: "x402", apiKey: "sk-live-abcdefghijk" }, source: "bazaar", source_detail: null, values: [{ in: "body", name: "query", value: "x402", from: "bazaar example" }] },
  shape_check: { published: true, source: "bazaar", checked: ["required", "type", "content_type"], problems: [] },
  ...over,
});
const curated: any = {
  generated_at: "2026-12-01T00:00:00Z", sources: {}, rules: [], candidates: { operators: 0, endpoints: 0 }, excluded_counts: {}, cut_at_max: 80,
  items: [
    item("exa", "https://api.exa.ai/search", 0.007, { bazaar: { input: { method: "POST" }, inputSchema: {}, output: {}, outputSchema: {} } }),
    item("glim", "https://glim.sh/api/v1/reddit/search", 0.01, { network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }),
  ],
  excluded: [
    { scope: "endpoint", host: "glim.sh", url: "https://glim.sh/api/v1/other", operator: "glim", reason: "single_buyer", detail: "1 payer" },
    { scope: "operator", host: "www.quests.example", operator: "Q", reason: "reward_or_resale", detail: "quests" },
  ],
};
const records = [
  ...["2026-11-23", "2026-11-30", "2026-12-07"].map((d) => paid("exa", "https://api.exa.ai/search", `${d}T16:00:00Z`)),
  paid("glim", "https://glim.sh/api/v1/reddit/search", "2026-12-07T16:00:00Z", { chain: "solana", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", http_status: 500, body_head: "error", shape_check: null, tx: "5sig", request: { method: "POST", url: "https://glim.sh/api/v1/reddit/search", values: [] } }),
];
const index: any = JSON.parse(JSON.stringify(mcpIndex({ records: records as any, curated, now: new Date("2026-12-13T00:00:00Z") })));

test("index: badge over runs, evidence and redacted input", () => {
  const exa = index.endpoints.find((e: any) => e.id === "exa");
  assert.equal(exa.method, "POST");
  assert.equal(exa.badge, "C3");
  assert.equal(exa.badge_runs, 3);
  assert.equal(exa.latest.evidence.explorer_url, `https://basescan.org/tx/0x${"ab".repeat(32)}`);
  assert.equal(exa.latest.evidence.amount_usd, 0.007);
  assert.equal(exa.latest.sent_input.body.apiKey, "[redacted]");
  assert.equal(exa.latest.sent_input.body.query, "x402");
  const glim = index.endpoints.find((e: any) => e.id === "glim");
  assert.equal(glim.badge, "C1");
  assert.equal(glim.latest.evidence.explorer_url, "https://solscan.io/tx/5sig");
  assert.ok(index.excluded["quests.example"]);
  assert.equal(sentInput({ method: "GET", url: "https://h.example/x?token=abc&q=1" })!.url, "https://h.example/x?token=%5Bredacted%5D&q=1");
});

test("matching: scheme+host+path+method; query, port, www and trailing slash ignored", () => {
  assert.deepEqual(targetOf("https://WWW.Api.Exa.ai:443/search/?q=1#x", "post"), { scheme: "https", host: "api.exa.ai", path: "/search", method: "POST" });
  assert.equal((checkBeforePaying(index, "https://api.exa.ai/search?secret=1", "POST", "en") as any).match, "endpoint");
  assert.equal((checkBeforePaying(index, "https://api.exa.ai/search", "GET", "en") as any).match, "host_only");
  assert.equal((checkBeforePaying(index, "http://api.exa.ai/search", "POST", "en") as any).match, "host_only");
  assert.equal((checkBeforePaying(index, "https://nobody.example/x", "GET", "en") as any).match, "none");
});

test("recommendation follows the table only", () => {
  assert.deepEqual(["C3", "C4", "C2", "C1", "B1", "B4", "varies", "A1", "A3", null].map((v) => recommend(v as any)),
    ["pay_ok", "pay_ok_unverified", "caution", "do_not_pay", "may_not_settle", "may_not_settle", "caution", "unknown", "unknown", "unknown"]);
  const exa: any = checkBeforePaying(index, "https://api.exa.ai/search", "POST", "ja");
  assert.equal(exa.recommendation, "pay_ok");
  assert.equal(exa.badge.label, "届いた・説明どおり");
  assert.equal(exa.probe_page, "https://probe.x402jp.com/purchases#ep-exa");
  const glim: any = checkBeforePaying(index, "https://glim.sh/api/v1/reddit/search", "POST", "en");
  assert.equal(glim.latest_verdict.code, "C1");
  assert.equal(glim.recommendation, "do_not_pay");
  assert.equal((checkBeforePaying(index, "https://nobody.example/x", "GET", "en") as any).recommendation, "unknown");
});

test("find_verified_endpoints: C3 only by default, sorted by price", () => {
  assert.deepEqual(findVerified(index, {}).map((r) => r.url), ["https://api.exa.ai/search"]);
  assert.equal(findVerified(index, { network: "solana" }).length, 0);
  assert.equal(findVerified(index, { max_price: 0.001 }).length, 0);
});

test("per-IP limit returns seconds to wait; query log keeps no query string", () => {
  resetLimitsForTest();
  for (let i = 0; i < 30; i++) assert.equal(ipLimit("1.2.3.4", 1000), 0);
  assert.equal(ipLimit("1.2.3.4", 1000), 60);
  assert.equal(ipLimit("5.6.7.8", 1000), 0);
  const lines: string[] = [];
  logQuery("t", "https://api.exa.ai/search?apiKey=SECRET&q=hello", "post", (s) => lines.push(s));
  const l = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(l).sort(), ["evt", "host", "method", "path", "time", "tool"]);
  assert.ok(!lines[0].includes("SECRET") && !lines[0].includes("hello"));
  resetLimitsForTest();
});

test("badge SVG and next Monday", () => {
  assert.match(badgeSvg(index, "https://api.exa.ai/search", "POST"), /Delivered as published · 2026-12-07/);
  assert.match(badgeSvg(index, "https://nobody.example/x", null), /Not checked yet/);
  assert.equal(nextMonday(new Date("2026-12-13T10:00:00Z")), "2026-12-14");
  assert.equal(nextMonday(new Date("2026-12-14T10:00:00Z")), "2026-12-21");
});

test("MCP over streamable HTTP: list tools, call them, live check once per host per minute", async () => {
  resetLimitsForTest();
  setIndexForTest(index);
  let liveCalls = 0;
  const deps = {
    resolve: (async () => [{ address: "93.184.216.34", family: 4 }]) as any,
    live: (async (u: URL) => { liveCalls++; return { url: u.toString(), host: u.host, checked_at: "t", items: [{ id: "fields", label: "f", status: "pass", detail: "scheme exact・eip155:8453・amount 7000・payTo 0x", fix: null }] }; }) as any,
    log: () => {},
    now: () => new Date("2026-12-13T00:00:00Z"),
  };
  const fetchImpl = (async (input: any, init?: any) => handleMcp(new Request(input, init), deps)) as typeof fetch;
  const client = new Client({ name: "t", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("https://probe.test/mcp"), { fetch: fetchImpl }));
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tools, ["check_my_endpoint", "check_seller_before_paying", "find_verified_endpoints", "get_methodology"]);
  const r: any = (await client.callTool({ name: "check_seller_before_paying", arguments: { url: "https://api.exa.ai/search", method: "POST" } })).structuredContent;
  assert.equal(r.recommendation, "pay_ok");
  const m1: any = (await client.callTool({ name: "check_my_endpoint", arguments: { url: "https://api.exa.ai/search", method: "POST" } })).structuredContent;
  assert.equal(m1.listing.listed, true);
  assert.equal(m1.listing.next_purchase, "2026-12-14");
  assert.equal(m1.missing_for_c3.find((x: any) => x.item === "amount_402_matches_catalog").ok, true);
  const m2: any = (await client.callTool({ name: "check_my_endpoint", arguments: { url: "https://api.exa.ai/search", method: "POST" } })).structuredContent;
  assert.ok(m2.live_check.refused && m2.live_check.retry_after_seconds > 0);
  assert.equal(liveCalls, 1);
  const g: any = (await client.callTool({ name: "check_my_endpoint", arguments: { url: "https://glim.sh/api/v1/other", method: "GET" } })).structuredContent;
  assert.equal(g.listing.excluded_by.rule, "single_buyer");
  const meth: any = (await client.callTool({ name: "get_methodology", arguments: { lang: "zh" } })).structuredContent;
  assert.equal(meth.verdicts.length, 11);
  const res = await client.readResource({ uri: "seller-probe://methodology" });
  assert.match(String((res.contents[0] as any).text), /pay_ok/);
  await client.close();
  setIndexForTest(null);
  resetLimitsForTest();
});
