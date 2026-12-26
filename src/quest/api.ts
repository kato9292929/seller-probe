// Seller Probe Quest, one Vercel function (api/quest.js) behind /quest/api/*, /quest/v/:id, /quest/og/:id.
// Paid: verdict, my-endpoint, verified (same lookups as /api/v1/check and the MCP tools).
// Free: info, nonce, join (Sign-In with Ethereum), me, run, run-step, withdraw, leaderboard, stats.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { decodePaymentResponseHeader } from "@x402/core/http";
import { createPublicClient, getAddress, http, isAddress } from "viem";
import { createSiweMessage, parseSiweMessage, verifySiweMessage } from "viem/siwe";
import type { CheckLang } from "../check.js";
import { SITE, checkBeforePaying, findVerified, loadIndex, myEndpointReport, runLive } from "../mcp.js";
import { validateTarget } from "../check.js";
import { normHost } from "../mcp-index.js";
import { VERDICT_LABEL, type Verdict } from "../verdict.js";
import { type QuestConfig, questConfig } from "./config.js";
import { type Prepared, type Shape, json, paidRoute, resourceServerFor, routeConfig, facilitatorFor } from "./paywall.js";
import { K, dayOf, leaderboard, lower, stats, weekOf } from "./points.js";

async function statsBody(s: Store, now: Date) {
  const days = await stats(s, now);
  const sum = (k: "payments" | "from_agents" | "from_external" | "free_funded" | "self_funded") => days.reduce((n, d) => n + d[k], 0);
  return { totals_30d: { payments: sum("payments"), from_agents: sum("from_agents"), from_external: sum("from_external"), free_funded: sum("free_funded"), self_funded: sum("self_funded") }, days };
}
import { type Store, upstashStore } from "./store.js";
import { type Account, type Wallets, cdpWallets } from "./wallets.js";
import { shareHtml, shareImage } from "./share.js";

export type Deps = { cfg: QuestConfig; store: Store | null; wallets: Wallets | null; server?: ReturnType<typeof resourceServerFor>; now?: () => Date; origin?: string; live?: Parameters<typeof runLive>[3]; resolve?: Parameters<typeof validateTarget>[1] };

const langOf = (v: string | null): CheckLang => (v === "ja" || v === "zh" ? v : "en");
const DAY = 86_400;
const MAX_RUNS = 100;

// ---------------------------------------------------------------- shapes published in the 402

const VERDICT_SHAPE = {
  input: { url: "https://api.exa.ai/search", method: "POST" },
  inputSchema: { type: "object", properties: { url: { type: "string", description: "The x402 endpoint you are about to pay" }, method: { type: "string", description: "HTTP method you will use (default GET)" }, lang: { type: "string", enum: ["en", "ja", "zh"] } }, required: ["url"] },
  output: {
    example: { match: "endpoint", recommendation: "pay_ok", latest_verdict: { code: "C3", label: "Delivered as published", date: "2026-12-14" }, badge: { code: "C3", purchases_counted: 3 }, evidence: { tx: "0x…", explorer_url: "https://basescan.org/tx/0x…" }, probe_sent_input: { method: "POST" }, share_url: "https://probe.x402jp.com/quest/v/abc123" },
    schema: { type: "object", properties: { match: { type: "string" }, recommendation: { type: "string" }, latest_verdict: { type: ["object", "null"] }, badge: { type: ["object", "null"] }, evidence: { type: ["object", "null"] }, probe_sent_input: { type: ["object", "null"] }, share_url: { type: "string" } }, required: ["match", "recommendation", "share_url"] },
  },
};
const MY_SHAPE = {
  input: { url: "https://api.example.com/x402/data", method: "GET" },
  inputSchema: { type: "object", properties: { url: { type: "string", description: "Your endpoint (https)" }, method: { type: "string" }, lang: { type: "string", enum: ["en", "ja", "zh"] } }, required: ["url"] },
  output: {
    example: { record: { match: "none", recommendation: "unknown" }, live_check: { items: [{ id: "status_402", status: "pass", fix: null }] }, missing_for_c3: [{ item: "output_shape_published", ok: false, fix: "Publish the output shape…" }], listing: { listed: false } },
    schema: { type: "object", properties: { record: { type: "object" }, live_check: { type: ["object", "null"] }, missing_for_c3: { type: "array" }, listing: { type: ["object", "null"] } }, required: ["record", "missing_for_c3"] },
  },
};
const VERIFIED_SHAPE = {
  input: { network: "base", max_price: "0.01", query: "search" },
  inputSchema: { type: "object", properties: { network: { type: "string", enum: ["base", "solana"] }, max_price: { type: "string", description: "USD per call" }, query: { type: "string" }, include_unverified: { type: "string", enum: ["true", "false"] } } },
  output: {
    example: { count: 1, endpoints: [{ seller: "Exa", method: "POST", url: "https://api.exa.ai/search", price_usd: 0.007, network: "base", badge: "C3", last_purchase: "2026-12-14" }] },
    schema: { type: "object", properties: { count: { type: "number" }, endpoints: { type: "array" } }, required: ["count", "endpoints"] },
  },
};

// ---------------------------------------------------------------- session (SIWE)

const sign = (secret: string, v: string) => createHmac("sha256", secret).update(v).digest("base64url");
export function sessionCookie(cfg: QuestConfig, addr: string, now = Date.now()) {
  const exp = Math.floor(now / 1000) + 30 * DAY;
  const v = `${lower(addr)}.${exp}`;
  return `qs=${v}.${sign(cfg.sessionSecret, v)}; Path=/quest; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * DAY}`;
}
export function sessionOf(cfg: QuestConfig, req: Request, now = Date.now()): string | null {
  if (!cfg.sessionSecret) return null;
  const m = /(?:^|;\s*)qs=([^;]+)/.exec(req.headers.get("cookie") ?? "");
  if (!m) return null;
  const [addr, exp, mac] = m[1].split(".");
  if (!addr || !exp || !mac || Number(exp) * 1000 < now) return null;
  const want = Buffer.from(sign(cfg.sessionSecret, `${addr}.${exp}`));
  const got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got) ? addr : null;
}

// ---------------------------------------------------------------- handlers

export function questHandler(d: Deps) {
  const cfg = d.cfg;
  const now = () => d.now?.() ?? new Date();
  // Built on first paid request: without CDP keys (or QUEST_FACILITATOR_URL) the CDP facilitator cannot be made.
  let server = d.server ?? null;
  const canSettle = () => !!d.server || cfg.cdpReady || !!cfg.facilitatorUrl;
  const liveLast = new Map<string, number>();
  const routes = new Map<string, (req: Request) => Promise<Response>>();
  const originOf = (req: Request) => d.origin ?? new URL(req.url).origin;
  const resource = (req: Request, op: string) => `${originOf(req)}/quest/api/${op}`;

  const verdictPrepare = async (req: Request): Promise<Prepared> => {
    const q = new URL(req.url).searchParams;
    const url = q.get("url");
    if (!url) return { refuse: json(400, { error: "missing_url", message: "GET /quest/api/verdict?url=https://…&method=POST" }) };
    const index = await loadIndex(originOf(req));
    const r: any = checkBeforePaying(index, url, q.get("method") ?? "GET", langOf(q.get("lang")));
    if (r.error) return { refuse: json(400, { error: "bad_url", message: r.error }) };
    return {
      commit: async () => {
        const id = createHash("sha256").update(`${r.query.url}|${r.query.method}|${r.latest_verdict?.date ?? ""}|${r.badge?.code ?? ""}`).digest("hex").slice(0, 12);
        if (d.store) {
          await d.store.set(`q:v:${id}`, {
            url: r.query.url, method: r.query.method, seller: r.seller ?? normHost(new URL(r.query.url).host), recommendation: r.recommendation,
            verdict: r.latest_verdict ? { ...r.latest_verdict, label: VERDICT_LABEL[r.latest_verdict.code as Verdict].en } : null, badge: r.badge ?? null, explorer_url: r.evidence?.explorer_url ?? null, probe_page: r.probe_page, created_at: now().toISOString(),
          }, { ex: 120 * DAY });
        }
        return { ...r, share_url: `${originOf(req)}/quest/v/${id}` };
      },
    };
  };
  const myPrepare = async (req: Request): Promise<Prepared> => {
    const q = new URL(req.url).searchParams;
    const url = q.get("url");
    const lang = langOf(q.get("lang"));
    if (!url) return { refuse: json(400, { error: "missing_url", message: "GET /quest/api/my-endpoint?url=https://…" }) };
    const v = await validateTarget(url, d.resolve, lang);
    if ("error" in v) return { refuse: json(400, { error: "bad_url", message: v.error }) };
    const host = normHost(v.url.host);
    const last = liveLast.get(host);
    const wait = last ? Math.ceil((60_000 - (Date.now() - last)) / 1000) : 0;
    if (wait > 0) return { refuse: json(429, { error: "rate_limited", message: `One live check per host per minute (wait ${wait} s). Not charged.`, retry_after_seconds: wait }, { "retry-after": String(wait) }) };
    return {
      commit: async () => {
        liveLast.set(host, Date.now());
        const index = await loadIndex(originOf(req));
        return myEndpointReport(index, url, q.get("method") ?? "GET", lang, await runLive(v.url, originOf(req), lang, d.live), now());
      },
    };
  };
  const verifiedPrepare = async (req: Request): Promise<Prepared> => {
    const q = new URL(req.url).searchParams;
    const network = q.get("network");
    if (network && network !== "base" && network !== "solana") return { refuse: json(400, { error: "bad_network", message: "network is base or solana" }) };
    const mp = q.get("max_price");
    if (mp != null && !(Number(mp) >= 0)) return { refuse: json(400, { error: "bad_max_price" }) };
    return {
      commit: async () => {
        const index = await loadIndex(originOf(req));
        const rows = findVerified(index, { query: q.get("query") ?? undefined, network: network ?? undefined, max_price: mp != null ? Number(mp) : undefined, include_unverified: q.get("include_unverified") === "true" });
        return { count: rows.length, criteria_version: index.criteria_version, data_as_of: index.generated_at, endpoints: rows };
      },
    };
  };
  const paid = (op: string, desc: string, shape: Shape, prepare: (req: Request) => Promise<Prepared>) => async (req: Request) => {
    if (!canSettle()) return json(503, { error: "quest_not_configured", message: "CDP keys are not set" });
    server ??= resourceServerFor(facilitatorFor(cfg));
    let h = routes.get(`${op}|${originOf(req)}`);
    if (!h) routes.set(`${op}|${originOf(req)}`, (h = paidRoute({ cfg, server, store: d.store, rc: routeConfig(cfg, resource(req, op), desc, shape), prepare, now })));
    return h(req);
  };
  const verdict = paid("verdict", "Seller Probe verdict for an x402 endpoint before you pay it: recommendation, latest verdict, badge over the last three weekly purchases, evidence tx and the input the Probe sent.", VERDICT_SHAPE, verdictPrepare);
  const myEndpoint = paid("my-endpoint", "Seller Probe check of your own x402 endpoint: live 402 check with fixes, what is missing for C3, listing status.", MY_SHAPE, myPrepare);
  const verified = paid("verified", "x402 endpoints whose last three Seller Probe purchases were delivered as published (C3), cheapest first.", VERIFIED_SHAPE, verifiedPrepare);

  /** fetch for the agent: requests to this quest's own API go to the handler in-process (same public URL). */
  const selfFetch = (origin: string): typeof fetch => (async (input: any, init?: any) => {
    const req = input instanceof Request ? input : new Request(input, init);
    if (req.url.startsWith(`${origin}/quest/api/`)) return route(req);
    return fetch(req);
  }) as typeof fetch;

  const needStore = () => (d.store ? null : json(503, { error: "quest_not_configured", message: "Upstash Redis is not connected" }));
  const needWallets = () => (d.wallets && cfg.walletReady ? null : json(503, { error: "quest_not_configured", message: "CDP keys are not set" }));

  async function nonce(req: Request) {
    const miss = needStore();
    if (miss) return miss;
    const address = new URL(req.url).searchParams.get("address") ?? "";
    if (!isAddress(address)) return json(400, { error: "bad_address" });
    const n = randomBytes(12).toString("hex");
    await d.store!.set(`q:nonce:${n}`, 1, { ex: 600 });
    const u = new URL(originOf(req));
    const message = createSiweMessage({
      domain: u.host, address: getAddress(address), uri: `${u.origin}/quest`, version: "1", chainId: cfg.net.chainId, nonce: n,
      statement: "Join Seller Probe Quest. This signature costs nothing and moves no funds.", issuedAt: now(), expirationTime: new Date(now().getTime() + 600_000),
    });
    return json(200, { message });
  }

  async function join(req: Request) {
    const miss = needStore() ?? needWallets();
    if (miss) return miss;
    const b = (await req.json().catch(() => null)) as { message?: string; signature?: `0x${string}` } | null;
    if (!b?.message || !b.signature) return json(400, { error: "missing_signature" });
    const f = parseSiweMessage(b.message);
    const u = new URL(originOf(req));
    if (f.domain !== u.host || !f.address || !f.nonce) return json(400, { error: "bad_message" });
    if (!(await d.store!.get(`q:nonce:${f.nonce}`))) return json(400, { error: "nonce_expired" });
    const client = createPublicClient({ transport: http(process.env.QUEST_RPC_URL || cfg.net.rpc) });
    const ok = await verifySiweMessage(client, { message: b.message, signature: b.signature, domain: u.host, nonce: f.nonce, time: now() }).catch(() => false);
    if (!ok) return json(401, { error: "bad_signature" });
    await d.store!.del(`q:nonce:${f.nonce}`);
    const addr = lower(f.address);
    const agent = await d.wallets!.agent(addr);
    await d.store!.set(K.agentOwner(agent.address), addr);
    await d.store!.set(K.participant(addr), { joined_at: now().toISOString(), agent: agent.address }, { nx: true });
    const free = await grantFree(addr, agent);
    return new Response(JSON.stringify({ address: addr, agent: agent.address, free }), { status: 200, headers: { "content-type": "application/json", "set-cookie": sessionCookie(cfg, addr) } });
  }

  /** The free runs: once per participant address, within the operator's daily cap. */
  async function grantFree(addr: string, agent: Account) {
    const amount = cfg.priceAtomic * BigInt(cfg.freeRuns);
    if (amount <= 0n) return { granted: false, reason: "disabled" };
    if (!(await d.store!.set(`q:free:${addr}`, now().toISOString(), { nx: true }))) return { granted: false, reason: "already_granted" };
    const capKey = `q:freecap:${dayOf(now())}`;
    const total = await d.store!.incrby(capKey, Number(amount), 2 * DAY);
    if (total > cfg.freeDailyCapUsd * 1e6) {
      await d.store!.incrby(capKey, -Number(amount));
      await d.store!.del(`q:free:${addr}`);
      return { granted: false, reason: "daily_cap_reached" };
    }
    let operator: string | undefined;
    try {
      const op = await d.wallets!.operator();
      operator = op.address;
      const tx = await d.wallets!.sendUsdc(op, agent.address, amount);
      await d.store!.set(`q:free:${addr}`, { at: now().toISOString(), tx, amount: amount.toString() });
      await d.store!.set(K.freeLeft(addr), Number(amount), { ex: 400 * DAY });
      return { granted: true, runs: cfg.freeRuns, tx, explorer_url: `${cfg.net.explorer}/tx/${tx}` };
    } catch (e) {
      await d.store!.incrby(capKey, -Number(amount));
      await d.store!.del(`q:free:${addr}`);
      return { granted: false, reason: "transfer_failed", message: (e as Error).message.slice(0, 200), operator };
    }
  }

  async function me(req: Request) {
    const miss = needStore();
    if (miss) return miss;
    const addr = sessionOf(cfg, req);
    if (!addr) return json(401, { error: "not_signed_in" });
    const p = await d.store!.get<{ agent: `0x${string}`; joined_at: string }>(K.participant(addr));
    if (!p) return json(401, { error: "not_joined" });
    const bal = d.wallets ? await d.wallets.balance(p.agent).catch(() => null) : null;
    const week = weekOf(now());
    const top = await d.store!.ztop(K.week(week), 1000);
    const mine = top.findIndex((r) => r.member === addr);
    return json(200, {
      address: addr, agent: p.agent, joined_at: p.joined_at, network: cfg.network, price_usd: cfg.priceUsd,
      balance_usdc: bal == null ? null : Number(bal) / 1e6, runs_left: bal == null ? null : Number(bal / (cfg.priceAtomic || 1n)),
      week_start: week, points_this_week: mine >= 0 ? top[mine].score : 0, rank_this_week: mine >= 0 ? mine + 1 : null,
      points_today: Number(await d.store!.get(K.dayPoints(dayOf(now()), addr))) || 0, daily_point_cap: cfg.dailyPointCap,
      free: await d.store!.get(`q:free:${addr}`), job: await d.store!.get(`q:jobof:${addr}`),
    });
  }

  type Job = { id: string; participant: string; agent: `0x${string}`; targets: { url: string; method: string }[]; done: number; failed: number; txs: string[]; errors: string[]; created_at: string; finished: boolean };

  async function run(req: Request) {
    const miss = needStore() ?? needWallets();
    if (miss) return miss;
    const addr = sessionOf(cfg, req);
    if (!addr) return json(401, { error: "not_signed_in" });
    const p = await d.store!.get<{ agent: `0x${string}` }>(K.participant(addr));
    if (!p) return json(401, { error: "not_joined" });
    const b = (await req.json().catch(() => ({}))) as { url?: string; method?: string; n?: number; listed?: boolean };
    const n = Math.floor(Number(b.n));
    if (!(n >= 1 && n <= MAX_RUNS)) return json(400, { error: "bad_n", message: `n is 1 to ${MAX_RUNS}` });
    const cur = await d.store!.get<string>(`q:jobof:${addr}`);
    if (cur) {
      const j = await d.store!.get<Job>(`q:job:${cur}`);
      if (j && !j.finished) return json(409, { error: "job_running", job: j });
    }
    let targets: { url: string; method: string }[];
    if (b.listed || !b.url) {
      const index = await loadIndex(originOf(req));
      const eps = index.endpoints;
      if (!eps.length) return json(503, { error: "no_endpoints" });
      targets = Array.from({ length: n }, (_, i) => eps[(Date.now() + i * 7919) % eps.length]).map((e) => ({ url: e.url, method: e.method }));
    } else {
      try {
        new URL(b.url);
      } catch {
        return json(400, { error: "bad_url" });
      }
      targets = Array.from({ length: n }, () => ({ url: b.url!, method: (b.method || "GET").toUpperCase() }));
    }
    const job: Job = { id: randomBytes(8).toString("hex"), participant: addr, agent: p.agent, targets, done: 0, failed: 0, txs: [], errors: [], created_at: now().toISOString(), finished: false };
    await d.store!.set(`q:job:${job.id}`, job, { ex: 7 * DAY });
    await d.store!.set(`q:jobof:${addr}`, job.id, { ex: 7 * DAY });
    return json(200, { job });
  }

  /** Runs the next payments of a job within a time budget; the page calls it until finished. */
  async function runStep(req: Request, budgetMs = 40_000) {
    const miss = needStore() ?? needWallets();
    if (miss) return miss;
    const addr = sessionOf(cfg, req);
    if (!addr) return json(401, { error: "not_signed_in" });
    const id = String(((await req.json().catch(() => ({}))) as any).id ?? "");
    const job = await d.store!.get<Job>(`q:job:${id}`);
    if (!job || job.participant !== addr) return json(404, { error: "no_job" });
    if (job.finished) return json(200, { job });
    if (!(await d.store!.set(`q:joblock:${id}`, 1, { nx: true, ex: 70 }))) return json(409, { error: "step_running", job });
    const t0 = Date.now();
    try {
      const agent = await d.wallets!.agent(addr);
      const origin = originOf(req);
      const pay = d.wallets!.payingFetch(agent, selfFetch(origin));
      while (job.done + job.failed < job.targets.length && Date.now() - t0 < budgetMs) {
        const t = job.targets[job.done + job.failed];
        const r = await pay(`${origin}/quest/api/verdict?url=${encodeURIComponent(t.url)}&method=${encodeURIComponent(t.method)}`).catch((e) => e as Error);
        if (r instanceof Response && r.ok) {
          job.done++;
          const h = r.headers.get("payment-response") || r.headers.get("x-payment-response");
          const tx = h ? (decodePaymentResponseHeader(h) as any)?.transaction : null;
          if (tx) job.txs.push(tx);
        } else {
          job.failed++;
          const msg = r instanceof Response ? `HTTP ${r.status} ${(await r.text()).slice(0, 160)}` : String(r.message).slice(0, 160);
          job.errors.push(msg);
          // An empty wallet stops the job instead of failing every remaining run.
          if (/insufficient|balance|402/i.test(msg)) {
            job.failed += job.targets.length - (job.done + job.failed);
            break;
          }
        }
        await d.store!.set(`q:job:${id}`, job, { ex: 7 * DAY });
      }
      job.finished = job.done + job.failed >= job.targets.length;
      await d.store!.set(`q:job:${id}`, job, { ex: 7 * DAY });
      return json(200, { job });
    } finally {
      await d.store!.del(`q:joblock:${id}`);
    }
  }

  async function withdraw(req: Request) {
    const miss = needStore() ?? needWallets();
    if (miss) return miss;
    const addr = sessionOf(cfg, req);
    if (!addr) return json(401, { error: "not_signed_in" });
    const p = await d.store!.get<{ agent: `0x${string}` }>(K.participant(addr));
    if (!p) return json(401, { error: "not_joined" });
    const agent = await d.wallets!.agent(addr);
    const bal = await d.wallets!.balance(agent.address);
    if (bal <= 0n) return json(400, { error: "empty", message: "Nothing to withdraw" });
    const tx = await d.wallets!.withdraw(agent, getAddress(addr), bal);
    await d.store!.del(K.freeLeft(addr)); // unspent free runs left with the withdrawal
    return json(200, { amount_usdc: Number(bal) / 1e6, to: addr, tx, explorer_url: `${cfg.net.explorer}/tx/${tx}` });
  }

  async function info(req: Request) {
    const index = await loadIndex(originOf(req)).catch(() => null);
    return json(200, {
      network: cfg.network, price_usd: cfg.priceUsd, pay_to: cfg.payTo || null, free_runs: cfg.freeRuns, daily_point_cap: cfg.dailyPointCap, max_runs: MAX_RUNS,
      ready: { payments: !!cfg.payTo && (cfg.cdpReady || !!cfg.facilitatorUrl), wallets: cfg.walletReady, store: !!d.store },
      paid_routes: ["verdict", "my-endpoint", "verified"].map((op) => `${originOf(req)}/quest/api/${op}`),
      endpoints: (index?.endpoints ?? []).map((e) => ({ url: e.url, method: e.method, seller: e.seller, badge: e.badge })),
    }, { "cache-control": "public, max-age=60" });
  }

  async function route(req: Request): Promise<Response> {
    const u = new URL(req.url);
    const op = u.pathname.replace(/^\/quest\/api\//, "");
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "payment-signature, x-payment, content-type", "access-control-expose-headers": "payment-required, payment-response" } });
    switch (op) {
      case "verdict": return verdict(req);
      case "my-endpoint": return myEndpoint(req);
      case "verified": return verified(req);
      case "info": return info(req);
      case "nonce": return nonce(req);
      case "join": return join(req);
      case "me": return me(req);
      case "run": return run(req);
      case "run-step": return runStep(req);
      case "withdraw": return withdraw(req);
      case "leaderboard": return d.store ? json(200, { ...(await leaderboard(d.store, now())), note: "Prizes go only to addresses that joined by signing in (joined: true)." }, { "cache-control": "public, max-age=30" }) : needStore()!;
      case "stats": return d.store ? json(200, { ...(await statsBody(d.store, now())), note: "Quest payments only; not part of Seller Probe's purchase records or verdicts. free_funded: paid from the free runs the Probe funded; self_funded: paid with the participant's or external payer's own USDC." }, { "cache-control": "public, max-age=60" }) : needStore()!;
      default: return json(404, { error: "not_found" });
    }
  }

  return {
    route,
    /** /quest/v/:id (HTML with OGP) and /quest/og/:id (PNG). */
    async share(req: Request, kind: "page" | "image", id: string) {
      const v = d.store && /^[0-9a-f]{12}$/.test(id) ? await d.store.get<any>(`q:v:${id}`) : null;
      if (!v) return new Response("Not found", { status: 404 });
      return kind === "page" ? shareHtml(originOf(req), id, v) : shareImage(v);
    },
  };
}

let handler: ReturnType<typeof questHandler> | null = null;
/** The production entry (api/quest.js): op from the rewrite, the public URL rebuilt so 402s name /quest/api/<op>. */
export async function handleQuest(req: Request): Promise<Response> {
  const cfg = questConfig();
  handler ??= questHandler({ cfg, store: upstashStore(), wallets: cfg.walletReady ? cdpWallets(cfg) : null, origin: process.env.QUEST_ORIGIN || undefined });
  const u = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") ?? u.host;
  const origin = process.env.QUEST_ORIGIN || `https://${host}`;
  const kind = u.searchParams.get("kind");
  const op = u.searchParams.get("op") ?? "";
  u.searchParams.delete("op");
  u.searchParams.delete("kind");
  if (kind === "page" || kind === "image") return handler.share(new Request(`${origin}/quest/v/${op}`, req), kind, op);
  const qs = u.searchParams.toString();
  const pub = new Request(`${origin}/quest/api/${op}${qs ? `?${qs}` : ""}`, { method: req.method, headers: req.headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer() });
  return handler.route(pub);
}
export { errorResponse } from "./cdp-error.js";
export { SITE };
