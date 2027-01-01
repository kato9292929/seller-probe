import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = ".github/workflows";
const SCRIPT = `${DIR}/sensitive-paths.mjs`;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const made: string[] = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A small repository whose main has the check; `change` is the pull request. Returns what main's copy prints. */
function listed(change: (put: (f: string, s: string) => void, dir: string) => void): string[] {
  const dir = mkdtempSync(join(tmpdir(), "paths-"));
  made.push(dir);
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8" }).trim();
  const put = (f: string, s: string) => (mkdirSync(dirname(join(dir, f)), { recursive: true }), writeFileSync(join(dir, f), s));
  const commit = () => (git("add", "-A"), git("commit", "-qm", "x"), git("rev-parse", "HEAD"));
  git("init", "-q", "-b", "main");
  put("src/pay.ts", "export const pay = 1;\n".repeat(20));
  put("src/budget.ts", "export const cap = 1;\n");
  put("web/page.ts", "page\n");
  put(`${DIR}/ci.yml`, "name: ci\n");
  mkdirSync(join(dir, DIR), { recursive: true });
  copyFileSync(join(ROOT, SCRIPT), join(dir, SCRIPT));
  const base = commit();
  git("checkout", "-qb", "pr");
  change(put, dir);
  const head = commit();
  git("checkout", "-q", "main"); // the workflow runs main's copy
  const out = execFileSync(process.execPath, [SCRIPT, base, head], { cwd: dir, encoding: "utf8" });
  assert.ok(out.startsWith("<!-- sensitive-paths -->\n"));
  return [...out.matchAll(/^- `(.+)`$/gm)].map((m) => m[1]);
}

test("a file moved out of a listed place is listed at its old path", () => {
  assert.deepEqual(listed((_, dir) => renameSync(join(dir, "src/pay.ts"), join(dir, "web/pay.ts"))), ["src/pay.ts"]);
});

test("a pull request that rewrites the check is still listed by main's copy, with what it tried to hide", () => {
  assert.deepEqual(
    listed((put) => {
      put(SCRIPT, 'console.log("<!-- sensitive-paths -->\\nnothing here");\n');
      put("src/budget.ts", "export const cap = 1000;\n");
    }),
    [SCRIPT, "src/budget.ts"],
  );
});

test("a change to the CI settings is listed, a new workflow included", () => {
  assert.deepEqual(listed((put) => (put(`${DIR}/ci.yml`, "name: off\n"), put(`${DIR}/new.yml`, "name: new\n"))), [`${DIR}/ci.yml`, `${DIR}/new.yml`]);
});

test("other files are not listed, nor a name that only begins like a listed file", () => {
  assert.deepEqual(listed((put) => (put("web/page.ts", "new\n"), put("src/pay.ts.md", "note\n"))), []);
});

test("every listed place exists in the repository", async () => {
  const src = readFileSync(join(ROOT, SCRIPT), "utf8");
  const paths = [...src.slice(src.indexOf("PATHS = ["), src.indexOf("];")).matchAll(/"(.+?)"/g)].map((m) => m[1]);
  assert.equal(paths.length, 19);
  const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 }).split("\n");
  for (const p of paths) assert.ok(files.some((f) => (p.endsWith("/") ? f.startsWith(p) : f === p)), p);
});

test("the workflow runs main's check and never the pull request's code", () => {
  const yml = readFileSync(join(ROOT, DIR, "sensitive-paths.yml"), "utf8");
  assert.match(yml, /^on:\n  workflow_run:\n    workflows: \[ci\]\n/m);
  // GitHub refuses to start it in a public repository (2026-12-31: startup_failure).
  assert.doesNotMatch(yml, /^  pull_request_target:/m);
  // It follows the run named "ci", which has to exist for every pull request.
  assert.match(readFileSync(join(ROOT, DIR, "ci.yml"), "utf8"), /^name: ci\n[\s\S]*^  pull_request:\n/m);
  assert.match(yml, /ref: main\n/);
  assert.doesNotMatch(yml, /git (checkout|merge|switch)|npm |npx /);
});
