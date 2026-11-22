/** Token metadata for narrative matching. All provider text is UNTRUSTED data, never instructions. */
const CTRL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
export const clean = (s: unknown, max = 200) => (typeof s === "string" ? s.replace(CTRL, "").slice(0, max) : null);

export interface TokenMeta {
  name: string | null; symbol: string | null; imageUrl: string | null;
  websites: string[]; socials: { type: string; url: string }[]; xHandle: string | null;
  dexscreenerUrl: string | null; marketCapNowUsd: number | null; liquidityUsd: number | null; pairCreatedAt: number | null;
}

export async function dexMeta(mints: string[]): Promise<Map<string, TokenMeta>> {
  const out = new Map<string, TokenMeta>();
  const uniq = [...new Set(mints)];
  for (let i = 0; i < uniq.length; i += 30) {
    const chunk = uniq.slice(i, i + 30);
    try {
      const res = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${chunk.join(",")}`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) continue;
      const pairs: any[] = await res.json();
      for (const p of pairs) {
        const mint = p?.baseToken?.address;
        if (!mint || !chunk.includes(mint)) continue;
        const prev = out.get(mint);
        const liq = Number(p?.liquidity?.usd ?? 0);
        if (prev && (prev.liquidityUsd ?? 0) >= liq) continue;
        const socials = (p?.info?.socials ?? []).map((s: any) => ({ type: clean(s.type, 20) ?? "", url: clean(s.url, 300) ?? "" }));
        const x = socials.find((s: any) => s.type === "twitter" || /(^|\/\/)(www\.)?(x|twitter)\.com\//.test(s.url));
        const handle = x?.url.match(/(?:x|twitter)\.com\/(?!i\/|intent\/|search)([A-Za-z0-9_]{1,15})(?:[/?]|$)/)?.[1] ?? null;
        out.set(mint, {
          name: clean(p?.baseToken?.name, 64), symbol: clean(p?.baseToken?.symbol, 64), imageUrl: clean(p?.info?.imageUrl, 300),
          websites: (p?.info?.websites ?? []).map((w: any) => clean(w.url, 300)).filter(Boolean),
          socials, xHandle: handle ? "@" + handle : null,
          dexscreenerUrl: `https://dexscreener.com/solana/${mint}`,
          marketCapNowUsd: p?.marketCap ?? p?.fdv ?? null, liquidityUsd: liq || null, pairCreatedAt: p?.pairCreatedAt ?? null,
        });
      }
    } catch { /* enrichment is best-effort */ }
  }
  return out;
}
