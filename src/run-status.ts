// Run status of the scheduled workflows, published as /data/status.json.
// The last successful measurement is read from the records themselves (log/), so it needs no
// bookkeeping; a failed run is written by the workflow (its "Record failed run" step) to
// status/last-failure.json as { <workflow>: { failed_at, run_url } }, never to log/.

export type Failure = { failed_at: string; run_url: string | null };
export type Failures = Record<string, Failure>;
export type RunStatus = {
  last_free: string | null;
  last_paid: string | null;
  failures: Failures;
  /** Workflows whose last failure is newer than their last success. */
  failing: string[];
};

const WORKFLOW_OF: Record<string, "last_free" | "last_paid" | null> = { "free-probe": "last_free", "paid-probe": "last_paid", curate: null };

export function runStatus(records: { ts: string; kind?: string; dry_run?: boolean }[], failures: Failures): RunStatus {
  let last_free: string | null = null;
  let last_paid: string | null = null;
  for (const r of records) {
    if (r.kind === "free" && (!last_free || r.ts > last_free)) last_free = r.ts;
    if (r.kind === "paid" && !r.dry_run && (!last_paid || r.ts > last_paid)) last_paid = r.ts;
  }
  const last = { last_free, last_paid };
  const failing = Object.entries(failures)
    .filter(([w, f]) => {
      const k = WORKFLOW_OF[w];
      const ok = k ? last[k] : null;
      return !ok || f.failed_at > ok;
    })
    .map(([w]) => w);
  return { last_free, last_paid, failures, failing };
}
