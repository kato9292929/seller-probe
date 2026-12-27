import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { generatePrivateKey } from "viem/accounts";
import { USDC } from "../src/config.js";
import { buyCurated, quoteCurated } from "../src/curated/buy.js";
import { type CuratedItem, curate, notForSale, personalData } from "../src/curated/curate.js";
import { networkOf, operatorCards } from "../src/curated/operators.js";
import { buildRequest, fromPaymentRequired, fromSellerInput, isTemplate } from "../src/curated/request.js";
import { makePayer } from "../src/pay.js";
import { quoteIdOf } from "../src/probe-paid.js";
import { fillHeaders, sellerUsage } from "../src/seller-usage.js";
import { classify, fromProbeRow } from "../src/verdict.js";
import { parse402, payableAccept } from "../src/x402.js";

const curated = JSON.parse(readFileSync(new URL("../targets/curated.json", import.meta.url), "utf8"));
const accept = (amount: string, extra: object = {}) => ({ scheme: "exact", network: "eip155:8453", asset: USDC.base, payTo: "0xaaaa000000000000000000000000000000000001", amount, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2", ...extra } });
const doc = (accepts: unknown[], more: object = {}) => ({ x402Version: 2, accepts, ...more });
const parsed = (d: object) => parse402((n) => (n.toLowerCase() === "payment-required" ? Buffer.from(JSON.stringify(d)).toString("base64") : null), "");

test("request: an example that is only type names is not sent; the image size keeps its type", () => {
  assert.equal(isTemplate([{ role: "string", content: "string" }]), true);
  assert.equal(isTemplate([{ role: "user", content: "hi" }]), false);
  assert.equal(isTemplate([{ type: "object", name: "x" }]), false);
  const def = (body: object) => fromPaymentRequired(doc([], { extensions: { bazaar: { info: { input: { type: "http", method: "POST", bodyType: "json", body } } } } }));
  const src = (body: object) => ({ from402: def(body), x402Endpoint: null, bazaar: null, docs: null });
  const chat = buildRequest("https://x.io/chat", src({ model: "openai/gpt-4o-mini", messages: [{ role: "string", content: "string" }] }), { description: "chat", today: "2026-12-28" });
  assert.ok(chat.ok);
  assert.equal((chat.request.body as any).messages[0].role, "user");
  const img = buildRequest("https://x.io/img", src({ prompt: "string", size: "string" }), { description: "image generation", today: "2026-12-28" });
  assert.ok(img.ok);
  assert.equal((img.request.body as any).size, "1024x1024");
});

test("402 with several ways to pay: the plain transfer within the cap, not $10 of credits or a Gateway batch", () => {
  const p = parsed(doc([accept("10000000"), accept("100", { name: "GatewayWalletBatched" }), accept("1000")]));
  assert.equal(payableAccept(p, 50_000n)!.amount, "1000");
  assert.equal(payableAccept(parsed(doc([accept("150000")])), 50_000n)!.amount, "150000", "none within the cap: the first, refused later as over the cap");
  assert.equal(payableAccept(parsed(doc([accept("2000"), accept("1000")])), 50_000n)!.amount, "2000", "the seller's first offer, when it can be paid");
});

test("buy: the docs' header and the 402's quote number go with the payment; the address is not in the record", async () => {
  const seen: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const h = req.headers;
      if (req.url === "/tool") seen.push({ agent: h["x-agent-id"], quote: h["x-quote-id"], paid: !!(h["payment-signature"] ?? h["x-payment"]) });
      if (req.url !== "/tool") return void res.writeHead(404).end();
      if (h["payment-signature"] ?? h["x-payment"]) return void res.writeHead(202, { "content-type": "application/json" }).end('{"status":"processing"}');
      res.writeHead(402, { "content-type": "application/json", "payment-required": Buffer.from(JSON.stringify(doc([accept("5000")]))).toString("base64") });
      res.end(JSON.stringify({ context: { quote_id: "q-123" } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${(server.address() as any).port}/tool`;
  const usage = sellerUsage();
  usage.inputs[url] = { method: "POST", body: { q: "x" }, source_url: "test", checked: "2026-12-27", why: "test" };
  usage.headers["127.0.0.1"] = { headers: { "X-Agent-ID": "{payer}" }, source_url: "test", checked: "2026-12-27", why: "test" };
  const item = { ...curated.items[0], id: "t", host: "127.0.0.1", url, bazaar: null } as CuratedItem;
  process.env.PROBE_EVM_PRIVATE_KEY = generatePrivateKey();
  process.env.PROBE_FIND_TIMEOUT_MS = "0"; // no chain search in tests
  const logDir = mkdtempSync(join(tmpdir(), "probe-"));
  const payer = await makePayer();
  try {
    assert.equal((await quoteCurated(item, "2026-12-28")).price_usd, 0.005);
    seen.length = 0;
    const rec = await buyCurated(item, { payer, logDir, attemptKind: "paid_attempt", resultKind: "paid" }, "2026-12-28");
    const paid = seen.find((s) => s.paid);
    if (paid) {
      assert.deepEqual([paid.agent, paid.quote], [payer.address.base, "q-123"]);
      assert.equal((rec as any).quote_id_sent, true);
    } else assert.fail(`no payment sent: ${rec.skipped ?? rec.error}`);
    assert.equal(rec.request!.source, "seller_docs");
    assert.ok(!JSON.stringify(rec.request).includes(payer.address.base!));
  } finally {
    server.close();
    delete process.env.PROBE_FIND_TIMEOUT_MS;
    rmSync(logDir, { recursive: true });
    delete usage.inputs[url];
    delete usage.headers["127.0.0.1"];
  }
});

test("quote number and headers: read only from a well-formed 402; left out without a payer", () => {
  assert.equal(quoteIdOf('{"context":{"quote_id":"q-1"}}'), "q-1");
  assert.equal(quoteIdOf('{"quote_id":"a\\r\\nX: 1"}'), null);
  assert.equal(quoteIdOf("<html>"), null);
  assert.deepEqual(fillHeaders({ "X-Agent-ID": "{payer}", A: "b" }, null), { A: "b" });
});

const row = (o: object) => ({ kind: "paid", url: "https://x.io/a", chain: "base", network: "eip155:8453", request: { method: "POST", url: "https://x.io/a", values: [] }, ts: "2026-12-14T00:00:00Z", onchain_ok: null, tx: null, ...o }) as any;
test("verdict: a missing quote number is the Probe's; the seller's own reason for a second 402 is shown; 202 is a delivery", () => {
  const old = row({ http_status: 400, error_body: '{"error":"quote_id_required"}', settle_ok: false });
  assert.equal(classify(fromProbeRow(old)!).verdict, null);
  assert.equal(classify(fromProbeRow({ ...old, quote_id_sent: true })!).verdict, "B1");
  const again = classify(fromProbeRow(row({ http_status: 402, x402_error: "Current settlement pricing is unavailable; retry shortly." }))!);
  assert.equal(again.verdict, "B2");
  assert.match(again.reason, /the seller's reason: "Current settlement pricing is unavailable/);
});

test("list: nothing that is not sold; every checked input names its source", () => {
  assert.match(notForSale("https://a.io/")!, /root/);
  assert.match(notForSale("https://a.io/api/v1")!, /root/);
  assert.match(notForSale("https://a.io/health")!, /readiness/);
  assert.match(notForSale("https://a.io/v1/account/sessions")!, /account/);
  assert.match(notForSale("https://a.io/x402/onchain", ["https://a.io/x402/onchain/search/pools"])!, /root/);
  assert.equal(notForSale("https://a.io/weather/current"), null);
  assert.equal(notForSale("https://api.exa.ai/search"), null);
  const urls = curated.items.map((i: any) => i.url);
  assert.deepEqual(urls.filter((u: string) => notForSale(u, urls)), []);
  assert.deepEqual(curated.items.filter((i: any) => i.price_usd === null).map((i: any) => i.url), []);
  const u = sellerUsage();
  assert.deepEqual(curated.items.filter((i: any) => u.prepaid_only[i.host]), []);
  for (const i of [...Object.values(u.inputs), ...u.products, ...Object.values(u.headers), ...Object.values(u.prepaid_only)]) assert.ok(/^https:\/\//.test(i.source_url) && /^\d{4}-\d\d-\d\d$/.test(i.checked));
  assert.equal(fromSellerInput("https://a.io/x?a=1", { method: "GET", query: { b: "2" }, source_url: "s", checked: "c", why: "w" }).url, "https://a.io/x?a=1&b=2");
});

test("cards: the network from the endpoint or the payTo; an earlier run of URLs no longer listed is not a verdict", () => {
  assert.equal(networkOf("payto:0xaaaa000000000000000000000000000000000001", [{ network: null, last: null }]), "Base");
  assert.equal(networkOf("payto:7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", [{ network: null, last: null }]), "Solana");
  assert.equal(networkOf("host:a.io", [{ network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", last: null }]), "Solana");
  assert.equal(networkOf("host:a.io", [{ network: null, last: null }]), null);
  const it: any = { ...curated.items[0], operator_key: "k", operator: "k", last: null };
  const [c] = operatorCards([it], [], new Map([["k", [{ date: "2026-12-14", verdict: "A2" as const }]]]));
  assert.equal(c.badge, "none");
  assert.ok(existsSync(new URL("../config/operator-categories.json", import.meta.url)));
});

test("list: endpoints that return personal data are never on it, and re-curation cannot bring them back", () => {
  for (const u of [
    "https://a.io/v1/tools/find/person", "https://a.io/v1/tools/lookup/person-profile", "https://a.io/users/by/username", "https://a.io/api/fullenrich/people-search",
    "https://a.io/api/pdl/people-enrich", "https://a.io/api/apollo/contact-enrich", "https://a.io/linkedin/profile", "https://a.io/email-finder",
  ]) assert.ok(personalData(u), u);
  assert.ok(personalData("https://a.io/x", "People and contact discovery, paid per person"));
  assert.ok(personalData("https://a.io/x", "Look up a Twitter/X user profile by their screen name"));
  for (const u of ["https://a.io/api/v1/profiler/address/current-balance", "https://a.io/company/lookup", "https://a.io/v1/tools/lookup/company-profile", "https://a.io/tweets/user", "https://a.io/x402/phone-validate", "https://a.io/exa/contents"]) assert.equal(personalData(u), null, u);
  assert.deepEqual(curated.items.filter((i: any) => personalData(i.url, i.description)).map((i: any) => i.url), []);
  for (const i of Object.values(sellerUsage().inputs)) assert.ok(!/"category":"people"/.test(JSON.stringify(i.body ?? {})));
  const cat = (path: string) => ({ id: path, url: `https://mix.io/${path}`, name: null, description: null, category: null, networks: [], source: [], source_url: null, price_usd: 0.005 });
  const out = curate({
    operators: [{ source: "most_called", name: "mix", host: "mix.io", tx_count: 9, buyers: 50 } as any], bazaar: [], sellers: new Map(), selfTrade: new Map(), exclusions: { hosts: [], patterns: [] } as any, now: new Date("2027-01-01T00:00:00Z"),
    catalog: [cat("find/person"), cat("weather")],
  });
  assert.deepEqual(out.items.map((i) => i.url), ["https://mix.io/weather"]);
  assert.ok(out.excluded.some((e) => e.reason === "personal_data" && e.url === "https://mix.io/find/person"));
});
