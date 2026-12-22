// The quest's paid routes: x402 v2, exact scheme, Base USDC, settled by the CDP facilitator (the one
// x402scan indexes). Inside a Vercel function: unpaid → 402 with the input and output shapes in
// extensions.bazaar; paid → verify, prepare (a refusal is never charged), settle, then answer.
// Every settled payment is recorded for the quest's points; nothing goes into the Probe's records.
import { createCdpFacilitatorClient } from "@coinbase/cdp-sdk/x402";
import { type FacilitatorClient, HTTPFacilitatorClient, type RouteConfig, x402HTTPResourceServer, x402ResourceServer } from "@x402/core/server";
import { registerExactEvmScheme } from "@x402/evm/exact/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import type { QuestConfig } from "./config.js";
import { type Recorded, recordPayment } from "./points.js";
import type { Store } from "./store.js";

export type Shape = { input: Record<string, unknown>; inputSchema: Record<string, unknown>; output: { example: unknown; schema: Record<string, unknown> } };

export function routeConfig(cfg: QuestConfig, resource: string, description: string, shape: Shape): RouteConfig {
  return {
    accepts: [{ scheme: "exact", network: cfg.net.caip2, payTo: cfg.payTo, price: `$${cfg.priceUsd}`, maxTimeoutSeconds: 120 }],
    description,
    mimeType: "application/json",
    resource,
    extensions: declareDiscoveryExtension({ input: shape.input, inputSchema: shape.inputSchema, output: shape.output }),
  } as RouteConfig;
}

export function facilitatorFor(cfg: QuestConfig): FacilitatorClient {
  if (cfg.facilitatorUrl) return new HTTPFacilitatorClient({ url: cfg.facilitatorUrl });
  return createCdpFacilitatorClient({ apiKeyId: process.env.CDP_API_KEY_ID, apiKeySecret: process.env.CDP_API_KEY_SECRET });
}

export function resourceServerFor(facilitator: FacilitatorClient): x402ResourceServer {
  const s = new x402ResourceServer([facilitator]);
  registerExactEvmScheme(s);
  s.registerExtension(bazaarResourceServerExtension);
  return s;
}

function adapter(req: Request) {
  const u = new URL(req.url);
  return {
    getHeader: (n: string) => req.headers.get(n) || undefined,
    getMethod: () => req.method,
    getPath: () => u.pathname,
    getUrl: () => req.url,
    getAcceptHeader: () => req.headers.get("accept") || "",
    getUserAgent: () => req.headers.get("user-agent") || "",
    getQueryParams: () => Object.fromEntries(u.searchParams),
    getQueryParam: (n: string) => u.searchParams.get(n) ?? undefined,
    getBody: async () => undefined,
  };
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body ?? {}), { status, headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "access-control-expose-headers": "payment-required, payment-response, x-payment-response", ...headers } });

export type Prepared = { refuse: Response } | { commit: () => Promise<unknown> };

/** One paid route. `prepare` checks the input before anything is settled. */
export function paidRoute(a: { cfg: QuestConfig; server: x402ResourceServer; store: Store | null; rc: RouteConfig; prepare: (req: Request) => Promise<Prepared>; onRecorded?: (r: Recorded) => void; now?: () => Date }) {
  let http: x402HTTPResourceServer | null = null;
  let init: Promise<void> | null = null;
  return async (req: Request): Promise<Response> => {
    if (!a.cfg.payTo) return json(503, { error: "quest_not_configured", message: "QUEST_PAY_TO is not set" });
    // Bad input is refused before a 402 is shown, so nobody pays for a request that cannot be answered.
    const pre = await a.prepare(req);
    if ("refuse" in pre) return pre.refuse;
    http ??= new x402HTTPResourceServer(a.server, { "*": a.rc });
    try {
      await (init ??= http.initialize());
    } catch (e) {
      init = null;
      return json(503, { error: "payment_unavailable", message: `facilitator unreachable: ${(e as Error).message}` }, { "retry-after": "60" });
    }
    const ad = adapter(req);
    const ctx = { adapter: ad, path: ad.getPath(), method: req.method, paymentHeader: ad.getHeader("payment-signature") || ad.getHeader("x-payment") };
    const result: any = await http.processHTTPRequest(ctx as any);
    if (result.type === "payment-error") {
      const r = result.response;
      return new Response(r.isHtml ? r.body : JSON.stringify(r.body ?? {}), { status: r.status, headers: { ...r.headers, "content-type": r.isHtml ? "text/html" : "application/json", "access-control-allow-origin": "*", "access-control-expose-headers": "payment-required" } });
    }
    if (result.type !== "payment-verified") return json(402, { error: "payment_required" });
    const settled: any = await http.processSettlement(result.paymentPayload, result.paymentRequirements, result.declaredExtensions, { request: ctx, responseBody: Buffer.alloc(0), responseHeaders: {} } as any);
    if (!settled.success) return json(503, { error: "settlement_failed", reason: settled.errorReason ?? null, message: "Not charged. Retry shortly." }, { "retry-after": "30" });
    if (a.store && settled.payer && settled.transaction) {
      const rec = await recordPayment(a.store, {
        payer: settled.payer, path: ad.getPath(), amount: String(result.paymentRequirements?.amount ?? a.cfg.priceAtomic), tx: settled.transaction, network: settled.network, ts: (a.now?.() ?? new Date()).toISOString(),
      }, a.cfg.dailyPointCap).catch(() => null);
      if (rec) a.onRecorded?.(rec);
    }
    const body = await pre.commit();
    return json(200, body, settled.headers);
  };
}
