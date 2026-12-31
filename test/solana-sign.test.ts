// The Solana side of signFor, offline: a throwaway key signs a 402, and the transaction it made is read
// back and compared with the 402. Nothing is sent: the only server here is a stand-in RPC.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import {
  type Address, address, getAddressEncoder, getBase64Encoder, getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress, getPublicKeyFromAddress, getTransactionDecoder, verifySignature,
} from "@solana/kit";
import bs58 from "bs58";
import { generateKeyPairSync } from "node:crypto";
import { USDC } from "../src/config.js";
import { type Payer, makePayer, signFor } from "../src/pay.js";
import { parse402, primaryAccept } from "../src/x402.js";

const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const CAIP2 = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

/** 64 bytes (private key, public key) of a new key, the way PROBE_SOLANA_SECRET_KEY holds one. */
function newKey(): Uint8Array {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return Buffer.concat([privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32), publicKey.export({ format: "der", type: "spki" }).subarray(-32)]);
}
const newAddress = () => bs58.encode(newKey().subarray(32));

const saved = { ...process.env };
const rpcCalls: string[] = [];
const rpc = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const { id, method } = JSON.parse(body);
    rpcCalls.push(method);
    const mint = Buffer.alloc(82);
    mint[44] = 6; // decimals
    mint[45] = 1; // initialized
    const value =
      method === "getAccountInfo" ? { data: [mint.toString("base64"), "base64"], executable: false, lamports: 1, owner: TOKEN, rentEpoch: 0, space: 82 }
      : method === "getLatestBlockhash" ? { blockhash: newAddress(), lastValidBlockHeight: 1000 }
      : null;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id, ...(value ? { result: { context: { slot: 1 }, value } } : { error: { code: -32601, message: `not served here: ${method}` } }) }));
  });
});

let payer: Payer;
before(async () => {
  await new Promise<void>((r) => rpc.listen(0, "127.0.0.1", r));
  process.env.SOLANA_RPC_URL = `http://127.0.0.1:${(rpc.address() as any).port}`;
  process.env.PROBE_SOLANA_SECRET_KEY = bs58.encode(newKey());
  delete process.env.PROBE_EVM_PRIVATE_KEY;
  payer = await makePayer();
});
after(() => {
  rpc.close();
  process.env = saved;
});

/** A seller's 402 with one Solana offer, as v1 (JSON body) or v2 (header). */
function offer(version: 1 | 2, extra: Record<string, unknown> = {}) {
  const terms = { amount: String(1000 + Math.floor(Math.random() * 40_000)), payTo: newAddress(), feePayer: newAddress() };
  const common = { scheme: "exact", asset: USDC.solana, payTo: terms.payTo, maxTimeoutSeconds: 60, extra: { feePayer: terms.feePayer, ...extra } };
  const doc =
    version === 2
      ? { x402Version: 2, resource: { url: "https://seller.example/x", description: "", mimeType: "application/json" }, accepts: [{ ...common, network: CAIP2, amount: terms.amount }] }
      : { x402Version: 1, error: "", accepts: [{ ...common, network: "solana", maxAmountRequired: terms.amount, resource: "https://seller.example/x", description: "", mimeType: "application/json" }] };
  const parsed = parse402((n) => (version === 2 && n === "payment-required" ? Buffer.from(JSON.stringify(doc)).toString("base64") : null), version === 1 ? JSON.stringify(doc) : "");
  return { parsed, terms };
}

/** The USDC token account of a wallet, derived here and not taken from the library that signed. */
async function usdcAccount(owner: string): Promise<Address> {
  const e = getAddressEncoder();
  return (await getProgramDerivedAddress({ programAddress: ATA, seeds: [e.encode(address(owner)), e.encode(TOKEN), e.encode(address(USDC.solana))] }))[0];
}

async function checkSigned(version: 1 | 2, txVersion: 0 | 1, extra?: Record<string, unknown>) {
  rpcCalls.length = 0;
  const { parsed, terms } = offer(version, extra);
  const s = await signFor(payer, parsed, primaryAccept(parsed)!);
  const me = payer.address.solana!;

  // The payment goes out in the header of its x402 version, and the header holds this transaction.
  const header = s.headers[version === 2 ? "PAYMENT-SIGNATURE" : "X-PAYMENT"];
  assert.ok(header, Object.keys(s.headers).join());
  const wire = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  assert.equal(wire.x402Version, version);

  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(wire.payload.transaction));
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as any;
  assert.equal(msg.version, txVersion);
  const keys: string[] = msg.staticAccounts;
  const ixs = (txVersion === 1 ? msg.instructionHeaders.map((h: any, i: number) => ({ programAddressIndex: h.programAccountIndex, accountIndices: msg.instructionPayloads[i].instructionAccountIndices, data: msg.instructionPayloads[i].instructionData })) : msg.instructions) as { programAddressIndex: number; accountIndices?: number[]; data?: Uint8Array }[];

  // One token instruction: TransferChecked (12) of the 402's amount in USDC, from this wallet to payTo.
  const token = ixs.filter((i) => keys[i.programAddressIndex] === TOKEN);
  assert.equal(token.length, 1);
  const data = Buffer.from(token[0].data!);
  assert.equal(data[0], 12);
  assert.equal(data.readBigUInt64LE(1), BigInt(terms.amount));
  assert.equal(data[9], 6);
  const [from, mint, to, authority] = token[0].accountIndices!.map((i) => keys[i]);
  assert.equal(mint, USDC.solana);
  assert.equal(to, await usdcAccount(terms.payTo));
  assert.equal(from, await usdcAccount(me));
  assert.equal(authority, me);
  // Nothing else in it can move funds: the rest are the compute budget and the memo.
  const others = ixs.map((i) => keys[i.programAddressIndex]).filter((p) => p !== TOKEN);
  assert.ok(others.every((p) => p === "ComputeBudget111111111111111111111111111111" || p === "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), others.join());

  // Signed by this wallet over this message; the facilitator (feePayer) still has to sign.
  assert.equal(keys[0], terms.feePayer);
  const sigs = tx.signatures as Record<string, Uint8Array | null>;
  assert.deepEqual(Object.keys(sigs).sort(), [me, terms.feePayer].sort());
  assert.ok(!sigs[terms.feePayer] || sigs[terms.feePayer]!.every((b) => b === 0));
  assert.ok(await verifySignature(await getPublicKeyFromAddress(address(me)), sigs[me] as any, tx.messageBytes));
  assert.equal(s.payer_key.payer_signature, bs58.encode(sigs[me]!));

  assert.ok(rpcCalls.every((m) => m === "getAccountInfo" || m === "getLatestBlockhash"), rpcCalls.join());
}

test("Solana, x402 v2: the signed transfer has the 402's amount, payTo and USDC mint", () => checkSigned(2, 0));
test("Solana, x402 v1: the signed transfer has the 402's amount, payTo and USDC mint", () => checkSigned(1, 0));
test("Solana: a seller that takes version 1 transactions gets one with the same transfer (x402 v2 and v1)", async () => {
  await checkSigned(2, 1, { transactionVersions: [0, 1] });
  await checkSigned(1, 1, { transactionVersions: [0, 1] });
});
