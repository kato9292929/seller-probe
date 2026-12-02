import { readFileSync } from "node:fs";
import { LOG_DIR, readRecords } from "./src/log.js";
import { applyReconciliations } from "./src/outcome.js";
import { categorize } from "./src/curated/judge.js";
import { classify, fromProbeRow, type ShapeMap } from "./src/verdict.js";
const sm: ShapeMap = new Map(Object.entries(JSON.parse(readFileSync("targets/output-shapes.json", "utf8")).shapes).map(([k, v]: any) => [k, { schema: { required: v.required }, type: v.type }]));
const rs = applyReconciliations(readRecords(LOG_DIR(), 400, new Date())).filter((r: any) => r.kind === "paid" && !r.dry_run) as any[];
const x: Record<string, number> = {}, v1: Record<string, number> = {}, v2: Record<string, number> = {};
for (const r of rs) {
  const a = categorize(r)?.category ?? "—";
  const p = fromProbeRow(r, sm); const b = p ? classify(p).verdict ?? "—" : "—";
  v1[a] = (v1[a] ?? 0) + 1; v2[b] = (v2[b] ?? 0) + 1; x[`${a} -> ${b}`] = (x[`${a} -> ${b}`] ?? 0) + 1;
}
console.log(rs.length, v1, v2); console.log(Object.entries(x).sort().map(([k, n]) => `${k}\t${n}`).join("\n"));
for (const r of rs) {
  const a = categorize(r)?.category ?? "—"; const p = fromProbeRow(r, sm); const c = p ? classify(p) : null; const b = c?.verdict ?? "—";
  if ((a === "as_described" && b === "C2") || a === "not_as_described" || (a === "input_mismatch" && b !== "B1") || a === "not_bought" && b === "A3")
    console.log(r.ts.slice(0, 10), r.host, a, "->", b, "|", c?.reason.slice(0, 140), "| v1:", (categorize(r)?.reason ?? "").slice(0, 90));
}
