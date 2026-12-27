// Name resolution for the daily free probe, ahead of the request.
//
// fetch() resolves names with getaddrinfo on libuv's 4 threads, and aborting a request does not stop
// its lookup. Since 2026-12-23 many deleted workers.dev names take about 20 s to resolve on the GitHub
// runner instead of failing at once: after 76 of them a lookup of example.com took 101 s (11 ms before),
// so every later host timed out. c-ares (dns.Resolver) uses no thread and has its own timeout, and a
// name that does not resolve is never requested.
import dns from "node:dns/promises";

const DNS_TIMEOUT_MS = 2_000;
const DNS_TRIES = 2;

export type Resolved = { ok: boolean; code: string | null; ms: number };
type Lookup = Pick<dns.Resolver, "resolve4" | "resolve6">;

/** 100::/64 only discards traffic (RFC 6666); deleted workers.dev names point there. */
const isDiscard = (ip: string) => /^100::/.test(ip);

/** Answers that settle it; anything else (ETIMEOUT, ESERVFAIL, ENODATA, …) may be on the Probe's side and is asked again. */
const SETTLED = new Set(["ENOTFOUND", "DISCARD_ADDRESS"]);
const RETRY_AFTER_MS = 1_000;

/** resolveOnce, and once more after a pause unless the answer settles it. */
export async function resolveHost(host: string, r?: Lookup, pauseMs = RETRY_AFTER_MS): Promise<Resolved> {
  const first = await resolveOnce(host, r);
  if (first.ok || SETTLED.has(first.code!)) return first;
  await new Promise((go) => setTimeout(go, pauseMs));
  const again = await resolveOnce(host, r);
  return { ...again, ms: first.ms + pauseMs + again.ms };
}

/** ok when the name has an address to connect to. Otherwise the resolver's code (ENOTFOUND, ETIMEOUT, …) or DISCARD_ADDRESS. */
async function resolveOnce(host: string, r: Lookup = new dns.Resolver({ timeout: DNS_TIMEOUT_MS, tries: DNS_TRIES })): Promise<Resolved> {
  const t0 = performance.now();
  const done = (ok: boolean, code: string | null): Resolved => ({ ok, code, ms: Math.round(performance.now() - t0) });
  let code: string;
  try {
    if ((await r.resolve4(host)).length) return done(true, null);
    code = "ENODATA";
  } catch (e: any) {
    code = e?.code ?? "EUNKNOWN";
    if (code === "ENOTFOUND") return done(false, code); // the name does not exist: no AAAA either
  }
  try {
    const v6 = await r.resolve6(host);
    if (v6.some((ip) => !isDiscard(ip))) return done(true, null);
    if (v6.length) code = "DISCARD_ADDRESS";
  } catch {
    // the A answer's code stands
  }
  return done(false, code);
}
