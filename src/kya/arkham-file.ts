// kya/arkham-YYYY-MM-DD.json, rewritten after every lookup so that a run cut short loses nothing it
// paid for. A second run on the same day adds to the file.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { ArkhamRecord } from "./core.js";

export class ArkhamFile {
  readonly added: ArkhamRecord[] = [];
  private readonly before: { records: ArkhamRecord[]; spent_usd: number };
  constructor(private readonly path: string, private readonly checkedAt: string, private readonly runCap: bigint) {
    this.before = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { records: [], spent_usd: 0 };
  }

  /** `spent`: atomic USDC this run has spent so far, failed lookups included. */
  save(spent: bigint, record?: ArkhamRecord): void {
    if (record) this.added.push(record);
    const records = [...this.before.records, ...this.added];
    const body = {
      checked_at: this.checkedAt,
      endpoint: "POST https://api.arkm.com/x402/intelligence/address ($0.20)",
      run_cap_usd: Number(this.runCap) / 1e6,
      spent_usd: Number(BigInt(Math.round(this.before.spent_usd * 1e6)) + spent) / 1e6,
      looked_up: records.length,
      labeled: records.filter((r) => r.labeled).length,
      note: "Only Arkham's business-entity labels are published by name. Person labels are withheld; unlabeled linked wallets appear only as hashes.",
      records,
    };
    const next = this.path + ".tmp";
    writeFileSync(next, JSON.stringify(body, null, 1) + "\n");
    renameSync(next, this.path);
  }
}
