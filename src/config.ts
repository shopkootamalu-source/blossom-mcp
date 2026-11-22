/** Runtime configuration. Nothing here is a secret except the user's own Blossom key. */
export const BLOSSOM_ORIGIN = "https://blossomtrade.dev";
export const ATTESTATION_WALLET = "954wdksZqnk9RQRJpgq564omv5aAiLfTG8Fqqb5y6AD9";
export const MEMO_PROGRAMS = new Set([
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
]);
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
/** Reclaim fee as the app computes it: src/lib/reclaim.server.ts FEE_BPS = 100, CLOSES_PER_TX = 8. */
export const RECLAIM_FEE_BPS = 100;
export const RECLAIM_CLOSES_PER_TX = 8;
export const RECLAIM_FEE_RECIPIENT = "JDJnYygPXTDbc91Y1MJeAXBEXr6Gr4t9NSQQqHfCmA2M";

/** Scopes that prepare or execute spends. This read-only connector refuses keys that carry them. */
export const SPEND_SCOPES = ["wallet:trade", "send:preview"] as const;

export interface Config {
  apiKey: string | null;
  rpcUrls: string[];
  allowSendPreviewScope: boolean;
}

export function configFromEnv(env: Record<string, string | undefined>, apiKeyOverride?: string | null): Config {
  const custom = (env.SOLANA_RPC_URL ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return {
    apiKey: (apiKeyOverride ?? env.BLOSSOM_API_KEY ?? "").trim() || null,
    // Default: two independent public RPCs, then Blossom's own public RPC proxy as a LAST resort
    // (public RPCs block getTokenAccountsByOwner). Set SOLANA_RPC_URL to your own RPC for full independence.
    rpcUrls: custom.length ? custom : ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com", "https://blossomtrade.dev/api/rpc"],
    allowSendPreviewScope: env.BLOSSOM_ALLOW_SEND_PREVIEW_SCOPE === "1",
  };
}
