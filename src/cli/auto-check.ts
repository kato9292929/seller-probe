// npm run auto-check: writes status/anomalies.json; with GITHUB_TOKEN and GITHUB_REPOSITORY, syncs the issues.
// npm run auto-check -- --urls: only lists, on this terminal, the URLs refused twice in a row.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { findAnomalies, LABEL, refusedTwice, syncIssues, type Issue, type Issues } from "../auto-check.js";
import { ROOT } from "../config.js";
import { LOG_DIR } from "../log.js";

const now = new Date();

if (process.argv.includes("--urls")) {
  if (process.env.CI) throw new Error("--urls is for local use: the workflow's log is public");
  const r = refusedTwice(LOG_DIR(), now);
  if (r) console.log(`${r.dates.join(" / ")}: ${r.urls.length}`);
  for (const u of r?.urls ?? []) console.log(`${u.url}\t${u.reason}`);
  process.exit(0);
}

const ended = process.env.RUN_ENDED;
const found = findAnomalies(LOG_DIR(), now, ended === "free" || ended === "paid" || ended === "kya" ? ended : null);
for (const a of found) console.log(`${a.kind} ${a.date}: ${a.detail}`);
if (!found.length) console.log("no anomaly");

// Written only when something changed: every commit on main deploys the site.
const file = resolve(ROOT, "status/anomalies.json");
const prev = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
if (JSON.stringify(prev?.anomalies ?? []) !== JSON.stringify(found)) {
  mkdirSync(resolve(ROOT, "status"), { recursive: true });
  writeFileSync(file, JSON.stringify({ changed_at: now.toISOString(), anomalies: found }, null, 1) + "\n");
}

const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = process.env;
if (token && repo) {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/issues${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
    });
    if (!res.ok) throw new Error(`GitHub ${method} issues${path}: HTTP ${res.status}`);
    return res.json();
  };
  const api: Issues = {
    listOpen: async () => (await call("GET", `?state=open&labels=${LABEL}&per_page=100`)) as Issue[],
    create: async (title, body) => void (await call("POST", "", { title, body, labels: [LABEL] })),
    update: async (n, body) => void (await call("PATCH", `/${n}`, { body })),
    comment: async (n, body) => void (await call("POST", `/${n}/comments`, { body })),
    close: async (n) => void (await call("PATCH", `/${n}`, { state: "closed", state_reason: "completed" })),
  };
  for (const d of await syncIssues(found, api)) console.log(d);
}
