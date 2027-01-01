import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("/updates/kya: its own HTML file with its title, description and share image, and the route to it", () => {
  const html = read("web/updates/kya/index.html");
  const title = read("web/src/updates/kya.md").split("\n")[0].slice(2);
  assert.ok(html.includes(`<title>${title}</title>`));
  const meta = (k: string) => new RegExp(`<meta (?:name|property)="${k}" content="([^"]+)"`).exec(html)?.[1];
  assert.equal(meta("og:title"), title);
  assert.equal(meta("og:description"), meta("description"));
  assert.equal(meta("og:url"), "https://probe.x402jp.com/updates/kya");
  assert.equal(meta("twitter:card"), "summary_large_image");
  const image = meta("og:image")!;
  assert.ok(image.startsWith("https://probe.x402jp.com/"));
  assert.ok(existsSync(new URL(`../web/public${new URL(image).pathname}`, import.meta.url)));
  assert.ok(JSON.parse(read("vercel.json")).rewrites.some((r: any) => r.source === "/updates/kya" && r.destination === "/updates/kya/index.html"));
});
