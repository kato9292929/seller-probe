// §3.3 Tests that are attacks if aimed at someone else, so they run ONLY against our
// own sellers (OSD, JIN): replaying a used payment header, and serving a paid
// response from cache. Results go to self-check/, never into the public score.
// A seller that advertises Delivery Receipts (/.well-known/x402-receipt.json) is asked for a
// refetch instead of a replay: the same payment header plus X-Payment-Refetch must return the
// same body, with a receipt that verifies, and without settling again (no PAYMENT-RESPONSE).
// Since Delivery Receipt 0.2.0 the refetch carries X-Payment-Refetch-Proof signed by the paying wallet;
// the same refetch without the proof must be refused (a third party with the payment header gets nothing).
import { hostKey } from "./catalog.js";
import { errMsg, timedGet } from "./http.js";
import { SELF_CHECK_DIR, append } from "./log.js";
import type { Payer } from "./pay.js";
import { probePaid, toRecord } from "./probe-paid.js";
import { RECEIPT_HEADER, receiptCheck, wellKnownOf } from "./receipt.js";
import {
  REFETCH_HEADER,
  REFETCH_PROOF_HEADER,
  encodeRefetchProof,
  refetchProofMessage,
} from "@x402jp/delivery-receipt-verify";
import { getBase58Decoder, signBytes } from "@solana/kit";
import { evmSigner } from "./chains/base.js";
import { solanaSigner } from "./chains/solana.js";

/** The resource the seller bound the payment to (v2 payment header), else the URL without its query. */
export function paidResource(paymentHeaders: Record<string, string>, url: string): string {
  const h = paymentHeaders["PAYMENT-SIGNATURE"] ?? paymentHeaders["payment-signature"];
  if (h) {
    try {
      const r = JSON.parse(Buffer.from(h, "base64").toString("utf8"))?.resource?.url;
      if (typeof r === "string" && r) return r;
    } catch {
      // fall through
    }
  }
  const u = new URL(url);
  return u.origin + u.pathname;
}

/** The refetch proof header, signed by the probe's own wallet that paid (EVM: EIP-191, Solana: ed25519 → base58). */
export async function refetchProof(chain: string | null, paymentId: string, resource: string, now = Date.now()): Promise<string> {
  const ts = Math.floor(now / 1000);
  const message = refetchProofMessage({ paymentId, resource, ts });
  const sig =
    chain === "solana"
      ? getBase58Decoder().decode(await signBytes((await solanaSigner()).keyPair.privateKey, message))
      : await evmSigner().signMessage({ message: { raw: message } });
  return encodeRefetchProof({ ts, sig });
}

/** Our own sellers. The allowlist is hard-coded on purpose; URLs come from env but must be on these hosts. */
export const SELF_HOSTS = ["jin.x402jp.com", "osd.x402jp.com"] as const;

export function selfTargets(): { name: string; url: string }[] {
  const out: { name: string; url: string }[] = [];
  for (const [name, v] of [["JIN", process.env.JIN_PAID_URL || "https://jin.x402jp.com/api/jin/series"], ["OSD", process.env.OSD_PAID_URL || "https://osd.x402jp.com/api/alpha/portfolio/current"]] as const) {
    if (!v) continue;
    const h = hostKey(v);
    if (!h || !(SELF_HOSTS as readonly string[]).includes(h)) throw new Error(`${name} self-check URL ${v} is not on an own host (${SELF_HOSTS.join(", ")})`);
    out.push({ name, url: v });
  }
  return out;
}

export async function selfCheck(payer: Payer): Promise<Record<string, unknown>[]> {
  const results: Record<string, unknown>[] = [];
  for (const s of selfTargets()) {
    const host = hostKey(s.url)!;
    const paid = await probePaid({ host, url: s.url, endpoint_id: "self", price_usd: 0, networks: [] }, {
      payer, logDir: SELF_CHECK_DIR(), attemptKind: "self_check_attempt", resultKind: "self_check", extra: { target: s.name },
    });
    const rec: Record<string, unknown> = { kind: "self_check", host, target: s.name, paid: toRecord(paid) };
    if (paid.delivered && paid._payment_headers) {
      const wk = await wellKnownOf(s.url);
      rec.receipt_advertised = wk.advertised;
      const paymentId = paid.chain === "solana" ? paid.tx : (paid.payer_key?.authorization_nonce ?? null);
      if (wk.advertised && wk.wellKnown && paymentId) {
        // Refetch without the proof (what a third party holding the payment header would send): must be refused.
        try {
          const r = await timedGet(s.url, { ...paid._payment_headers, [REFETCH_HEADER]: paymentId }, 60_000);
          const sameBody = paid._body ? r.body.equals(paid._body) : false;
          rec.refetch_without_proof = { http_status: r.res.status, same_body_as_paid: sameBody, refused: r.res.status !== 200 && !sameBody };
        } catch (e) {
          rec.refetch_without_proof = { error: errMsg(e), refused: null };
        }
        // Refetch: same payment header + X-Payment-Refetch + proof → same body, verified receipt, no new settlement.
        try {
          const proof = await refetchProof(paid.chain, paymentId, paidResource(paid._payment_headers, s.url));
          const r = await timedGet(s.url, { ...paid._payment_headers, [REFETCH_HEADER]: paymentId, [REFETCH_PROOF_HEADER]: proof }, 60_000);
          const v = await receiptCheck(r.res.headers.get(RECEIPT_HEADER), r.body, s.url, paymentId, wk.wellKnown);
          const sameBody = paid._body ? r.body.equals(paid._body) : false;
          const charged = !!(r.res.headers.get("payment-response") || r.res.headers.get("x-payment-response"));
          rec.refetch = {
            http_status: r.res.status, same_body_as_paid: sameBody, receipt_ok: v.receipt_ok, receipt_reason: v.receipt_reason,
            settled_again: charged, ok: r.res.status === 200 && sameBody && v.receipt_ok === true && !charged,
          };
        } catch (e) {
          rec.refetch = { error: errMsg(e), ok: null };
        }
        rec.replay = { skipped: "receipt advertised: refetch tested instead of replay" };
      } else {
        // Replay: the exact same payment header again. Must not get the data a second time.
        try {
          const r = await timedGet(s.url, paid._payment_headers, 60_000);
          rec.replay = { http_status: r.res.status, response_bytes: r.body.length, rejected: r.res.status !== 200 };
        } catch (e) {
          rec.replay = { error: errMsg(e), rejected: null };
        }
      }
      // Cache: no payment at all, right after a paid 200. Must be a 402, not the paid body.
      try {
        const r = await timedGet(s.url);
        const sameBody = paid._body ? r.body.equals(paid._body) : false;
        rec.cache = {
          http_status: r.res.status, same_body_as_paid: sameBody,
          age: r.res.headers.get("age"), x_vercel_cache: r.res.headers.get("x-vercel-cache"), cf_cache_status: r.res.headers.get("cf-cache-status"),
          paid_cache_control: paid.cache_control,
          safe: r.res.status === 402 && !sameBody,
        };
      } catch (e) {
        rec.cache = { error: errMsg(e), safe: null };
      }
    } else {
      rec.replay = { skipped: "paid call did not deliver" };
      rec.cache = { skipped: "paid call did not deliver" };
    }
    results.push(append(SELF_CHECK_DIR(), rec as any));
  }
  return results;
}
