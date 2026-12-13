import { ATTESTATION_WALLET, BLOSSOM_ORIGIN, MEMO_PROGRAMS, type Config } from "./config.js";
import { rpc, solscanTx, isSignature } from "./rpc.js";

export interface ParsedMemo {
  mint: string; symbol: string | null; mcapCallUsd: number; tsCallMs: number;
  feed: string | null; smartCount: number; conviction: boolean;
}

/** Same parser as the public auditor (blossom-verify/verify.js parseMemo): fields read from both ends, symbols may hold spaces/pipes. */
export function parseMemo(raw: string | null | undefined): ParsedMemo | null {
  if (!raw) return null;
  const text = raw.replace(/^\[\d+\]\s*/, "").trim();
  if (!text.startsWith("BLSM1|")) return null;
  const parts = text.split("|");
  if (parts.length < 8) return null;
  const tail = parts.slice(-5);
  const symbol = parts.slice(2, parts.length - 5).join("|");
  const mcapCallUsd = Number(tail[0]);
  const tsCallMs = Number(tail[1]);
  if (!Number.isFinite(mcapCallUsd) || !Number.isFinite(tsCallMs)) return null;
  return { mint: parts[1], symbol: symbol || null, mcapCallUsd, tsCallMs, feed: tail[2] || null, smartCount: Number(tail[3]) || 0, conviction: tail[4] === "1" };
}

export interface SealCheck {
  signature: string;
  valid: boolean;
  checks: Record<string, boolean | null>;
  problems: string[];
  memo: ParsedMemo | null;
  slot: number | null;
  blockTime: number | null;
  sealedAtIso: string | null;
  memoClaimedCallIso: string | null;
  sealLatencySeconds: number | null;
  sources: { explorer: string; rpcMethod: string; rpcHost?: string | null; rpcHostsTried?: string[]; proofPage?: string };
}

/**
 * Independent verification of ONE seal transaction (signer + fee-payer check):
 *  - the attestation wallet must be a SIGNER and the FEE PAYER (touching the wallet is not enough),
 *  - the tx must have succeeded and be finalized,
 *  - a BLSM1 memo must come from the SPL Memo program,
 *  - the authoritative time is the validator blockTime, never the memo's own tsCallMs.
 */
export async function verifySealTx(cfg: Config, signature: string, expectedMint?: string, options: { backoffMs?: number } = {}): Promise<SealCheck> {
  const out: SealCheck = {
    signature, valid: false, checks: {}, problems: [], memo: null, slot: null, blockTime: null,
    sealedAtIso: null, memoClaimedCallIso: null, sealLatencySeconds: null,
    sources: { explorer: solscanTx(signature), rpcMethod: `getTransaction("${signature}", {encoding:"jsonParsed", commitment:"finalized"})` },
  };
  if (!isSignature(signature)) { out.problems.push("Not a base58 transaction signature."); return out; }
  const hostsTried: string[] = [];
  const tx: any = await rpc(cfg, "getTransaction", [
    signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "finalized" },
  ], { retryOnNull: true, hostsTried, backoffMs: options.backoffMs }).catch(() => null);
  out.checks.found_finalized = !!tx;
  out.sources.rpcHost = tx ? hostsTried.at(-1) : null;
  out.sources.rpcHostsTried = [...new Set(hostsTried)];
  if (!tx) {
    out.problems.push(`Receipt unavailable: no configured RPC returned a finalized receipt for this signature (tried: ${out.sources.rpcHostsTried.join(", ") || "none"}). This does not mean the seal is invalid.`);
    return out;
  }
  out.slot = tx.slot ?? null;
  out.blockTime = tx.blockTime ?? null;
  out.checks.succeeded = tx.meta?.err == null;
  if (!out.checks.succeeded) out.problems.push("Transaction failed on-chain; a failed tx seals nothing.");
  const keys: any[] = tx.transaction?.message?.accountKeys ?? [];
  const walletKey = keys.find((k) => (k.pubkey ?? k) === ATTESTATION_WALLET);
  out.checks.attestation_wallet_signed = !!walletKey?.signer;
  out.checks.attestation_wallet_is_fee_payer = (keys[0]?.pubkey ?? keys[0]) === ATTESTATION_WALLET;
  if (!out.checks.attestation_wallet_signed) out.problems.push("Attestation wallet did NOT sign this transaction — anyone can write a BLSM1 memo that merely mentions the wallet.");
  if (!out.checks.attestation_wallet_is_fee_payer) out.problems.push("Attestation wallet is not the fee payer.");
  const ixs: any[] = tx.transaction?.message?.instructions ?? [];
  const memos = ixs.filter((ix) => MEMO_PROGRAMS.has(ix.programId)).map((ix) => (typeof ix.parsed === "string" ? ix.parsed : null)).map(parseMemo).filter(Boolean) as ParsedMemo[];
  out.checks.has_blsm1_memo = memos.length > 0;
  out.checks.single_blsm1_memo = memos.length === 1;
  if (!memos.length) out.problems.push("No BLSM1 memo from the SPL Memo program in this transaction.");
  if (memos.length > 1) out.problems.push("More than one BLSM1 memo in one transaction (ambiguous).");
  out.memo = memos[0] ?? null;
  if (expectedMint) {
    out.checks.mint_matches = out.memo?.mint === expectedMint;
    if (!out.checks.mint_matches) out.problems.push(`Memo mint ${out.memo?.mint ?? "(none)"} does not match ${expectedMint}.`);
  }
  out.checks.has_block_time = out.blockTime != null;
  if (out.blockTime != null) out.sealedAtIso = new Date(out.blockTime * 1000).toISOString();
  if (out.memo) {
    out.memoClaimedCallIso = new Date(out.memo.tsCallMs).toISOString();
    if (out.blockTime != null) {
      out.sealLatencySeconds = Math.round(out.blockTime - out.memo.tsCallMs / 1000);
      // The memo time is self-reported. A call that claims to be later than the block it landed in is inconsistent.
      out.checks.memo_time_not_after_block = out.memo.tsCallMs / 1000 <= out.blockTime + 5;
      if (!out.checks.memo_time_not_after_block) out.problems.push("Memo claims a call time after the block that sealed it.");
    }
    out.sources.proofPage = `${BLOSSOM_ORIGIN}/proof?mint=${out.memo.mint}`;
  }
  out.valid = !!out.checks.found_finalized && !!out.checks.succeeded && !!out.checks.attestation_wallet_signed
    && !!out.checks.attestation_wallet_is_fee_payer && !!out.checks.single_blsm1_memo && !!out.checks.has_block_time
    && out.checks.mint_matches !== false && out.checks.memo_time_not_after_block !== false;
  return out;
}

/** Candidates for a mint: signatures printed on Blossom's proof page + the attestation wallet's recent history (memo field). Each is then verified on-chain independently. */
export async function verifySealByMint(cfg: Config, mint: string, scanPages = 2) {
  const candidates = new Set<string>();
  const notes: string[] = [];
  try {
    const res = await fetch(`${BLOSSOM_ORIGIN}/proof?mint=${encodeURIComponent(mint)}`, { headers: { "accept-encoding": "identity" }, signal: AbortSignal.timeout(20_000) });
    const html = await res.text();
    for (const m of html.matchAll(/[1-9A-HJ-NP-Za-km-z]{86,88}/g)) candidates.add(m[0]);
    notes.push(`proof page listed ${candidates.size} candidate signature(s) (used only as pointers; each is re-verified on-chain)`);
  } catch { notes.push("proof page unreachable; relying on chain scan only"); }
  let before: string | undefined;
  let scanned = 0;
  let scanFailed = false;
  for (let p = 0; p < scanPages; p++) {
    let rows: any[];
    try {
      rows = await rpc(cfg, "getSignaturesForAddress", [ATTESTATION_WALLET, { limit: 1000, ...(before ? { before } : {}) }]);
    } catch {
      scanFailed = true;
      notes.push("RPC wallet history unavailable. Only the candidates found so far could be checked.");
      break;
    }
    if (!rows?.length) break;
    scanned += rows.length;
    for (const r of rows) { if (!r.err && typeof r.memo === "string" && r.memo.includes(`|${mint}|`)) candidates.add(r.signature); }
    before = rows[rows.length - 1].signature;
    if (rows.length < 1000) break;
  }
  notes.push(`scanned the newest ${scanned} attestation-wallet signatures for memos naming this mint`);
  const list = [...candidates].slice(0, 12);
  const results: SealCheck[] = [];
  for (const sig of list) results.push(await verifySealTx(cfg, sig, mint));
  const valid = results.filter((r) => r.valid).sort((a, b) => (a.blockTime ?? 0) - (b.blockTime ?? 0));
  const unavailable = results.length ? results.some((r) => r.checks.found_finalized === false) : scanFailed;
  return {
    mint,
    verdict: valid.length ? "VERIFIED" : "NOT_VERIFIED",
    verdictReason: !valid.length && unavailable ? "RECEIPT_UNAVAILABLE" : undefined,
    canonicalSeal: valid[0] ?? null,
    note: valid.length > 1 ? "Several valid seals exist for this mint; the canonical one is the EARLIEST by validator blockTime." : undefined,
    rejectedCandidates: results.filter((r) => !r.valid).map((r) => ({ signature: r.signature, problems: r.problems, explorer: r.sources.explorer })),
    otherValidSeals: valid.slice(1).map((r) => ({ signature: r.signature, sealedAtIso: r.sealedAtIso, explorer: r.sources.explorer })),
    searchNotes: notes,
    proofPage: `${BLOSSOM_ORIGIN}/proof?mint=${mint}`,
  };
}
