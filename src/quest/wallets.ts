// Agent wallets: one CDP Server Wallet EVM account per participant, named from the participant's
// address. The operator wallet (also a CDP account) sends the free runs and pays the gas for
// withdrawals: the agent signs a USDC transferWithAuthorization (EIP-3009), the operator submits it,
// so the agent wallet never needs ETH. Payments use @x402/fetch with fromCdpEvmAccount.
import { createHash, randomBytes } from "node:crypto";
import { CdpClient } from "@coinbase/cdp-sdk";
import { fromCdpEvmAccount } from "@coinbase/cdp-sdk/x402";
import { x402Client } from "@x402/core/client";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { type Hex, createPublicClient, encodeFunctionData, erc20Abi, http, parseSignature } from "viem";
import { getOrCreateAccount } from "./cdp-error.js";
import type { QuestConfig } from "./config.js";

export const agentName = (participant: string) => `q-${createHash("sha256").update(participant.toLowerCase()).digest("hex").slice(0, 32)}`;
export const OPERATOR_NAME = "quest-operator";

export type Account = { address: `0x${string}`; signTypedData: (p: any) => Promise<Hex> };
export interface Wallets {
  agent(participant: string): Promise<Account>;
  operator(): Promise<Account>;
  /** USDC from the operator to `to`; returns the tx hash. */
  sendUsdc(from: Account, to: `0x${string}`, amount: bigint): Promise<string>;
  /** Moves `amount` USDC out of an agent wallet by EIP-3009, gas paid by the operator. */
  withdraw(agent: Account, to: `0x${string}`, amount: bigint): Promise<string>;
  balance(address: `0x${string}`): Promise<bigint>;
  /** fetch that pays x402 402s from this account. */
  payingFetch(account: Account, base?: typeof fetch): typeof fetch;
}

const TWA_ABI = [{
  type: "function", name: "transferWithAuthorization", stateMutability: "nonpayable", outputs: [],
  inputs: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }, { name: "v", type: "uint8" }, { name: "r", type: "bytes32" }, { name: "s", type: "bytes32" },
  ],
}] as const;

export function payingFetch(account: Account, base: typeof fetch = fetch): typeof fetch {
  const client = new x402Client();
  registerExactEvmScheme(client, { signer: fromCdpEvmAccount(account as any) });
  return wrapFetchWithPayment(base, client) as typeof fetch;
}

/** The EIP-3009 authorization the agent signs for a withdrawal. */
export function withdrawalTypedData(cfg: QuestConfig, from: `0x${string}`, to: `0x${string}`, value: bigint, nowSec = Math.floor(Date.now() / 1000), nonce: Hex = `0x${randomBytes(32).toString("hex")}`) {
  return {
    domain: { name: cfg.net.usdcName, version: "2", chainId: cfg.net.chainId, verifyingContract: cfg.net.usdc },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization" as const,
    message: { from, to, value, validAfter: 0n, validBefore: BigInt(nowSec + 600), nonce },
  };
}

export function cdpWallets(cfg: QuestConfig): Wallets {
  let cdp: CdpClient | null = null;
  const c = () => (cdp ??= new CdpClient());
  const pub = createPublicClient({ transport: http(process.env.QUEST_RPC_URL || cfg.net.rpc) });
  const acct = async (name: string) => (await getOrCreateAccount(c().evm, name)) as unknown as Account & { transfer: (o: any) => Promise<{ transactionHash: string }> };
  return {
    agent: (p) => acct(agentName(p)),
    operator: () => acct(OPERATOR_NAME),
    sendUsdc: async (from, to, amount) => (await (from as any).transfer({ to, amount, token: "usdc", network: cfg.network })).transactionHash,
    withdraw: async (agent, to, amount) => {
      const td = withdrawalTypedData(cfg, agent.address, to, amount);
      const sig = parseSignature(await agent.signTypedData(td));
      const op = await acct(OPERATOR_NAME);
      const m = td.message;
      const data = encodeFunctionData({ abi: TWA_ABI, functionName: "transferWithAuthorization", args: [m.from, m.to, m.value, m.validAfter, m.validBefore, m.nonce, Number(sig.v ?? BigInt(sig.yParity + 27)), sig.r, sig.s] });
      const r = await c().evm.sendTransaction({ address: op.address, network: cfg.network, transaction: { to: cfg.net.usdc, data } });
      return r.transactionHash;
    },
    balance: (address) => pub.readContract({ address: cfg.net.usdc, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
    payingFetch,
  };
}
