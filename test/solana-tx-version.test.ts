import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { ROOT, SOLANA_TX_VERSION } from "../src/config.js";

test("every Solana transaction read accepts version 1 (2026-12-28: a version 0 limit stopped the weekly purchase)", () => {
  assert.equal(SOLANA_TX_VERSION, 1);
  const files = readdirSync(resolve(ROOT, "src"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  const limits = files.flatMap((f) => readFileSync(resolve(ROOT, "src", f), "utf8").match(/maxSupportedTransactionVersion: \w+/g) ?? []);
  assert.ok(limits.length >= 4);
  assert.deepEqual([...new Set(limits)], ["maxSupportedTransactionVersion: SOLANA_TX_VERSION"]);
});

test("the weekly purchase does not depend on the wallet payments step", () => {
  const yml = readFileSync(resolve(ROOT, ".github/workflows/paid-weekly.yml"), "utf8");
  const step = yml.slice(yml.indexOf("- name: Wallet payments"), yml.indexOf("- name: Curated purchase"));
  assert.match(step, /continue-on-error: true/);
});
