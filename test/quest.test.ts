import assert from "node:assert/strict";
import { test } from "node:test";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { mcpIndex } from "../src/mcp-index.js";
import { setIndexForTest } from "../src/mcp.js";
import { questHandler, sessionOf } from "../src/quest/api.js";
import { questConfig } from "../src/quest/config.js";
import { K, leaderboard, recordPayment, stats, weekOf } from "../src/quest/points.js";
import { resourceServerFor } from "../src/quest/paywall.js";
import { memoryStore } from "../src/quest/store.js";
import { withdrawalTypedData } from "../src/quest/wallets.js";

const ORIGIN = "https://probe.test";
const PAY_TO = "0x2222222222222222222222222222222222222222";
const cfg = questConfig({ QUEST_NETWORK: "base-sepolia", QUEST_PAY_TO: PAY_TO, QUEST_SESSION_SECRET: "s", CDP_API_KEY_ID: "x", CDP_API_KEY_SECRET: "y", CDP_WALLET_SECRET: "z", QUEST_DAILY_POINT_CAP: "3" });

// A facilitator that accepts any signed exact payment and "settles" it with a fake tx.
let settled = 0;
const facilitator: any = {
  getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:84532" }], extensions: ["bazaar"], signers: {} }),
  verify: async (p: any) => ({ isValid: true, payer: p.payload.authorization.from }),
  settle: async (p: any) => ({ success: true, transaction: `0x${(++settled).toString(16).padStart(64, "0")}`, network: "eip155:84532", payer: p.payload.authorization.from }),
};

const item = (id: string, url: string, price: number) => ({ id, operator: "o", operator_name: "Exa", host: new URL(url).host, url, name: id, description: null, category: null, price_usd: price, network: "eip155:8453", pay_to: null, reasons: {} as any, bazaar: { input: { method: "POST" } }, x402_endpoint_id: null });
const index: any = JSON.parse(JSON.stringify(mcpIndex({
  records: ["2026-11-30", "2026-12-07", "2026-12-14"].map((d) => ({ kind: "paid", pick: "curated", curated_id: "exa", host: "api.exa.ai", url: "https://api.exa.ai/search", ts: `${d}T16:00:00Z`, network: "eip155:8453", chain: "base", amount: "7000", tx: "0x" + "ab".repeat(32), onchain_ok: true, http_status: 200, response_content_type: "application/json", body_head: "{}", request: { method: "POST", url: "https://api.exa.ai/search", values: [] }, shape_check: { published: true, source: "bazaar", checked: ["required"], problems: [] } })) as any,
  curated: { generated_at: "2026-12-01T00:00:00Z", sources: {}, rules: [], candidates: { operators: 0, endpoints: 0 }, excluded: [], excluded_counts: {}, cut_at_max: 80, items: [item("exa", "https://api.exa.ai/search", 0.007)] } as any,
  now: new Date("2026-12-16T00:00:00Z"),
})));

const external = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const participant = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
const agentKey = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");

function fakeWallets() {
  const log: string[] = [];
  const bal = new Map<string, bigint>();
  return {
    log, bal,
    agent: async () => agentKey as any,
    operator: async () => ({ address: "0x9999999999999999999999999999999999999999" }) as any,
    sendUsdc: async (_f: any, to: string, amount: bigint) => { log.push(`send ${to} ${amount}`); bal.set(to.toLowerCase(), (bal.get(to.toLowerCase()) ?? 0n) + amount); return "0xfree"; },
    withdraw: async (a: any, to: string, amount: bigint) => { log.push(`withdraw ${a.address}->${to} ${amount}`); bal.set(a.address.toLowerCase(), 0n); return "0xwd"; },
    balance: async (a: string) => bal.get(a.toLowerCase()) ?? 0n,
    payingFetch: (acct: any, base?: typeof fetch) => {
      const c = new x402Client();
      registerExactEvmScheme(c, { signer: acct });
      return wrapFetchWithPayment(base ?? fetch, c) as typeof fetch;
    },
  };
}

function setup() {
  setIndexForTest(index);
  const store = memoryStore();
  const wallets = fakeWallets();
  const h = questHandler({ cfg, store, wallets: wallets as any, server: resourceServerFor(facilitator), origin: ORIGIN, now: () => new Date("2026-12-16T10:00:00Z"), resolve: (async () => [{ address: "93.184.216.34", family: 4 }]) as any, live: (async (u: URL) => ({ url: u.toString(), host: u.host, checked_at: "t", items: [] })) as any });
  const call = (path: string, init?: RequestInit) => h.route(new Request(`${ORIGIN}${path}`, init));
  return { store, wallets, h, call };
}

test("402 names Base USDC, the price, payTo and the input/output shapes; bad input is refused unpaid", async () => {
  const { call } = setup();
  const r = await call("/quest/api/verdict?url=https://api.exa.ai/search&method=POST");
  assert.equal(r.status, 402);
  const pr: any = decodePaymentRequiredHeader(r.headers.get("payment-required")!);
  assert.equal(pr.accepts[0].network, "eip155:84532");
  assert.equal(pr.accepts[0].amount, "5000");
  assert.equal(pr.accepts[0].payTo, PAY_TO);
  assert.equal(pr.resource.url, `${ORIGIN}/quest/api/verdict`);
  assert.ok(pr.extensions.bazaar.info.input && pr.extensions.bazaar.info.output, "bazaar input and output published");
  assert.equal((await call("/quest/api/verdict")).status, 400);
  setIndexForTest(null);
});

test("an external wallet pays with @x402/fetch: verdict + share card, point to that address", async () => {
  const { call, store, h } = setup();
  const c = new x402Client();
  registerExactEvmScheme(c, { signer: external });
  const pay = wrapFetchWithPayment((async (i: any, init?: any) => call(new Request(i, init).url.replace(ORIGIN, ""), init instanceof Request ? undefined : { headers: new Request(i, init).headers })) as any, c);
  const r = await pay(`${ORIGIN}/quest/api/verdict?url=https://api.exa.ai/search&method=POST`);
  assert.equal(r.status, 200);
  const b: any = await r.json();
  assert.equal(b.recommendation, "pay_ok");
  assert.match(b.share_url, /^https:\/\/probe\.test\/quest\/v\/[0-9a-f]{12}$/);
  const lb = await leaderboard(store, new Date("2026-12-16T10:00:00Z"));
  assert.equal(lb.this_week.rows[0].points, 1);
  assert.equal(lb.this_week.rows[0].joined, false);
  const page = await h.share(new Request(b.share_url), "page", b.share_url.split("/").pop());
  assert.match(await page.text(), /og:image" content="https:\/\/probe\.test\/quest\/og\//);
  const st = await stats(store, new Date("2026-12-16T10:00:00Z"), 1);
  assert.deepEqual(st[0], { date: "2026-12-16", payments: 1, payers: 1, from_agents: 0, from_external: 1, free_funded: 0, self_funded: 1 });
  setIndexForTest(null);
});

test("join by SIWE → free runs once → run N via the agent → points to the participant → withdraw", async () => {
  const { call, store, wallets } = setup();
  const n = await (await call(`/quest/api/nonce?address=${participant.address}`)).json() as any;
  const signature = await participant.signMessage({ message: n.message });
  const j = await call("/quest/api/join", { method: "POST", body: JSON.stringify({ message: n.message, signature }) });
  assert.equal(j.status, 200, await j.clone().text());
  const jb: any = await j.json();
  assert.equal(jb.free.granted, true);
  assert.equal(wallets.log[0], `send ${agentKey.address} 25000`);
  const cookie = j.headers.get("set-cookie")!.split(";")[0];
  assert.equal(sessionOf(cfg, new Request(ORIGIN, { headers: { cookie } })), participant.address.toLowerCase());
  // Joining again never grants again.
  const n2 = await (await call(`/quest/api/nonce?address=${participant.address}`)).json() as any;
  const j2: any = await (await call("/quest/api/join", { method: "POST", body: JSON.stringify({ message: n2.message, signature: await participant.signMessage({ message: n2.message }) }) })).json();
  assert.equal(j2.free.reason, "already_granted");

  const run: any = await (await call("/quest/api/run", { method: "POST", headers: { cookie }, body: JSON.stringify({ url: "https://api.exa.ai/search", method: "POST", n: 5 }) })).json();
  assert.equal(run.job.targets.length, 5);
  const step: any = await (await call("/quest/api/run-step", { method: "POST", headers: { cookie }, body: JSON.stringify({ id: run.job.id }) })).json();
  assert.equal(step.job.done, 5, JSON.stringify(step.job.errors));
  assert.equal(step.job.txs.length, 5);
  assert.equal(step.job.finished, true);
  // Daily point cap is 3 in this config: 5 payments, 3 points; all 5 are counted in the stats.
  const lb = await leaderboard(store, new Date("2026-12-16T10:00:00Z"));
  assert.deepEqual(lb.this_week.rows.map((r) => [r.points, r.joined]), [[3, true]]);
  const st = await stats(store, new Date("2026-12-16T10:00:00Z"), 1);
  assert.equal(st[0].from_agents, 5);
  assert.equal(st[0].free_funded, 5); // the 5 free runs paid for all 5
  assert.equal(st[0].self_funded, 0);

  const me: any = await (await call("/quest/api/me", { headers: { cookie } })).json();
  assert.equal(me.points_this_week, 3);
  assert.equal(me.balance_usdc, 0.025);
  const wd: any = await (await call("/quest/api/withdraw", { method: "POST", headers: { cookie } })).json();
  assert.equal(wd.amount_usdc, 0.025);
  assert.equal(wallets.log.at(-1), `withdraw ${agentKey.address}->${participant.address} 25000`);
  setIndexForTest(null);
});

test("a failed free transfer names the operator to fund, and the same address gets the free runs afterwards", async () => {
  const { call, wallets } = setup();
  const send = wallets.sendUsdc;
  const join = async () => {
    const { message } = await (await call(`/quest/api/nonce?address=${participant.address}`)).json() as any;
    return (await (await call("/quest/api/join", { method: "POST", body: JSON.stringify({ message, signature: await participant.signMessage({ message }) }) })).json() as any).free;
  };
  wallets.sendUsdc = async () => { throw new Error("ERC20: transfer amount exceeds balance"); };
  assert.deepEqual(await join(), { granted: false, reason: "transfer_failed", message: "ERC20: transfer amount exceeds balance", operator: "0x9999999999999999999999999999999999999999" });
  wallets.sendUsdc = send;
  const ok = await join();
  assert.equal(ok.granted, true);
  assert.equal("operator" in ok, false);
  setIndexForTest(null);
});

test("points: idempotent by tx, weeks start Monday, daily cap", async () => {
  const s = memoryStore();
  const p = { payer: "0xAbc", path: "/quest/api/verdict", amount: "5000", tx: "0x1", network: "eip155:8453", ts: "2026-12-16T00:00:00Z" };
  assert.equal((await recordPayment(s, p, 2)).counted, true);
  assert.equal((await recordPayment(s, p, 2)).duplicate, true);
  await recordPayment(s, { ...p, tx: "0x2" }, 2);
  assert.equal((await recordPayment(s, { ...p, tx: "0x3" }, 2)).counted, false);
  assert.equal(weekOf(new Date("2026-12-16T00:00:00Z")), "2026-12-14");
  assert.equal(weekOf(new Date("2026-12-20T23:00:00Z")), "2026-12-14");
  assert.equal(weekOf(new Date("2026-12-21T00:00:00Z")), "2026-12-21");
  assert.deepEqual(await s.ztop(K.week("2026-12-14"), 5), [{ member: "0xabc", score: 2 }]);
});

test("withdrawal authorization is the USDC EIP-3009 typed data for the network", () => {
  const td = withdrawalTypedData(cfg, agentKey.address, participant.address, 25000n, 1000, `0x${"11".repeat(32)}`);
  assert.deepEqual(td.domain, { name: "USDC", version: "2", chainId: 84532, verifyingContract: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" });
  assert.equal(td.message.validBefore, 1600n);
});

test("agent payments use the free runs first, then count as self-funded", async () => {
  const s = memoryStore();
  await s.set(K.agentOwner("0xagent"), "0xowner");
  await s.set(K.freeLeft("0xowner"), 10000);
  const p = (tx: string, payer = "0xAgent") => ({ payer, path: "/quest/api/verdict", amount: "5000", tx, network: "eip155:84532", ts: "2026-12-16T10:00:00Z" });
  const r = [];
  for (const tx of ["0x1", "0x2", "0x3"]) r.push((await recordPayment(s, p(tx), 500)).funded);
  r.push((await recordPayment(s, p("0x4", "0xexternal"), 500)).funded);
  assert.deepEqual(r, ["free", "free", "self", "self"]);
  assert.equal((await recordPayment(s, p("0x3"), 500)).duplicate, true);
  const [d] = await stats(s, new Date("2026-12-16T12:00:00Z"), 1);
  assert.equal(d.free_funded, 2);
  assert.equal(d.self_funded, 2);
  assert.equal(Number(await s.get(K.freeLeft("0xowner"))), 0);
});
