// One curated purchase: find how the endpoint is meant to be called, build that request, confirm
// that the same request unpaid answers 402, pay once, then check what came back (§2–§3).
import { LIMITS, USER_AGENT } from "../config.js";
import { errMsg, timedRequest } from "../http.js";
import { WITHHELD, hasPersonalData, redact } from "../personal.js";
import { fillHeaders, sellerUsage } from "../seller-usage.js";
import { type PaidRun, probePaid, toRecord } from "../probe-paid.js";
import { isOfficialUsdc, parse402, payableAccept } from "../x402.js";
import type { CuratedItem } from "./curate.js";
import type { Check } from "./judge.js";
import { CRITERIA_VERSION, type Judgment, type ShapeCheck, bodySkeleton, classify, fromProbeRow, shapeCheck } from "../verdict.js";
import { type BuiltRequest, type Definition, buildRequest, fetchDocs, fromBazaarShape, fromPaymentRequired, fromSellerInput } from "./request.js";
import { ENDPOINT_SITE } from "./sources.js";

type Ctx = Omit<Parameters<typeof probePaid>[1], "request" | "extra">;

/** x402 Endpoint's entry for this endpoint: an input definition when it carries one, and the docs link. */
async function x402EndpointEntry(id: string | null): Promise<{ def: Definition | null; source_url: string | null; note: string }> {
  if (!id) return { def: null, source_url: null, note: "not in the x402 Endpoint catalog" };
  try {
    const r = await fetch(`${ENDPOINT_SITE}/api/endpoints/${encodeURIComponent(id)}`, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return { def: null, source_url: null, note: `HTTP ${r.status}` };
    const e: any = await r.json();
    const input = e.input ?? e.request ?? e.params ?? null;
    const def = input ? fromBazaarShape("x402_endpoint", `${ENDPOINT_SITE}/api/endpoints/${id}`, input, null, e.output ?? null, null) : null;
    return { def, source_url: typeof e.source_url === "string" ? e.source_url : null, note: def ? "input definition" : "no input definition in the entry" };
  } catch (e) {
    return { def: null, source_url: null, note: errMsg(e) };
  }
}

export type CuratedRecord = ReturnType<typeof toRecord> & {
  pick: "curated"; curated_id: string; operator: string; operator_name: string;
  request: (Omit<BuiltRequest, "values"> & { values: BuiltRequest["values"] }) | null;
  request_tried: string[];
  /** Criteria v1's per-check results; null from v2 on (kept on old rows). */
  checks: Check[] | null;
  /** First 500 characters of the body (any status). */
  body_head: string | null;
  /** v2: the body against the output shape the seller published, and the body's keys/types (no values). */
  shape_check: ShapeCheck | null;
  body_skeleton: unknown;
  verdict: Judgment["verdict"];
  criteria_version: Judgment["criteria_version"];
  verdict_reason: string;
};

/** The verdict, decided by the one shared function (criteria v2) from the row's own facts. */
function judged<T extends Record<string, any>>(rec: T): T & Pick<CuratedRecord, "verdict" | "criteria_version" | "verdict_reason"> {
  const p = fromProbeRow(rec);
  const v = p ? classify(p) : { verdict: null, criteria_version: CRITERIA_VERSION, reason: "not a purchase row" };
  return { ...rec, verdict: v.verdict, criteria_version: v.criteria_version, verdict_reason: v.reason };
}

/** How the endpoint is called: checked seller docs first, then the 402, x402 Endpoint, the Bazaar, the docs found. */
async function prepare(item: CuratedItem, today: string) {
  const tried: string[] = [];
  const usage = sellerUsage();
  const headers = usage.headers[item.host]?.headers ?? null;
  const known = usage.inputs[item.url] ?? null;
  const bazaarDef = item.bazaar ? fromBazaarShape("bazaar", "CDP Bazaar (facilitator discovery)", item.bazaar.input, item.bazaar.inputSchema, item.bazaar.output, item.bazaar.outputSchema) : null;

  // 1. the 402 itself: ask once, unpaid, the way the best-known definition says (no parameters).
  let from402: Definition | null = null;
  let unreachable: string | null = null;
  try {
    const r = await timedRequest({ method: bazaarDef?.method ?? "GET", url: item.url, body: bazaarDef && bazaarDef.method !== "GET" ? {} : undefined });
    if (r.res.status === 402) {
      const doc = parse402((n) => r.res.headers.get(n), r.body.toString("utf8")).raw;
      from402 = fromPaymentRequired(doc);
      tried.push(`402: ${from402 ? from402.source_detail : "402 without an input definition"}`);
    } else tried.push(`402: HTTP ${r.res.status} without parameters`);
  } catch (e) {
    unreachable = errMsg(e);
    tried.push(`402: ${unreachable}`);
  }
  // 2. x402 Endpoint, 3. Bazaar (kept in curated.json), 4. the seller's docs (only if 1–3 had nothing).
  const xe = await x402EndpointEntry(item.x402_endpoint_id);
  tried.push(`x402 Endpoint: ${xe.note}`);
  let docs: Definition | null = null;
  if (!from402 && !xe.def && !bazaarDef) {
    const d = await fetchDocs(item.url, xe.source_url && /pay-skills|PAY\.md/i.test(xe.source_url) ? xe.source_url : null);
    docs = d.def;
    tried.push(`docs: ${d.def ? d.def.source_detail : d.tried.join(", ") || "none"}`);
  }
  const outputDef = [from402, xe.def, bazaarDef, docs].find((d) => d?.output)?.output ?? null;
  const built = buildRequest(item.url, { from402, x402Endpoint: xe.def, bazaar: bazaarDef, docs }, { description: item.description, today });
  if (known) tried.push(`seller docs: ${known.source_url} (checked ${known.checked})`);
  return { tried, unreachable, bazaarDef, headers, outputDef, built: known ? { ok: true as const, request: fromSellerInput(item.url, known), definition: built.ok ? built.definition : null } : built };
}

/** What the endpoint answers to the documented request, unpaid: the price its 402 asks, or why there is none. */
export async function quoteCurated(item: CuratedItem, today: string, payer: string | null = null): Promise<{ status: number | null; price_usd: number | null; detail: string }> {
  const { built, headers } = await prepare(item, today);
  if (!built.ok) return { status: null, price_usd: null, detail: `no published usage: ${built.tried.join(" | ")}` };
  try {
    const r = await timedRequest(built.request, fillHeaders(headers, payer));
    if (r.res.status !== 402) return { status: r.res.status, price_usd: null, detail: r.body.toString("utf8").slice(0, 200) };
    const a = payableAccept(parse402((n) => r.res.headers.get(n), r.body.toString("utf8")), LIMITS.perCall);
    return { status: 402, price_usd: a?.amount && /^\d+$/.test(a.amount) && isOfficialUsdc(a) ? Number(a.amount) / 1e6 : null, detail: a ? `${a.scheme} on ${a.network}` : "no Solana/Base accept" };
  } catch (e) {
    return { status: null, price_usd: null, detail: errMsg(e) };
  }
}

export async function buyCurated(item: CuratedItem, ctx: Ctx, today: string): Promise<CuratedRecord> {
  const base = { pick: "curated" as const, curated_id: item.id, operator: item.operator, operator_name: item.operator_name };
  const { tried, unreachable, bazaarDef, headers, outputDef, built } = await prepare(item, today);
  if (!built.ok) {
    const rec: any = {
      kind: "paid", ...(ctx.dryRun ? { dry_run: true } : {}), host: item.host, url: item.url, // No answer at all says nothing about whether the usage is published.
      skipped: unreachable ? `unreachable: ${unreachable}` : `no_usage: ${built.tried.join(" | ")}`, ...base,
      request: null, request_tried: [...tried, ...built.tried], checks: null, body_head: null, shape_check: null, body_skeleton: null,
    };
    return judged(rec);
  }
  const req = built.request;

  // 5–6. the same request unpaid must answer 402 (inside probePaid), then one payment.
  const run: PaidRun = await probePaid(
    { host: item.host, url: req.url, endpoint_id: item.id, price_usd: item.price_usd ?? 0, networks: [] } as any,
    { ...ctx, request: { method: req.method, url: req.url, body: req.body, content_type: req.content_type, ...(headers ? { headers } : {}) }, extra: { pick: "curated", curated_id: item.id } },
  );
  // v2 shape check on a 2xx body, while the body is at hand (the body itself is not kept).
  let shape_check: ShapeCheck | null = null;
  let body_skeleton: unknown = null;
  const body = run._body ?? null;
  const ok2xx = run.http_status !== null && run.http_status >= 200 && run.http_status < 300;
  if (ok2xx && body && body.length) {
    const output = built.definition?.output ?? bazaarDef?.output ?? outputDef;
    shape_check = shapeCheck({
      body, contentType: run.response_content_type ?? null, output,
      source: built.definition?.output ? built.definition.source_detail : bazaarDef?.output ? "CDP Bazaar output" : null,
      values: req.values.map((v) => ({ name: v.name, value: v.value })),
    });
    try {
      body_skeleton = bodySkeleton(JSON.parse(body.toString("utf8")));
    } catch {
      body_skeleton = null;
    }
  }
  // The whole body is looked at, not only the 500 characters kept: the head is published.
  const text = body && body.length ? body.toString("utf8") : null;
  const personal = hasPersonalData(text) || hasPersonalData(run.error_body);
  const body_head = personal ? WITHHELD : text !== null ? text.slice(0, 500) : (run.error_body ?? null);
  if (personal) {
    // The checks can quote a value from the body; the skeleton can hold a value used as a key.
    if (shape_check) shape_check = { ...shape_check, problems: shape_check.problems.map((p) => redact(p)) };
    if (body_skeleton && hasPersonalData(JSON.stringify(body_skeleton))) body_skeleton = null;
  }
  const rec: any = { ...toRecord(run), ...base, request: req, request_tried: tried, checks: null, body_head, shape_check, body_skeleton };
  return judged(rec);
}
