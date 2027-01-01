import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

// The real SDK against a local server; its own usage and error reports stay off.
process.env.DISABLE_CDP_ERROR_REPORTING = "true";
process.env.DISABLE_CDP_USAGE_TRACKING = "true";
const { CdpClient } = await import("@coinbase/cdp-sdk");
const { errorResponse, getOrCreateAccount } = await import("../src/quest/cdp-error.js");

// Throwaway keys, made for this run.
const ed = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
const API_SECRET = Buffer.concat([Buffer.from(ed.d!, "base64url"), Buffer.from(ed.x!, "base64url")]).toString("base64");
const WALLET_SECRET = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const API_ID = "11111111-2222-3333-4444-555555555555";

let server: Server;
let base = "";
let reply: Record<string, number> = {};
before(async () => {
  server = createServer((req, res) => {
    const s = reply[req.method!] ?? 500;
    res.writeHead(s, { "content-type": "application/json" });
    res.end(JSON.stringify({ errorType: s === 401 ? "unauthorized" : s === 404 ? "not_found" : "forbidden_test", errorMessage: `mock ${API_ID}`, correlationId: "corr-1" }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/platform`;
});
after(() => server.close());

async function join(o: { get?: number; post?: number; apiKeySecret?: string; walletSecret?: string; basePath?: string } = {}) {
  reply = { GET: o.get ?? 404, POST: o.post ?? 401 };
  const keys = { apiKeyId: API_ID, apiKeySecret: o.apiKeySecret ?? API_SECRET, walletSecret: o.walletSecret ?? WALLET_SECRET };
  const cdp = new CdpClient({ ...keys, basePath: o.basePath ?? base });
  const e: any = await getOrCreateAccount(cdp.evm as any, "q-test").then(() => assert.fail("expected a failure"), (x) => x);
  const r = errorResponse(e);
  assert.equal(r.status, 500);
  const text = await r.text();
  for (const v of Object.values(keys)) assert.ok(!text.includes(v), "a key value is in the response");
  return { e, body: JSON.parse(text) };
}

test("wallet_secret_format: the Wallet Secret cannot be read", async () => {
  const { e, body } = await join({ walletSecret: WALLET_SECRET.slice(0, -20) });
  assert.match(e.message, /^Something went wrong/);
  assert.deepEqual(body, { error: "quest_error", code: "wallet_secret_format" });
});

test("wallet_secret_rejected: creating is 401, reading the same name is 404", async () => {
  assert.deepEqual((await join({ get: 404, post: 401 })).body, { error: "quest_error", code: "wallet_secret_rejected" });
});

test("api_key_rejected: reading is 401 too", async () => {
  assert.deepEqual((await join({ get: 401 })).body, { error: "quest_error", code: "api_key_rejected" });
});

test("api_key_format: the API key secret cannot be read, or cannot sign", async () => {
  const a = await join({ apiKeySecret: "not-a-key" });
  assert.equal(a.e.name, "UserInputValidationError");
  assert.deepEqual(a.body, { error: "quest_error", code: "api_key_format" });
  // 64 bytes that are not a key pair pass the SDK's format check; signing then fails, wrapped like a bad Wallet Secret.
  const b = await join({ apiKeySecret: Buffer.alloc(64, 7).toString("base64") });
  assert.match(b.e.message, /^Something went wrong/);
  assert.match(b.e.cause.message, /^Failed to generate Ed25519 JWT/);
  assert.deepEqual(b.body, { error: "quest_error", code: "api_key_format" });
});

test("cdp_network: CDP cannot be reached", async () => {
  const closed = createServer();
  await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
  const port = (closed.address() as AddressInfo).port;
  await new Promise((r) => closed.close(r));
  assert.deepEqual((await join({ basePath: `http://127.0.0.1:${port}/platform` })).body, { error: "quest_error", code: "cdp_network" });
});

test("cdp_other: status, type and correlation id only", async () => {
  assert.deepEqual((await join({ get: 403 })).body, { error: "quest_error", code: "cdp_other", statusCode: 403, errorType: "forbidden_test", correlationId: "corr-1" });
});

test("no key value from the environment in the response, whatever the failure", async () => {
  const env = { CDP_API_KEY_ID: API_ID, CDP_API_KEY_SECRET: API_SECRET, CDP_WALLET_SECRET: WALLET_SECRET.slice(0, -20) };
  const old = { ...process.env };
  Object.assign(process.env, env);
  try {
    for (const get of [401, 403, 404]) {
      reply = { GET: get, POST: 401 };
      const e = await getOrCreateAccount(new CdpClient({ basePath: base }).evm as any, "q-test").catch((x) => x);
      const text = await errorResponse(e).text();
      assert.match(text, /"code"/);
      for (const v of Object.values(env)) assert.ok(!text.includes(v));
    }
  } finally {
    for (const k of Object.keys(env)) if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
  }
});

test("an error outside the CDP account call gets no code", async () => {
  const e = Object.assign(new Error("store down"), { name: "NetworkError" });
  assert.deepEqual(await errorResponse(e).json(), { error: "quest_error", detail: "store down" });
});
