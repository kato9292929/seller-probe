// Why a CDP account call failed, as one fixed code. The response is public, so it carries the code
// only: never the SDK's message or cause (those stay in the server log, printed by api-quest.ts).
// Error names and fields are those of @coinbase/cdp-sdk 1.60.0.
export type CdpErrorCode = "wallet_secret_format" | "wallet_secret_rejected" | "api_key_rejected" | "api_key_format" | "cdp_network" | "cdp_other";
export type CdpFailure = { code: CdpErrorCode; statusCode?: number; errorType?: string; correlationId?: string };

type Evm = { getOrCreateAccount(o: { name: string }): Promise<unknown>; getAccount(o: { name: string }): Promise<unknown> };

const status = (e: any): number | undefined => (e?.name === "APIError" ? e.statusCode : undefined);

/** Failures of CDP calls only. The error itself is left as it was, so the log does not change. */
const failures = new WeakMap<object, CdpFailure>();

async function classify(e: any, evm: Evm, name: string): Promise<CdpFailure> {
  if (e?.cause?.name === "InvalidWalletSecretFormatError") return { code: "wallet_secret_format" };
  if (e?.name === "UserInputValidationError") return { code: "api_key_format" };
  // The other way an unusable API key secret fails: signing breaks and the SDK wraps it.
  if (e?.name === "UnknownError" && /^Failed to generate Ed25519 JWT/.test(e.cause?.message ?? "")) return { code: "api_key_format" };
  if (e?.name === "NetworkError") return { code: "cdp_network" };
  if (status(e) === 401) {
    // getOrCreateAccount reads with the API key alone, then creates with the Wallet Secret too:
    // reading the same name again tells which of the two was refused.
    const read = await evm.getAccount({ name }).then(() => 200, status);
    if (read === 404) return { code: "wallet_secret_rejected" };
    if (read === 401) return { code: "api_key_rejected" };
  }
  return {
    code: "cdp_other",
    ...(typeof e?.statusCode === "number" ? { statusCode: e.statusCode } : {}),
    ...(typeof e?.errorType === "string" ? { errorType: e.errorType } : {}),
    ...(typeof e?.correlationId === "string" ? { correlationId: e.correlationId } : {}),
  };
}

export async function getOrCreateAccount(evm: Evm, name: string): Promise<unknown> {
  try {
    return await evm.getOrCreateAccount({ name });
  } catch (e) {
    if (e && typeof e === "object") failures.set(e, await classify(e, evm, name));
    throw e;
  }
}

/** The 500 for an uncaught error: a fixed code for a CDP failure, the message for anything else. */
export function errorResponse(e: unknown): Response {
  const cdp = e && typeof e === "object" ? failures.get(e) : undefined;
  if (cdp) return Response.json({ error: "quest_error", ...cdp }, { status: 500 });
  return Response.json({ error: "quest_error", detail: String((e as Error)?.message ?? e).slice(0, 200) }, { status: 500 });
}
