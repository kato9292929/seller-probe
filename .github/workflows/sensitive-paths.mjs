// Lists the files of a pull request that touch the purchase, the verdict, the totals or the settings
// behind them. sensitive-paths.yml runs main's copy of this file, never the pull request's: it lives in
// this folder so that a change to it is listed too.
//   node sensitive-paths.mjs <base commit> <head commit>   prints the comment for the pull request
import { execFileSync } from "node:child_process";

export const PATHS = [
  "src/pay.ts",
  "src/probe-paid.ts",
  "src/budget.ts",
  "src/config.ts",
  "src/x402.ts",
  "src/verdict.ts",
  "src/probe-fault.ts",
  "src/mcp-index.ts",
  "src/chains/",
  "src/curated/",
  "src/kya/",
  "src/score.ts",
  "src/cli/score.ts",
  "src/cli/probe-curated.ts",
  "src/cli/kya.ts",
  "config/",
  ".github/workflows/",
  "package.json",
  "package-lock.json",
];
export const MARK = "<!-- sensitive-paths -->";

const [base, head] = process.argv.slice(2);
if (!/^[0-9a-f]{40}$/.test(base ?? "") || !/^[0-9a-f]{40}$/.test(head ?? "")) throw new Error("usage: sensitive-paths.mjs <base commit> <head commit>");
// --no-renames: a moved file counts at its old path as well. -z: names come as they are, unquoted.
const files = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", `${base}...${head}`], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\0").filter(Boolean);
const hits = files.filter((f) => PATHS.some((p) => (p.endsWith("/") ? f.startsWith(p) : f === p)));

const SHOWN = 100;
const line = (f) => `- \`${f.replace(/[`\r\n]/g, "?")}\``;
console.log(
  [
    MARK,
    hits.length ? `**購入・判定・集計・設定に触れているファイル：${hits.length}件**（全${files.length}件中）` : `購入・判定・集計・設定に触れているファイルはない（全${files.length}件中）。`,
    ...(hits.length ? ["", ...hits.slice(0, SHOWN).map(line), ...(hits.length > SHOWN ? [`- ほか${hits.length - SHOWN}件`] : [])] : []),
    ...(hits.length ? ["", "集計の数字が変わる場合は、`log/`から別の計算で出した値と、本番の値を並べてPRに載せる。"] : []),
  ].join("\n"),
);
