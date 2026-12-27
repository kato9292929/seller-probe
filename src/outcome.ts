// What a paid measurement amounts to. Works on old and new log rows alike, so rows
// written before this classification existed (2026-10-19) are read the same way
// without rewriting the append-only log.
//
//   delivered         transfer landed, then 200 with a non-empty body
//   not_delivered     transfer landed, then anything else (RFQ reason code 5)
//   request_rejected  no transfer, and the seller answered 4xx (incl. 402): the purchase
//                     never happened, so it is not a failure of the seller's delivery
//   delivered_unsettled  no transfer found (no settlement header, nothing on chain), yet the
//                     seller answered 200 with a body: it gave the content away without
//                     collecting. Not the seller failing the buyer, so not counted as a failure
//   failed            no transfer and something else (5xx, timeout, 200 with an empty body)
//   (a tx from the settlement header that is not on chain counts as no transfer)
//   overcharged       the transfer on chain took more than the 402 offered: a failure as heavy
//                     as not_delivered, whatever came back
//   invalid_target    the Probe's own mistake (e.g. a template URL bought as written): set only
//                     by a paid_resolution row, and left out of every count and score
export type PaidOutcome = "delivered" | "not_delivered" | "request_rejected" | "delivered_unsettled" | "failed" | "overcharged" | "invalid_target";

/**
 * Three prices of one purchase, compared: the catalog's (x402 Endpoint snapshot, USD), the 402's
 * offer and the USDC that actually moved on chain (atomic). Any difference is a price_mismatch,
 * with where it was; more on chain than offered is overcharged.
 */
export type PriceCheck = {
  catalog: string | null; offered: string; transferred: string | null;
  mismatch: ("catalog_vs_402" | "402_vs_transfer")[]; diff_catalog: string | null; diff_transfer: string | null; overcharged: boolean;
};
export function priceCheck(catalogUsd: number | null | undefined, offered: bigint, transferred: bigint | null | undefined): PriceCheck {
  const cat = typeof catalogUsd === "number" && catalogUsd > 0 ? BigInt(Math.round(catalogUsd * 1e6)) : null;
  const tr = typeof transferred === "bigint" ? transferred : null;
  const mismatch: PriceCheck["mismatch"] = [];
  if (cat !== null && cat !== offered) mismatch.push("catalog_vs_402");
  if (tr !== null && tr !== offered) mismatch.push("402_vs_transfer");
  return {
    catalog: cat === null ? null : String(cat), offered: String(offered), transferred: tr === null ? null : String(tr), mismatch,
    diff_catalog: cat === null ? null : String(offered - cat), diff_transfer: tr === null ? null : String(tr - offered), overcharged: tr !== null && tr > offered,
  };
}

export function classifyPaid(r: Record<string, unknown>): PaidOutcome | null {
  if (r.kind !== "paid" || r.skipped || r.dry_run) return null;
  if (r.overcharged === true) return "overcharged";
  // A tx named by the settlement header that the chain does not have (seen 2026-11-02: 402 with
  // settle error "settlement_pending", and our authorization nonce never used) moved nothing.
  const unseen = r.onchain_ok === false && /not found/.test(String(r.onchain_detail ?? ""));
  // authorization_used: the EIP-3009 nonce is spent on chain (the signed transfer happened) even
  // where no RPC's logs located the tx (seen 2026-11-08).
  const transferred = (typeof r.tx === "string" && r.tx.length > 0 && !unseen) || r.authorization_used === true;
  const status = typeof r.http_status === "number" ? r.http_status : null;
  const ok = status !== null && status >= 200 && status < 300;
  if (transferred) return ok && Number(r.response_bytes ?? 0) > 0 ? "delivered" : "not_delivered";
  if (status !== null && status >= 400 && status < 500) return "request_rejected";
  if (ok && Number(r.response_bytes ?? 0) > 0) return "delivered_unsettled";
  return "failed";
}

const OUTCOMES = new Set<PaidOutcome>(["delivered", "not_delivered", "request_rejected", "delivered_unsettled", "failed", "overcharged", "invalid_target"]);

/** A row's outcome: an explicit one laid over it (paid_resolution), else classified from its fields. */
export function outcomeOf(r: Record<string, unknown>): PaidOutcome | null {
  if (r.kind === "paid" && !r.skipped && !r.dry_run && OUTCOMES.has(r.outcome as PaidOutcome) && r.resolution) return r.outcome as PaidOutcome;
  return classifyPaid(r);
}

/** The seller's stated reason for a rejected purchase, best available field first. */
export function rejectionText(r: Record<string, unknown>): string | null {
  for (const k of ["x402_error", "error_body"]) if (typeof r[k] === "string" && r[k]) return String(r[k]);
  return null;
}

/** The payer-side key a paid row was signed with (Solana signature or EIP-3009 nonce). */
export function payerKeyOf(r: Record<string, unknown>): string | null {
  const k = r.payer_key as Record<string, string> | null | undefined;
  return k?.payer_signature ?? k?.authorization_nonce ?? null;
}

/**
 * Append-only corrections: a `paid_reconciled` row (written by `npm run reconcile`) records
 * the payment tx later found on chain for a paid row that had none. Readers lay it over the
 * original row (matched by the payer's own signature/nonce) instead of rewriting the log.
 */
export function applyReconciliations<T extends Record<string, unknown>>(records: T[]): T[] {
  const fix = new Map<string, Record<string, unknown>>();
  const resolution = new Map<string, Record<string, unknown>>();
  for (const r of records) {
    if (typeof r.payer_key_value !== "string") continue;
    if (r.kind === "paid_reconciled") fix.set(r.payer_key_value, r);
    if (r.kind === "paid_resolution") resolution.set(r.payer_key_value, r);
  }
  if (!fix.size && !resolution.size) return records;
  return records.map((r) => {
    if (r.kind !== "paid") return r;
    const key = payerKeyOf(r);
    // `paid_resolution`: a later, explicit reading of a row's outcome (with its basis), e.g. a
    // 200 that the chain search confirmed was never paid → delivered_unsettled.
    const res = key ? resolution.get(key) : undefined;
    if (res) return { ...r, outcome: res.outcome, resolution: { at: res.ts, basis: res.basis } } as T;
    if (r.tx && !(r.onchain_ok === false && /not found/.test(String(r.onchain_detail ?? "")))) return r;
    const f = key ? fix.get(key) : undefined;
    if (!f) return r;
    const merged: Record<string, unknown> = {
      ...r, tx: f.tx, tx_source: f.authorization_used ? "authorization_state" : "onchain_search", onchain_ok: f.onchain_ok, onchain_detail: f.onchain_detail,
      ...(f.authorization_used ? { authorization_used: true } : {}),
      settled_by: f.settled_by ?? r.settled_by ?? null, reconciled_at: f.ts,
    };
    merged.not_delivered = merged.onchain_ok === true && !(Number(merged.http_status) >= 200 && Number(merged.http_status) < 300);
    merged.outcome = classifyPaid(merged);
    return merged as T;
  });
}
