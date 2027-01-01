// Judgment criteria v3: one function decides the verdict of any purchase, wherever it happened
// (the Probe's weekly purchases, wallet payments through AgentPay402, other work). The verdict is
// decided only from observable facts: the transfer on chain, the HTTP response, and the output shape
// the seller published. No verdict rests on the Probe's reading of who was at fault.
//
//   A  stopped before payment      A1 no published usage · A2 price over the cap · A3 unsupported scheme/network
//   -  not measured                the request, sent before any payment, got no 402: no purchase was tried
//   B  payment sent, no transfer   B1 4xx (not 402) · B2 402 kept coming · B3 5xx / timeout · B4 2xx without a transfer
//   C  transfer confirmed on chain C1 not 2xx / timeout / empty body · C2 2xx, does not fit the published shape
//                                  C3 2xx, fits the published shape · C4 2xx, no shape published
//
// Pure: reads records, writes nothing. Old log rows are read through `fromProbeRow`, so changing the
// criteria (and CRITERIA_VERSION) re-judges the whole history at read time; log/ is never rewritten.
import { createHash } from "node:crypto";
import { schemaProblems } from "./curated/judge.js";
import { outcomeOf } from "./outcome.js";

export const CRITERIA_VERSION = "v3" as const;

export const VERDICTS = ["A1", "A2", "A3", "B1", "B2", "B3", "B4", "C1", "C2", "C3", "C4"] as const;
export type Verdict = (typeof VERDICTS)[number];

type L = { ja: string; en: string; zh: string };
export const VERDICT_LABEL: Record<Verdict, L> = {
  A1: { ja: "使い方の公開なし", en: "No published usage", zh: "未公开调用方式" },
  A2: { ja: "価格超過", en: "Over the price cap", zh: "超出价格上限" },
  A3: { ja: "方式・ネットワーク非対応", en: "Unsupported scheme or network", zh: "不支持的方式或网络" },
  B1: { ja: "送金なし・断られた", en: "No transfer, refused", zh: "未转账・被拒绝" },
  B2: { ja: "送金なし・決済を受け付けない", en: "No transfer, payment not accepted", zh: "未转账・不接受付款" },
  B3: { ja: "送金なし・seller側の障害", en: "No transfer, seller-side failure", zh: "未转账・卖家侧故障" },
  B4: { ja: "送金なし・届いた", en: "Delivered without a transfer", zh: "未转账・已交付" },
  C1: { ja: "払ったが届かない", en: "Paid, not delivered", zh: "已付款・未交付" },
  C2: { ja: "届いた・説明と違う", en: "Delivered, not as published", zh: "已交付・与说明不符" },
  C3: { ja: "届いた・説明どおり", en: "Delivered as published", zh: "已交付・与说明一致" },
  C4: { ja: "届いた・形は確認できない", en: "Delivered, shape not published", zh: "已交付・无法确认格式" },
};
export const VERDICT_DEFINITION: Record<Verdict, L> = {
  A1: {
    ja: "決済の前に止めた。入力の形（呼び方）が 402・x402 Endpoint・Bazaar・docs のどこにも公開されていない。",
    en: "Stopped before paying: the input shape (how to call it) is published nowhere (the 402, x402 Endpoint, the Bazaar, docs).",
    zh: "付款前停止：输入格式（调用方式）在 402、x402 Endpoint、Bazaar、文档中均未公开。",
  },
  A2: { ja: "決済の前に止めた。402 の金額が 1コールの上限を超える。", en: "Stopped before paying: the 402 asked more than the per-call cap.", zh: "付款前停止：402 的金额超过每次调用的上限。" },
  A3: {
    ja: "決済の前に止めた。402 が示す方式・ネットワーク・資産が、Probe の払える組み合わせ（exact・Base/Solana の USDC）に無い。",
    en: "Stopped before paying: the 402 offers no scheme, network and asset the Probe pays (exact, USDC on Base/Solana).",
    zh: "付款前停止：402 提供的方式、网络、资产中没有 Probe 可支付的组合（exact、Base/Solana 上的 USDC）。",
  },
  B1: {
    ja: "支払いを付けて送ったが、チェーン上で送金が確定していない。応答は 4xx（402 以外）。送った入力の出どころと応答の本文を記録に残し、原因がどちらにあるかは判定しない。",
    en: "A payment was sent but no transfer is confirmed on chain; the response was a 4xx (not 402). Where the input came from and the response body are kept; whose fault it was is not judged.",
    zh: "已附付款发送，但链上未确认转账；响应为 4xx（402 以外）。记录所发送输入的来源与响应正文，不判定原因在哪一方。",
  },
  B2: { ja: "チェーン上で送金が確定していない。支払いを付けても 402 が返った。", en: "No transfer is confirmed on chain; a 402 came back even with payment.", zh: "链上未确认转账；附上付款后仍返回 402。" },
  B3: { ja: "チェーン上で送金が確定していない。応答は 5xx か、時間切れ・接続できない。", en: "No transfer is confirmed on chain; the response was a 5xx, a timeout or no connection.", zh: "链上未确认转账；响应为 5xx、超时或无法连接。" },
  B4: { ja: "チェーン上で送金が確定していないのに、2xx で本文が届いた。", en: "No transfer is confirmed on chain, yet a 2xx came back with a body.", zh: "链上未确认转账，却返回了 2xx 和正文。" },
  C1: { ja: "チェーン上で送金が確定した。応答は 2xx 以外・時間切れ、または本文が空の 2xx。", en: "The transfer is confirmed on chain; the response was not a 2xx, timed out, or was a 2xx with an empty body.", zh: "链上已确认转账；响应不是 2xx、超时，或是正文为空的 2xx。" },
  C2: {
    ja: "チェーン上で送金が確定し、2xx で届いたが、seller が公開した出力の形（必須の項目・型・content-type）に合わない。",
    en: "The transfer is confirmed on chain and a 2xx came back, but it does not fit the output shape the seller published (required fields, types, content-type).",
    zh: "链上已确认转账并返回 2xx，但不符合卖家公开的输出格式（必填项、类型、content-type）。",
  },
  C3: {
    ja: "チェーン上で送金が確定し、2xx で届き、seller が公開した出力の形（必須の項目・型・content-type）に合う。",
    en: "The transfer is confirmed on chain, a 2xx came back, and it fits the output shape the seller published (required fields, types, content-type).",
    zh: "链上已确认转账，返回 2xx，且符合卖家公开的输出格式（必填项、类型、content-type）。",
  },
  C4: { ja: "チェーン上で送金が確定し、2xx で届いたが、照らし合わせる出力の形が公開されていない（または記録に残っていない）。", en: "The transfer is confirmed on chain and a 2xx came back, but no output shape is published (or kept in the record) to compare with.", zh: "链上已确认转账并返回 2xx，但没有公开（或记录中没有保留）可对照的输出格式。" },
};

/** Worst first: picks one verdict among endpoints that all failed (or were all stopped before payment). */
const SEVERITY: Verdict[] = ["C1", "C2", "B3", "B2", "B1", "B4", "C4", "C3", "A3", "A2", "A1"];
export const isPaymentStage = (v: Verdict) => v.startsWith("B") || v.startsWith("C");

/** The shape checks on a 2xx body, done where the body is at hand (the body itself is not kept). */
export type ShapeCheck = {
  /** A field-level shape (schema or example) or a non-JSON media type was published to compare with. */
  published: boolean;
  source: string | null;
  checked: ("required" | "type" | "content_type" | "echo")[];
  problems: string[];
};

/** The input record. Any work that buys something adds one of these (JSON Lines); the verdict is never written by hand. */
export type PurchaseRecord = {
  source: string;
  endpoint: { method: string; url: string };
  request: { values: { in?: string; name: string; value: unknown; from?: string }[]; source: string | null; source_detail?: string | null } | null;
  network: "base" | "solana" | "polygon" | null;
  tx: string | null;
  /** null: timeout or no response. */
  http_status: number | null;
  body_head: string | null;
  body_sha256: string | null;
  body_bytes?: number | null;
  content_type: string | null;
  attempted_at: string;
  amount?: string | null;
  /** Stopped before any payment was sent. */
  stopped?: { stage: "A1" | "A2" | "A3"; detail: string } | null;
  /** The transfer, from the chain only (filled by the ingest's RPC check or the Probe's own check). */
  transfer?: { confirmed: boolean; how: string } | null;
  shape_check?: ShapeCheck | null;
  /** The reason the seller's second 402 gave (its `error` field). */
  seller_said?: string | null;
  /** Not a measurement (budget, dry run, signing failed, excluded seller, the Probe's own mistake). */
  not_measured?: string | null;
};

export type Judgment = { verdict: Verdict | null; criteria_version: typeof CRITERIA_VERSION; reason: string };

const j = (verdict: Verdict | null, reason: string): Judgment => ({ verdict, criteria_version: CRITERIA_VERSION, reason });

/** The verdict of one purchase, under criteria v3. Decided top-down; the first stage that applies is final. */
export function classify(r: PurchaseRecord): Judgment {
  if (r.not_measured) return j(null, `not measured: ${r.not_measured}`);
  if (r.stopped) return j(r.stopped.stage, r.stopped.detail);
  const s = r.http_status;
  const st = s === null ? "no response (timeout or no connection)" : `HTTP ${s}`;
  if (r.transfer?.confirmed !== true) {
    const why = r.transfer ? `no transfer on chain (${r.transfer.how})` : "no transfer on chain";
    if (s === null) return j("B3", `${why}; ${st}`);
    if (s === 402) return j("B2", `${why}; 402 again${r.seller_said ? `, the seller's reason: "${r.seller_said}"` : ""}`);
    if (s >= 400 && s < 500) return j("B1", `${why}; ${st}`);
    if (s >= 200 && s < 300) return j("B4", `${why}; ${st} with a body`);
    return j("B3", `${why}; ${st}`);
  }
  const paid = `transfer confirmed on chain (${r.transfer.how})`;
  if (s === null || s < 200 || s >= 300) return j("C1", `${paid}; then ${st}`);
  const empty = r.body_bytes === 0 || (r.body_bytes == null && r.body_head !== null && !r.body_head.trim());
  if (empty) return j("C1", `${paid}; ${st} with an empty body`);
  const sc = r.shape_check;
  if (!sc || !sc.published) {
    // A declared content type that does not match is a published fact, even without fields to compare.
    if (sc?.problems.length) return j("C2", sc.problems.join(" / "));
    return j("C4", sc ? `no output shape published${sc.source ? ` (${sc.source})` : ""}` : "no output shape kept in the record");
  }
  if (sc.problems.length) return j("C2", sc.problems.join(" / "));
  return j("C3", `fits the published shape (${sc.checked.join(", ")}; ${sc.source})`);
}

/** What one run says about a seller: a verdict, "partial" (some endpoints delivered, some not) or "mixed" (all delivered, with different verdicts). */
export type RunResult = Verdict | "partial" | "mixed";
const isDelivered = (v: Verdict) => v === "C2" || v === "C3" || v === "C4" || v === "B4";
const worst = (vs: Verdict[]) => SEVERITY.find((v) => vs.includes(v)) ?? null;

/**
 * One result for the endpoints of one seller bought in the same run, from those a payment was sent to.
 * Endpoints that disagree are not read as the worst one, except that paid and not delivered (C1) is
 * always shown. Endpoints stopped before payment (A) speak only when no payment was sent.
 */
export function runResult(vs: (Verdict | null)[]): RunResult | null {
  const got = vs.filter((v): v is Verdict => !!v);
  const tried = got.filter(isPaymentStage);
  if (!tried.length) return worst(got);
  if (tried.includes("C1")) return "C1";
  const ok = tried.filter(isDelivered);
  if (!ok.length) return worst(tried);
  if (ok.length < tried.length) return "partial";
  return new Set(ok).size === 1 ? ok[0] : "mixed";
}

/** The (up to three) runs a badge is read from. */
export function countedRuns<R>(runs: R[], verdictOf: (r: R) => RunResult | null): R[] {
  const got = runs.filter((r) => !!verdictOf(r));
  const sent = got.filter((r) => {
    const v = verdictOf(r)!;
    return v === "partial" || v === "mixed" || isPaymentStage(v);
  });
  return (sent.length ? sent : got).slice(-3);
}

/**
 * A seller's badge from its last three runs: a verdict two or more of them share; "varies" when none
 * does; with fewer than three runs, the latest verdict and the number of runs on record. Runs in
 * which no payment was sent (A only) count only while the seller has no run with a payment.
 */
export function badgeFromRuns<T extends RunResult>(runs: (T | null)[]): { badge: T | "varies" | null; runs: number } {
  const last = countedRuns(runs, (v) => v) as T[];
  if (!last.length) return { badge: null, runs: 0 };
  if (last.length < 3) return { badge: last.at(-1)!, runs: last.length };
  const n = new Map<T, number>();
  for (const v of last) n.set(v, (n.get(v) ?? 0) + 1);
  const top = [...n.entries()].find(([, c]) => c >= 2);
  return { badge: top ? top[0] : "varies", runs: 3 };
}

// ---------------------------------------------------------------- shape checks (at purchase time)

type Output = { type: string | null; example: unknown; schema: any } | null | undefined;

const tryJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};
const jtype = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? "number" : typeof v);
const MEDIA = /^(audio|image|video|text|application)\/[\w.+-]+$/i;

/** The required names a published schema puts at the top level of the output. */
const requiredNames = (schema: any): string[] => (Array.isArray(schema?.required) ? schema.required.filter((x: unknown) => typeof x === "string") : []);
const fieldSchema = (schema: any) => !!schema && typeof schema === "object" && (Array.isArray(schema.required) || (schema.properties && Object.keys(schema.properties).length > 0));
const exampleShape = (ex: unknown) => ex !== null && ex !== undefined && typeof ex === "object" && (Array.isArray(ex) || Object.keys(ex as object).length > 0);

/**
 * Compare a 2xx body with the output shape the seller published: required fields, their types, the
 * content type, and an input echoed back only where the published schema requires that field.
 * Nothing about meaning, freshness or "looks like an error" is judged.
 */
export function shapeCheck(a: { body: Buffer; contentType: string | null; output: Output; source: string | null; values: { name: string; value: unknown }[] }): ShapeCheck {
  const out: ShapeCheck = { published: false, source: a.source, checked: [], problems: [] };
  const o = a.output;
  if (!o) return out;
  const text = a.body.toString("utf8");
  const json = tryJson(text);
  const ct = (a.contentType ?? "").toLowerCase();
  const declared = (o.type ?? "").toLowerCase();
  // content type: declared JSON must parse as JSON; a declared media type must match the header.
  if (declared === "json" || declared === "application/json") {
    out.checked.push("content_type");
    if (json === undefined) out.problems.push(`content_type: JSON published; got ${ct || "a body that is not JSON"}`);
  } else if (MEDIA.test(declared) && !/json/.test(declared)) {
    out.published = true;
    out.checked.push("content_type");
    const major = declared.split("/")[0];
    if (!ct.startsWith(`${major}/`)) out.problems.push(`content_type: ${declared} published; got ${ct || "none"}`);
  }
  if (fieldSchema(o.schema)) {
    out.published = true;
    out.checked.push("required", "type");
    if (json === undefined) out.problems.push("required: the schema describes JSON; the body is not JSON");
    else out.problems.push(...schemaProblems(o.schema, json).slice(0, 5));
    // echo: only for an input the schema itself requires in the output
    const req = new Set(requiredNames(o.schema));
    const echo = a.values.filter((v) => req.has(v.name) && (typeof v.value === "string" || typeof v.value === "number"));
    if (echo.length && json && typeof json === "object" && !Array.isArray(json)) {
      out.checked.push("echo");
      for (const v of echo) {
        const got = (json as Record<string, unknown>)[v.name];
        if (String(got ?? "").toLowerCase() !== String(v.value).toLowerCase()) out.problems.push(`echo: $.${v.name} is ${JSON.stringify(got)}, sent ${JSON.stringify(v.value)}`);
      }
    }
  } else if (exampleShape(o.example)) {
    out.published = true;
    out.checked.push("required", "type");
    const ex = o.example as any;
    if (json === undefined) out.problems.push("required: the example is JSON; the body is not JSON");
    else if (Array.isArray(ex)) {
      if (!Array.isArray(json)) out.problems.push(`type: $ is ${jtype(json)}, the example is an array`);
    } else if (jtype(json) !== "object") out.problems.push(`type: $ is ${jtype(json)}, the example is an object`);
    else
      for (const [k, v] of Object.entries(ex)) {
        if (!(k in (json as object))) out.problems.push(`required: $.${k} missing (in the published example)`);
        else if (v !== null && jtype((json as any)[k]) !== jtype(v)) out.problems.push(`type: $.${k} is ${jtype((json as any)[k])}, the example has ${jtype(v)}`);
      }
  }
  out.problems = out.problems.slice(0, 5);
  return out;
}

/** Keys and types of a body, a few levels deep (no values), kept so later criteria can re-judge without the body. */
export function bodySkeleton(v: unknown, depth = 0): unknown {
  if (depth > 3) return jtype(v);
  if (Array.isArray(v)) return v.length ? [bodySkeleton(v[0], depth + 1)] : [];
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).slice(0, 60).map(([k, x]) => [k, bodySkeleton(x, depth + 1)]));
  return jtype(v);
}

export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

// ---------------------------------------------------------------- the Probe's own log rows

/** Output shapes by curated id (the Bazaar/402 output as published when the endpoint was curated). */
export type ShapeMap = Map<string, { schema: any; type: string | null }>;

/** Starts the reason of a row where the Probe never got as far as sending a payment. */
export const NOT_TRIED = "the Probe could not try the purchase";
const A3_SKIP = /^not paid: (no Solana\/Base accept|scheme |network |asset |bad amount|payTo missing|asset transfer method)/;

/**
 * A Probe log row (kind "paid", any age) as a PurchaseRecord. Rows written before v2 carry the old
 * per-check results instead of a shape_check; the facts in them are read as v2 facts:
 * the published schema's required fields and types (old "output_schema"), a declared JSON type
 * (old "data_kind" on JSON), an empty body, and an echo only where the schema requires it.
 * Everything else the old checks looked at (errors in a 200, freshness, a kind guessed from the
 * description, inputs not echoed) is not a v2 fact and is not read.
 */
export function fromProbeRow(r: Record<string, any>, shapes?: ShapeMap): PurchaseRecord | null {
  if (r.kind !== "paid" || r.dry_run) return null;
  const rec: PurchaseRecord = {
    source: "probe",
    endpoint: { method: r.request?.method ?? "GET", url: r.request?.url ?? r.url },
    request: r.request ? { values: r.request.values ?? [], source: r.request.source ?? null, source_detail: r.request.source_detail ?? null } : null,
    network: r.chain === "base" || r.chain === "solana" ? r.chain : null,
    tx: r.tx ?? null,
    http_status: typeof r.http_status === "number" ? r.http_status : null,
    body_head: r.body_head ?? r.error_body ?? null,
    body_sha256: r.response_sha256 ?? null,
    body_bytes: typeof r.response_bytes === "number" ? r.response_bytes : null,
    content_type: r.response_content_type ?? null,
    attempted_at: r.ts,
    amount: r.amount ?? null,
  };
  if (r.resolution && r.outcome === "invalid_target") return { ...rec, not_measured: "the Probe's own mistake (paid_resolution: invalid_target)" };
  const skipped: string | null = typeof r.skipped === "string" ? r.skipped : null;
  if (skipped) {
    if (/^no_usage/.test(skipped)) return { ...rec, stopped: { stage: "A1", detail: skipped.replace(/^no_usage:\s*/, "no published usage: ") } };
    if (/per-call cap/.test(skipped)) return { ...rec, stopped: { stage: "A2", detail: skipped } };
    if (A3_SKIP.test(skipped)) return { ...rec, stopped: { stage: "A3", detail: skipped } };
    // The request sent before any payment got no 402 (or no answer): no payment was ever sent, so this
    // says nothing about the seller.
    const pre = skipped.match(/^HTTP (\d+) on [A-Z]+, not 402/);
    if (pre) return { ...rec, http_status: Number(pre[1]), not_measured: `${NOT_TRIED}: the request answered HTTP ${pre[1]}, not 402` };
    if (/^unreachable/.test(skipped)) return { ...rec, http_status: null, not_measured: `${NOT_TRIED}: ${skipped}` };
    return { ...rec, not_measured: skipped };
  }
  // The Probe did not send back the quote number the 402 gave (sent since 2026-12-27): its own mistake.
  if (r.http_status === 400 && !r.tx && !r.quote_id_sent && /quote_id_required/.test(String(r.error_body ?? r.body_head ?? "")))
    return { ...rec, not_measured: `${NOT_TRIED}: it did not send the seller's quote number (X-Quote-ID)` };
  // The transfer, from the chain only: our EIP-3009 authorization used on Base, or the tx verified on
  // chain (Base receipt / Solana finalized signature). A later chain-based resolution overrides.
  let confirmed: boolean;
  let how: string;
  if (r.resolution) {
    const o = outcomeOf(r);
    confirmed = o === "delivered" || o === "not_delivered" || o === "overcharged";
    how = `paid_resolution ${r.outcome} (${r.resolution.basis ?? "chain search"})`;
  } else if (r.authorization_used === true) {
    confirmed = true;
    how = "Base authorizationState: nonce used";
  } else if (r.tx && r.onchain_ok === true) {
    confirmed = true;
    how = r.chain === "solana" ? "Solana signature confirmed" : "Base tx receipt";
  } else {
    confirmed = false;
    how = r.tx ? `tx ${String(r.tx).slice(0, 10)}… not on chain` : "no tx found on chain for our signature";
  }
  rec.transfer = { confirmed, how };
  rec.seller_said = typeof r.x402_error === "string" ? r.x402_error.slice(0, 200) : null;
  if (r.shape_check) rec.shape_check = r.shape_check as ShapeCheck;
  else rec.shape_check = shapeFromV1(r, shapes);
  // An empty body under the old "not_empty" check, where the byte count was not kept.
  if (rec.body_bytes == null && (r.checks ?? []).some((c: any) => c.name === "not_empty" && c.result === "fail" && c.detail === "empty body")) rec.body_bytes = 0;
  return rec;
}

/** The v2 facts inside an old row's per-check results (see fromProbeRow). */
function shapeFromV1(r: Record<string, any>, shapes?: ShapeMap): ShapeCheck | null {
  const checks: { name: string; result: string; detail: string }[] | null = r.checks ?? null;
  if (!checks) return null;
  const sc: ShapeCheck = { published: false, source: "kept from the per-check results at purchase", checked: [], problems: [] };
  const os = checks.find((c) => c.name === "output_schema");
  // "$.type: missing" was the {type, example} wrapper misread as the schema (fixed 2026-11-08): no schema.
  if (os && os.result !== "not_checked" && os.detail !== "$.type: missing") {
    sc.published = true;
    sc.checked.push("required", "type");
    if (os.result === "fail") sc.problems.push(...os.detail.split("; "));
  }
  const dk = checks.find((c) => c.name === "data_kind");
  if (dk && /^JSON (as described|described)/.test(dk.detail)) {
    sc.checked.push("content_type");
    if (dk.result === "fail") sc.problems.push(`content_type: ${dk.detail}`);
  }
  // echo: only for inputs the published schema requires in the output.
  const shape = r.curated_id ? shapes?.get(String(r.curated_id)) : undefined;
  const req = new Set(requiredNames(shape?.schema));
  const ir = checks.find((c) => c.name === "input_reflected");
  if (req.size && ir && ir.result !== "not_checked") {
    // Only inputs the old check itself looked for (named in its detail) carry a result.
    const looked = ir.result === "pass" ? ir.detail.replace(/ found in the output$/, "").split(", ") : [...ir.detail.matchAll(/(\w+)=/g)].map((m) => m[1]);
    const found = ir.result === "pass" ? looked : [];
    const names = ((r.request?.values ?? []) as { name: string; value: unknown }[])
      .filter((v) => req.has(v.name) && (typeof v.value === "string" || typeof v.value === "number") && (looked.includes(v.name) || ir.result === "fail"))
      .map((v) => v.name);
    if (names.length) {
      sc.checked.push("echo");
      for (const n of names) if (!found.includes(n)) sc.problems.push(`echo: $.${n} required by the published schema; the input was not found in the output`);
    }
  }
  return sc;
}

/** A self-check row (JIN/OSD) holds its purchase under `paid`. */
export function fromSelfCheckRow(r: Record<string, any>): PurchaseRecord | null {
  if (r.kind !== "self_check" || !r.paid) return null;
  const p = fromProbeRow({ ...r.paid, kind: "paid", ts: r.ts }, undefined);
  return p ? { ...p, source: "probe-self-check" } : null;
}
