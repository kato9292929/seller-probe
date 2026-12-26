// The self-check's refetch proof (Delivery Receipt 0.2.0): signed by the probe wallet that paid,
// over the payment id and the resource the payment header names. Keys here are throwaway test keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import bs58 from "bs58";
import { recoverMessageAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { decodeRefetchProof, refetchProofMessage } from "@x402jp/delivery-receipt-verify";
import { paidResource, refetchProof } from "../src/self-check.js";

const NOW = Date.UTC(2026, 11, 17);
const RESOURCE = "https://jin.x402jp.com/api/jin/series";

test("paidResource reads the v2 payment header's resource, else drops the query", () => {
  const h = Buffer.from(JSON.stringify({ x402Version: 2, resource: { url: RESOURCE } })).toString("base64");
  assert.equal(paidResource({ "PAYMENT-SIGNATURE": h }, RESOURCE + "?from=2026-10-01"), RESOURCE);
  assert.equal(paidResource({ "X-PAYMENT": "x" }, RESOURCE + "?from=2026-10-01"), RESOURCE);
});

test("EVM proof: EIP-191 over the exact message, recovers to the paying key", async () => {
  const key = generatePrivateKey();
  process.env.PROBE_EVM_PRIVATE_KEY = key;
  try {
    const proof = decodeRefetchProof(await refetchProof("base", "0x" + "11".repeat(32), RESOURCE, NOW))!;
    assert.equal(proof.ts, NOW / 1000);
    const message = refetchProofMessage({ paymentId: "0x" + "11".repeat(32), resource: RESOURCE, ts: proof.ts });
    assert.equal(await recoverMessageAddress({ message: { raw: message }, signature: proof.sig as `0x${string}` }), privateKeyToAccount(key).address);
  } finally {
    delete process.env.PROBE_EVM_PRIVATE_KEY;
  }
});

test("Solana proof: ed25519 over the exact message, base58, verifies with the paying address", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const seed = Buffer.from(privateKey.export({ format: "jwk" }).d!, "base64url");
  const pub = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  process.env.PROBE_SOLANA_SECRET_KEY = bs58.encode(Buffer.concat([seed, pub]));
  try {
    const proof = decodeRefetchProof(await refetchProof("solana", "5sig", RESOURCE, NOW))!;
    const message = refetchProofMessage({ paymentId: "5sig", resource: RESOURCE, ts: proof.ts });
    const spki = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub]), format: "der", type: "spki" });
    assert.ok(verify(null, message, spki, bs58.decode(proof.sig)));
  } finally {
    delete process.env.PROBE_SOLANA_SECRET_KEY;
  }
});
