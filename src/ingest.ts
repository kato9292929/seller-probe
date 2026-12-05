// Purchases from outside the Probe's weekly run (AgentPay402 wallet payments, other work) enter
// through one file: records/purchases.jsonl, one JSON object per line, appended and never edited.
// Nobody writes a verdict there: the verdict comes from `classify` (criteria v2) when the file is
// read, after the transfer has been checked on chain.
import { CRITERIA_VERSION, type PurchaseRecord, classify } from "./verdict.js";

export const REQUIRED = ["source", "endpoint", "request", "network", "tx", "http_status", "body_head", "body_sha256", "content_type", "attempted_at"] as const;

/** Keys that must never appear in a record (payment headers, signatures, keys, the payer's address). */
const FORBIDDEN_KEY = /^(x-?payment|payment[-_]?(signature|header|required|response)|authorization|signature|signed_?tx|private|secret|seed|mnemonic|api[-_]?key|payer|from|request_id|approve(_url)?)$/i;

export type IngestRow = PurchaseRecord & {
  /** Optional, for wallet payments: shown with the row (never the payer's address). */
  seller?: string | null; wallet?: string | null; wallet_account?: "eoa" | "eip7702" | null;
  fee_payer?: string | null; settle_sender?: string | null; amount_usd?: number | null;
  /** AgentPay402 records: the key that removes duplicates, its outcome, and the shape it kept (names and types only). */
  request_id_sha256?: string; agentpay_status?: string; stopped_at?: string | null;
  body_shape?: AgentPayShape | null;
  /** The check AgentPay402 made, as received (and which output-shapes.json commit it used). */
  agentpay_check?: AgentPayCheck | null;
  /**
   * How the verdict can follow later criteria: "shape" (re-judged from body_shape when the criteria change),
   * "as_checked" (a check on values, which cannot be re-done: the verdict stays at the version it was checked with).
   */
  rejudge?: "shape" | "as_checked";
  checked_version?: string | null;
  /** Rows written before this file existed: the facts that were not kept are null, and this says so. */
  legacy_note?: string;
};

function forbiddenKeys(v: unknown, path = "$", out: string[] = []): string[] {
  if (!v || typeof v !== "object") return out;
  for (const [k, x] of Object.entries(v)) {
    if (FORBIDDEN_KEY.test(k) && !/_sha256$/.test(k)) out.push(`${path}.${k}`);
    forbiddenKeys(x, `${path}.${k}`, out);
  }
  return out;
}

/** Problems with one line; an empty list means it can be judged. */
export function validateRow(o: any): string[] {
  const p: string[] = [];
  if (!o || typeof o !== "object" || Array.isArray(o)) return ["not a JSON object"];
  for (const k of REQUIRED) if (!(k in o)) p.push(`missing ${k}`);
  if ("verdict" in o || "category" in o) p.push("a verdict is never written by hand (it is decided when the file is read)");
  p.push(...forbiddenKeys(o).map((k) => `forbidden key ${k} (keep only its SHA-256 as <name>_sha256)`));
  const legacy = typeof o.legacy_note === "string" && o.legacy_note.length > 0;
  if (o.network !== null && o.network !== "base" && o.network !== "solana" && o.network !== "lightning") p.push(`network must be base, solana, lightning or null, got ${JSON.stringify(o.network)}`);
  if (o.http_status !== null && !(Number.isInteger(o.http_status) && o.http_status >= 100 && o.http_status < 600)) p.push("http_status must be an HTTP status or null (timeout)");
  if (typeof o.attempted_at !== "string" || Number.isNaN(Date.parse(o.attempted_at))) p.push("attempted_at must be an ISO date-time (UTC)");
  if (typeof o.body_head === "string" && o.body_head.length > 500) p.push("body_head is at most 500 characters");
  if (o.body_sha256 !== null && !/^[0-9a-f]{64}$/.test(String(o.body_sha256))) p.push("body_sha256 must be a hex SHA-256 or null");
  if (o.tx !== null && typeof o.tx !== "string") p.push("tx must be a string or null");
  if (!legacy) {
    if (!o.endpoint || typeof o.endpoint.method !== "string" || typeof o.endpoint.url !== "string") p.push("endpoint needs method and url");
    if (!o.request || !Array.isArray(o.request.values) || !("source" in o.request)) p.push("request needs values (each with where it came from) and source");
  }
  return p;
}

export function parseJsonl(text: string): { rows: IngestRow[]; errors: { line: number; problems: string[] }[] } {
  const rows: IngestRow[] = [];
  const errors: { line: number; problems: string[] }[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      errors.push({ line: i + 1, problems: ["not JSON"] });
      return;
    }
    const probs = validateRow(o);
    if (probs.length) errors.push({ line: i + 1, problems: probs });
    else rows.push(o as IngestRow);
  });
  return { rows, errors };
}

export type TxCheck = { finalized: boolean; error: string | null; block_time: string | null };

/** The transfer from the chain check only (never from a response header or body). */
export function withTransfer(r: IngestRow, check: TxCheck | undefined): IngestRow {
  // Lightning: paid when the preimage matched the payment hash (there is no chain to look up).
  if (r.network === "lightning")
    return { ...r, transfer: (r as { preimage_matches?: boolean | null }).preimage_matches === true ? { confirmed: true, how: "Lightning preimage matched the payment hash" } : { confirmed: false, how: "no matching preimage" } };
  if (!r.tx) return { ...r, transfer: { confirmed: false, how: "no tx recorded" } };
  if (!check) return { ...r, transfer: { confirmed: false, how: "tx not checked on chain" } };
  return {
    ...r,
    transfer: check.finalized
      ? { confirmed: true, how: r.network === "solana" ? "Solana signature finalized" : "Base tx receipt status 1, finalized" }
      : { confirmed: false, how: `tx not final on chain (${check.error ?? "unknown"})` },
    attempted_at: r.attempted_at,
  };
}

export const judgeRow = (r: IngestRow) => classify(r);

// ---------------------------------------------------------------- AgentPay402's owner records

export type AgentPayShape = {
  content_type: string | null;
  type: string;
  fields?: Record<string, { type: string; items?: string }>;
  items?: string;
  reason?: string;
};
export type AgentPayCheck = {
  checked: boolean; required_ok: boolean | null; types_ok: boolean | null; content_type_ok: boolean | null;
  problems: string[]; shapes_commit: string | null; reason: string | null;
};
export type AgentPayRecord = {
  request_id_sha256: string; method?: string; url: string; seller: string; network: string; amount: string | null; price: string | null;
  tx: string | null; status: string; stopped_at: string | null; paid: boolean | null; settlement: string | null; http_status: number | null;
  content_type: string | null; body_sha256: string | null; shape: AgentPayShape | null; shape_check: AgentPayCheck | null;
  attempted_at: string; finished_at: string;
  /** Lightning: the payment hash (in place of a tx), sats, the USD price the 402 showed, and the preimage check. */
  payment_hash?: string | null; amount_sats?: string | null; usd_offered?: string | null; preimage_matches?: boolean | null;
};

const usdOf = (price: string | null) => {
  const m = /^([0-9.]+)\s*(USDC|USD|USDT)\b/i.exec(price ?? "");
  return m ? Number(m[1]) : null;
};

/** The check AgentPay402 made, in v2's terms: used as received. */
export function shapeCheckFromAgentPay(c: AgentPayCheck | null | undefined): import("./verdict.js").ShapeCheck | null {
  if (!c) return null;
  const checked: ("required" | "type" | "content_type")[] = [];
  if (c.required_ok !== null) checked.push("required");
  if (c.types_ok !== null) checked.push("type");
  if (c.content_type_ok !== null) checked.push("content_type");
  return {
    published: c.checked && (c.required_ok !== null || c.types_ok !== null),
    source: c.shapes_commit ? `output-shapes.json@${c.shapes_commit.slice(0, 12)} (checked by AgentPay402)` : `not checked by AgentPay402: ${c.reason ?? "unknown"}`,
    checked,
    problems: c.problems ?? [],
  };
}

/** One AgentPay402 record as a line of records/purchases.jsonl (pure). Nothing is added that the record does not say. */
export function fromAgentPay(r: AgentPayRecord): IngestRow {
  const net = r.network === "base" || r.network === "solana" || r.network === "lightning" ? r.network : null;
  const ln = net === "lightning";
  return {
    source: "agentpay",
    endpoint: { method: r.method ?? "GET", url: r.url },
    request: { values: [], source: "AgentPay402 (inputs are not kept)" },
    network: net,
    // Lightning: the payment hash stands in for the tx (and removes duplicates the same way).
    tx: ln ? (r.payment_hash ?? null) : r.tx,
    http_status: r.http_status,
    body_head: null,
    body_sha256: r.body_sha256,
    body_bytes: null,
    content_type: r.content_type,
    attempted_at: r.attempted_at,
    seller: r.seller,
    wallet: "AgentPay402",
    amount_usd: ln ? (r.usd_offered ? Number(r.usd_offered) : null) : usdOf(r.price),
    ...(ln ? { amount_sats: r.amount_sats ?? null, preimage_matches: r.preimage_matches ?? null } : {}),
    request_id_sha256: r.request_id_sha256,
    agentpay_status: r.status,
    stopped_at: r.stopped_at,
    body_shape: r.shape,
    agentpay_check: r.shape_check,
    shape_check: shapeCheckFromAgentPay(r.shape_check),
    rejudge: "shape",
    checked_version: r.shape_check?.shapes_commit ?? null,
    criteria_version_checked: CRITERIA_VERSION,
  } as IngestRow;
}

/** New lines only: a request id already on file, or a tx already on file, is not added again. */
export function newLines(existing: IngestRow[], incoming: AgentPayRecord[]): IngestRow[] {
  const ids = new Set(existing.map((r) => r.request_id_sha256).filter(Boolean));
  const txs = new Set(existing.map((r) => r.tx).filter(Boolean));
  const out: IngestRow[] = [];
  for (const r of incoming) {
    const key = r.network === "lightning" ? (r.payment_hash ?? null) : r.tx;
    if (ids.has(r.request_id_sha256) || (key && txs.has(key))) continue;
    ids.add(r.request_id_sha256);
    if (key) txs.add(key);
    out.push(fromAgentPay(r));
  }
  return out;
}

/** Published shapes by URL (targets/output-shapes.json `by_url`). */
export type ByUrl = Record<string, { type: string | null; required: string[]; required_types: Record<string, string | string[]> }>;

const typeOk = (want: string | string[], got: string) =>
  (Array.isArray(want) ? want : [want]).some((w) => w === got || (w === "number" && got === "integer") || (w === "object" && got === "dict"));

/** The same check AgentPay402 makes, from the kept shape (no values needed): for re-judging under later criteria. */
export function recheckFromShape(shape: AgentPayShape | null | undefined, url: string, byUrl: ByUrl): import("./verdict.js").ShapeCheck | null {
  if (!shape) return null;
  const pub = byUrl[url];
  if (!pub || (!pub.required.length && !pub.type)) return { published: false, source: "no published shape for this URL", checked: [], problems: [] };
  const problems: string[] = [];
  const checked: ("required" | "type" | "content_type")[] = [];
  if (pub.type === "json") {
    checked.push("content_type");
    if (shape.type === "unparsed" && shape.reason !== "body too long to keep whole") problems.push(`content_type: JSON published; got ${shape.content_type ?? "none"}`);
  }
  if (pub.required.length && shape.type !== "unparsed") {
    checked.push("required", "type");
    if (shape.type !== "object") problems.push(`required: the body is ${shape.type}`);
    else {
      for (const k of pub.required) if (!(k in (shape.fields ?? {}))) problems.push(`required: $.${k} missing`);
      for (const [k, t] of Object.entries(pub.required_types)) if (shape.fields?.[k] && !typeOk(t, shape.fields[k].type)) problems.push(`type: $.${k} is ${shape.fields[k].type}`);
    }
  }
  return { published: checked.includes("required"), source: "output-shapes.json (re-judged from the kept shape)", checked, problems: problems.slice(0, 5) };
}

/**
 * The row as judged under `version`: an AgentPay402 check is used as received while the criteria are the ones it
 * was checked under; under later criteria a "shape" row is checked again from its kept shape, and an "as_checked"
 * row keeps its check and says which version it stays at.
 */
export function forCriteria(r: IngestRow, version: string, byUrl: ByUrl): IngestRow & { judged_at_version?: string } {
  const at = (r as { criteria_version_checked?: string }).criteria_version_checked;
  if (!at || at === version) return r;
  if (r.rejudge === "shape" && r.body_shape) return { ...r, shape_check: recheckFromShape(r.body_shape, r.endpoint?.url ?? "", byUrl) };
  return { ...r, judged_at_version: at };
}
