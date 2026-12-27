// Free measurements that failed on the Probe's side, not the seller's. Read-time only: log/ is not rewritten.
import type { LogRecord } from "./log.js";

/** First daily run whose name lookups backed up (see dns.ts). */
export const DNS_BACKLOG_FROM = "2026-12-23";

/**
 * A timeout in a daily run from 2026-12-23 on, made before names were resolved ahead of the request
 * (rows after the fix carry `dns_ms`). The backlog reached every host, so such a timeout says nothing
 * about the seller.
 */
export const isProbeTimeout = (r: LogRecord): boolean =>
  r.kind === "free" && r.reachable === false && r.ts >= DNS_BACKLOG_FROM && r.dns_ms === undefined &&
  /^timeout$|UND_ERR_CONNECT_TIMEOUT/.test(String(r.error ?? ""));
