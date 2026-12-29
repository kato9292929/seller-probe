import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { generatePrivateKey } from "viem/accounts";
import { USDC } from "../src/config.js";
import { buyCurated } from "../src/curated/buy.js";
import { curatedReport } from "../src/curated/publish.js";
import { makePayer } from "../src/pay.js";
import { WITHHELD, hasPersonalData, redact } from "../src/personal.js";
import { sellerUsage } from "../src/seller-usage.js";

test("personal data: LinkedIn pages, emails and phone numbers are found; ids, amounts and dates are not", () => {
  for (const s of [
    "https://linkedin.com/in/jane-doe", "https:\\/\\/uk.linkedin.com\\/in\\/jane-doe", "x=https%3A%2F%2Fwww.linkedin.com%2Fin%2Fjane", "https://exa.ai/library/person/abc",
    "write to jane.doe+x@mail.example.co.jp", "jane\\u0040example.com", "+1 212-555-0100", "+14155552671", "(212) 555-0100", "212-555-0100", "tel:+81-3-1234-5678", '{"phone_number":"0312345678"}', "+81 90 1234 5678",
  ]) assert.ok(hasPersonalData(s), s);
  for (const s of [
    "https://linkedin.com/company/acme", "2026-12-14T21:41:55.446Z", '{"id":"2129481901467488282","amount":10000}', "0x54804edacea9e2019f558dd6722bc5eeb239cbd056b3a424acb8cbaaca105e70",
    "react@18.2.0", "logo@2x.png", "follow @example_user", "+12.5%", "1765748515446", "CVE-2017-5645", "104.20.23.154", '{"change":"+1234.5678"}', "37.77,-122.42", "", null,
  ]) assert.ok(!hasPersonalData(s), String(s));
  assert.equal(redact("no index for a@b.com, call +14155552671"), "no index for [個人情報], call [個人情報]");
  assert.ok(readFileSync(new URL("../web/src/lib/results.ts", import.meta.url), "utf8").includes(`WITHHELD = "${WITHHELD}"`), "the page recognises the same text");
});

test("buy: a body with personal data past the first 500 characters is withheld; the verdict, hash and size stay", async () => {
  const body = JSON.stringify({ pad: "x".repeat(900), people: [{ name: "Jane Doe", url: "https://linkedin.com/in/jane-doe" }] });
  let status = 200;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url !== "/s") return void res.writeHead(404).end();
      if (req.headers["payment-signature"] ?? req.headers["x-payment"]) return void res.writeHead(status, { "content-type": "application/json" }).end(status === 200 ? body : '{"error":"contact jane@example.com"}');
      const accepts = [{ scheme: "exact", network: "eip155:8453", asset: USDC.base, payTo: "0xaaaa000000000000000000000000000000000001", amount: "5000", maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }];
      res.writeHead(402, { "payment-required": Buffer.from(JSON.stringify({ x402Version: 2, accepts })).toString("base64") }).end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${(server.address() as any).port}/s`;
  const usage = sellerUsage();
  usage.inputs[url] = { method: "POST", body: { q: "x" }, source_url: "test", checked: "2026-12-27", why: "test" };
  process.env.PROBE_EVM_PRIVATE_KEY = generatePrivateKey();
  process.env.PROBE_FIND_TIMEOUT_MS = "0";
  const logDir = mkdtempSync(join(tmpdir(), "probe-"));
  try {
    const item: any = { id: "t", operator: "host:l", operator_name: "l", host: "127.0.0.1", url, description: null, price_usd: 0.005, bazaar: null, x402_endpoint_id: null };
    const ctx = { payer: await makePayer(), logDir, attemptKind: "paid_attempt", resultKind: "paid" } as const;
    const ok: any = await buyCurated(item, ctx, "2026-12-28");
    assert.equal(ok.body_head, WITHHELD);
    assert.equal(ok.response_bytes, body.length);
    assert.match(ok.response_sha256, /^[0-9a-f]{64}$/);
    assert.equal(ok.verdict, "B4");
    status = 400;
    const err: any = await buyCurated(item, ctx, "2026-12-28");
    assert.equal(err.error_body, '{"error":"contact [個人情報]"}');
    for (const r of [ok, err]) assert.ok(!/jane|Jane/.test(JSON.stringify(r)));
    for (const f of readdirSync(logDir)) assert.ok(!/jane|Jane/.test(readFileSync(join(logDir, f), "utf8")));
  } finally {
    server.close();
    delete usage.inputs[url];
    delete process.env.PROBE_FIND_TIMEOUT_MS;
    rmSync(logDir, { recursive: true });
  }
});

test("publish: an old row that still holds personal data is withheld when read", () => {
  const curated = JSON.parse(readFileSync(new URL("../targets/curated.json", import.meta.url), "utf8"));
  const i = curated.items[0];
  const row: any = { kind: "paid", pick: "curated", curated_id: i.id, host: i.host, url: i.url, ts: "2026-12-14T00:00:00Z", curated_date: "2026-12-04", http_status: 200, response_bytes: 9, tx: "0x1", onchain_ok: true, chain: "base", body_head: "https://linkedin.com/in/jane-doe" };
  const out = JSON.stringify(curatedReport({ records: [row], selfChecks: [], curated, now: new Date("2026-12-15T00:00:00Z"), operators: [] }));
  assert.ok(!out.includes("jane-doe"));
  assert.ok(out.includes(WITHHELD));
});

test("log: the two people-search bodies are gone, with the date and the reason; the measurement stays", () => {
  for (const d of ["2026-12-07", "2026-12-14"]) {
    const text = readFileSync(new URL(`../log/${d}.jsonl`, import.meta.url), "utf8");
    assert.ok(!text.includes("linkedin.com/in/"));
    const r = text.split("\n").filter((l) => l.includes("body_head_removed")).map((l) => JSON.parse(l));
    assert.equal(r.length, 1);
    assert.deepEqual([r[0].body_head, r[0].body_head_removed.date, r[0].verdict, r[0].amount, /^0x[0-9a-f]{64}$/.test(r[0].tx)], [WITHHELD, "2026-12-27", "C4", "10000", true]);
  }
});

test("publish: the Probe's own wallet is hidden where a seller's response repeats it", () => {
  const curated = JSON.parse(readFileSync(new URL("../targets/curated.json", import.meta.url), "utf8"));
  const i = curated.items[0];
  const payer = "0x" + "aB".repeat(20);
  const row: any = { kind: "paid", pick: "curated", curated_id: i.id, host: i.host, url: i.url, ts: "2026-12-14T00:00:00Z", http_status: 200, payer, body_head: `{"payer":"${payer.toLowerCase()}","ok":1}`, error_body: `from ${payer}` };
  const out = JSON.stringify(curatedReport({ records: [row], selfChecks: [], curated, now: new Date("2026-12-15T00:00:00Z"), operators: [] }));
  assert.ok(!out.toLowerCase().includes("abab"));
  assert.ok(out.includes('{\\"payer\\":\\"[Probe wallet]\\",\\"ok\\":1}'));
});
