// Purchases from outside the Probe's weekly run (AgentPay402 wallet payments, other work) enter
// through one file: records/purchases.jsonl, one JSON object per line, appended and never edited.
// Nobody writes a verdict there: the verdict comes from `classify` (criteria v2) when the file is
// read, after the transfer has been checked on chain.
import { type PurchaseRecord, classify } from "./verdict.js";

export const REQUIRED = ["source", "endpoint", "request", "network", "tx", "http_status", "body_head", "body_sha256", "content_type", "attempted_at"] as const;

/** Keys that must never appear in a record (payment headers, signatures, keys, the payer's address). */
const FORBIDDEN_KEY = /^(x-?payment|payment[-_]?(signature|header|required|response)|authorization|signature|signed_?tx|private|secret|seed|mnemonic|api[-_]?key|payer|from|request_id|approve(_url)?)$/i;

export type IngestRow = PurchaseRecord & {
  /** Optional, for wallet payments: shown with the row (never the payer's address). */
  seller?: string | null; wallet?: string | null; wallet_account?: "eoa" | "eip7702" | null;
  fee_payer?: string | null; settle_sender?: string | null; amount_usd?: number | null;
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
  if (o.network !== null && o.network !== "base" && o.network !== "solana" && o.network !== "polygon") p.push(`network must be base, solana, polygon or null, got ${JSON.stringify(o.network)}`);
  // Picked up from the chain by address (npm run wallet:scan): the endpoint may be unknown and there is no request.
  const scanned = o.source === "wallet-scan" && o.result === "payment_settled";
  if (o.http_status !== null && !(Number.isInteger(o.http_status) && o.http_status >= 100 && o.http_status < 600)) p.push("http_status must be an HTTP status or null (timeout)");
  if (typeof o.attempted_at !== "string" || Number.isNaN(Date.parse(o.attempted_at))) p.push("attempted_at must be an ISO date-time (UTC)");
  if (typeof o.body_head === "string" && o.body_head.length > 500) p.push("body_head is at most 500 characters");
  if (o.body_sha256 !== null && !/^[0-9a-f]{64}$/.test(String(o.body_sha256))) p.push("body_sha256 must be a hex SHA-256 or null");
  if (o.tx !== null && typeof o.tx !== "string") p.push("tx must be a string or null");
  if (!legacy && !scanned) {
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
