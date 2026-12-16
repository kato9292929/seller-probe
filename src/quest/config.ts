// Quest settings, all from the environment. Production takes Base mainnet USDC only; anything else
// (previews, local runs) runs on Base Sepolia unless QUEST_NETWORK says otherwise.
export type QuestNetwork = "base" | "base-sepolia";

export const NET: Record<QuestNetwork, { caip2: `eip155:${number}`; chainId: number; usdc: `0x${string}`; usdcName: string; rpc: string; explorer: string }> = {
  base: { caip2: "eip155:8453", chainId: 8453, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", usdcName: "USD Coin", rpc: "https://mainnet.base.org", explorer: "https://basescan.org" },
  "base-sepolia": { caip2: "eip155:84532", chainId: 84532, usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", usdcName: "USDC", rpc: "https://sepolia.base.org", explorer: "https://sepolia.basescan.org" },
};

const num = (v: string | undefined, d: number) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);

export function questConfig(env: Record<string, string | undefined> = process.env) {
  const network: QuestNetwork = env.QUEST_NETWORK === "base" || env.QUEST_NETWORK === "base-sepolia" ? env.QUEST_NETWORK : env.VERCEL_ENV === "production" ? "base" : "base-sepolia";
  const priceUsd = num(env.QUEST_PRICE_USD, 0.005);
  return {
    network, net: NET[network],
    priceUsd, priceAtomic: BigInt(Math.round(priceUsd * 1e6)),
    payTo: (env.QUEST_PAY_TO ?? "") as `0x${string}` | "",
    freeRuns: num(env.QUEST_FREE_RUNS, 5),
    freeDailyCapUsd: num(env.QUEST_FREE_DAILY_CAP_USD, 5),
    dailyPointCap: num(env.QUEST_DAILY_POINT_CAP, 500),
    facilitatorUrl: env.QUEST_FACILITATOR_URL || null,
    cdpReady: !!(env.CDP_API_KEY_ID && env.CDP_API_KEY_SECRET),
    walletReady: !!(env.CDP_API_KEY_ID && env.CDP_API_KEY_SECRET && env.CDP_WALLET_SECRET),
    /** Signs the session cookie; derived from the CDP secret when no own secret is set. */
    sessionSecret: env.QUEST_SESSION_SECRET || env.CDP_API_KEY_SECRET || "",
  };
}
export type QuestConfig = ReturnType<typeof questConfig>;
