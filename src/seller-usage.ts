// config/seller-usage.json: what the sellers' own docs say and no machine-readable definition does,
// checked by hand (each entry names the page and the date).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "./config.js";
import type { SellerInput } from "./curated/request.js";

export type SellerUsage = {
  /** URL as in targets/curated.json → the request to send. */
  inputs: Record<string, SellerInput>;
  /** host → extra headers; "{payer}" is the paying address on Base (never written to the log). */
  headers: Record<string, { headers: Record<string, string>; source_url: string; checked: string; why: string }>;
  /** Hosts with nothing to buy one call at a time within the cap (prepaid balance only). */
  prepaid_only: Record<string, { source_url: string; checked: string; why: string }>;
  /** Endpoints the docs sell that no catalog lists. */
  products: { url: string; name: string; description: string; price_usd: number; source_url: string; checked: string }[];
};
let memo: SellerUsage | null = null;
export const sellerUsage = (): SellerUsage => (memo ??= JSON.parse(readFileSync(resolve(ROOT, "config/seller-usage.json"), "utf8")));

export const fillHeaders = (h: Record<string, string> | null | undefined, payer: string | null): Record<string, string> =>
  Object.fromEntries(Object.entries(h ?? {}).flatMap(([k, v]) => (v !== "{payer}" ? [[k, v]] : payer ? [[k, payer]] : [])));
