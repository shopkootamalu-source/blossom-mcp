import { RECLAIM_CLOSES_PER_TX, RECLAIM_FEE_BPS, RECLAIM_FEE_RECIPIENT, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL_MINT, BLOSSOM_ORIGIN, type Config } from "./config.js";
import { rpc, isPubkey, solscanAccount, lastRpcHost } from "./rpc.js";

const LAMPORTS = 1_000_000_000;
const sol = (l: number) => Number((l / LAMPORTS).toFixed(9));

/**
 * READ-ONLY reclaim preview. Mirrors the app's closableByOwner() + fee math
 * (src/lib/reclaim.server.ts:236-253, :54 CLOSES_PER_TX=8, :91 FEE_BPS=100, :358 floor per tx).
 * Builds NO transaction and signs nothing; the user reclaims in their own wallet on blossomtrade.dev/reclaim.
 */
export async function reclaimPreview(cfg: Config, wallet: string, includeWrappedSol: boolean, compareFeePercents: number[]) {
  if (!isPubkey(wallet)) throw new Error("wallet must be a base58 Solana address");
  const closable: { pubkey: string; program: string; mint: string; lamports: number; wrappedSol: boolean }[] = [];
  const skipped: Record<string, number> = { holds_tokens: 0, frozen: 0, active_delegate: 0, foreign_close_authority: 0, wrapped_sol_with_balance_excluded: 0 };
  const token2022WithheldFees: string[] = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const res: any = await rpc(cfg, "getTokenAccountsByOwner", [wallet, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    for (const acc of res?.value ?? []) {
      const info = acc.account?.data?.parsed?.info;
      if (!info) continue;
      const native = info.isNative === true || info.mint === WSOL_MINT;
      const empty = info.tokenAmount?.amount === "0";
      if (!empty && !(includeWrappedSol && native)) { if (native) skipped.wrapped_sol_with_balance_excluded++; else skipped.holds_tokens++; continue; }
      if (info.state === "frozen") { skipped.frozen++; continue; }
      if (info.delegate && info.delegatedAmount?.amount !== "0") { skipped.active_delegate++; continue; }
      if (info.closeAuthority && info.closeAuthority !== wallet) { skipped.foreign_close_authority++; continue; }
      const ext: any[] = info.extensions ?? [];
      const tf = ext.find((e) => e.extension === "transferFeeAmount");
      if (tf && Number(tf.state?.withheldAmount ?? 0) > 0) token2022WithheldFees.push(acc.pubkey);
      closable.push({ pubkey: acc.pubkey, program: programId === TOKEN_PROGRAM ? "spl-token" : "token-2022", mint: info.mint, lamports: acc.account?.lamports ?? 0, wrappedSol: native });
    }
  }
  const gross = closable.reduce((s, a) => s + a.lamports, 0);
  const wrappedLamports = closable.filter((a) => a.wrappedSol).reduce((s, a) => s + a.lamports, 0);
  let fee = 0;
  if (wallet !== RECLAIM_FEE_RECIPIENT) {
    for (let i = 0; i < closable.length; i += RECLAIM_CLOSES_PER_TX) {
      const batch = closable.slice(i, i + RECLAIM_CLOSES_PER_TX).reduce((s, a) => s + a.lamports, 0);
      fee += Math.floor((batch * RECLAIM_FEE_BPS) / 10_000);
    }
  }
  const txCount = Math.ceil(closable.length / RECLAIM_CLOSES_PER_TX);
  const networkFeeLamports = txCount * 5000; // base signature fee; priority fees, if any, are extra
  return {
    wallet,
    closableAccounts: closable.length,
    grossSol: sol(gross),
    blossomFeeSol: sol(fee),
    blossomFeeRule: "1% (100 bps) of the lamports each close returns, floored per transaction of up to 8 closes. For wrapped-SOL accounts the 1% applies to the whole balance, not just rent.",
    netBeforeNetworkFeesSol: sol(gross - fee),
    estimatedTransactions: txCount,
    estimatedBaseNetworkFeeSol: sol(networkFeeLamports),
    wrappedSolIncluded: includeWrappedSol,
    wrappedSolLamportsInGross: sol(wrappedLamports),
    hypotheticalComparisons: compareFeePercents.map((p) => ({
      label: `a competitor reclaim charging ${p}%`,
      youKeepSol: sol(gross - Math.floor(gross * p / 100)),
      note: "Hypothetical rate supplied by the caller; not a claim about any named service.",
    })),
    skippedAccounts: skipped,
    warnings: [
      ...(token2022WithheldFees.length ? [`${token2022WithheldFees.length} Token-2022 account(s) hold withheld transfer fees; closing may fail until harvested.`] : []),
      "Preview only. No transaction was built or signed. Reclaim happens on blossomtrade.dev/reclaim, signed by YOU in your own wallet.",
    ],
    accounts: closable.slice(0, 50).map((a) => ({ ...a, sol: sol(a.lamports), explorer: solscanAccount(a.pubkey) })),
    accountsTruncated: closable.length > 50,
    sources: { rpcHost: lastRpcHost, rpcHostNote: lastRpcHost === "blossomtrade.dev" ? "Answered by Blossom's own RPC proxy because public RPCs refused this method; set SOLANA_RPC_URL for a fully independent read." : undefined, rpcMethod: "getTokenAccountsByOwner (Token + Token-2022, jsonParsed, confirmed)", wallet: solscanAccount(wallet), reclaimPage: `${BLOSSOM_ORIGIN}/reclaim` },
  };
}
