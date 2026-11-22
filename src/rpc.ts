import type { Config } from "./config.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export let lastRpcHost: string | null = null;

/**
 * JSON-RPC against Solana mainnet. Tries each configured endpoint in order (403/429/5xx/"blocked" -> next),
 * then backs off and retries. Only the hostname is ever reported (a URL may carry a key).
 */
export async function rpc<T = unknown>(cfg: Config, method: string, params: unknown[]): Promise<T> {
  let last: unknown = null;
  for (let round = 0; round < 3; round++) {
    for (const url of cfg.rpcUrls) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: AbortSignal.timeout(20_000),
        });
        const text = await res.text();
        let body: { result?: T; error?: { code: number; message: string } } = {};
        try { body = JSON.parse(text); } catch { /* non-JSON */ }
        if (!res.ok || body.error) {
          const msg = body.error ? `${body.error.code}: ${body.error.message}` : `HTTP ${res.status}`;
          // A deterministic request error (bad params) is final; capacity/policy errors move on.
          if (body.error && res.ok && !/429|rate|blocked|not available|paid|limit|version/i.test(msg)) throw Object.assign(new Error(`RPC error ${msg}`), { final: true });
          last = new Error(`RPC ${new URL(url).hostname} ${msg}`);
          continue;
        }
        lastRpcHost = new URL(url).hostname;
        return body.result as T;
      } catch (e: any) {
        if (e?.final) throw e;
        last = e;
      }
    }
    await sleep(800 * (round + 1));
  }
  throw last instanceof Error ? last : new Error("RPC failed");
}

export const solscanTx = (sig: string) => `https://solscan.io/tx/${sig}`;
export const solscanAccount = (a: string) => `https://solscan.io/account/${a}`;
export const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
export const isPubkey = (s: string) => BASE58.test(s) && s.length >= 32 && s.length <= 44;
export const isSignature = (s: string) => BASE58.test(s) && s.length >= 64 && s.length <= 90;
