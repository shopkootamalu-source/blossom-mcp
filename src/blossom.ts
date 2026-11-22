import { BLOSSOM_ORIGIN, SPEND_SCOPES, type Config } from "./config.js";

export class BlossomError extends Error {
  constructor(public code: string, message: string, public status?: number) { super(message); }
}

const UA = "blossom-mcp/0.1 (+https://blossomtrade.dev)";

async function getJson(path: string, key: string | null): Promise<{ status: number; body: any; url: string }> {
  const url = `${BLOSSOM_ORIGIN}${path}`;
  const headers: Record<string, string> = { accept: "application/json", "user-agent": UA };
  // Header only: the API refuses keys in URLs (CREDENTIAL_IN_URL) and so do we.
  if (key) headers.authorization = `Bearer ${key}`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(25_000) });
  const text = await res.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { body = { ok: false, error: text.slice(0, 200) }; }
  return { status: res.status, body, url };
}

export async function publicGet(path: string) {
  const r = await getJson(path, null);
  if (r.status >= 400 || r.body?.ok === false) throw new BlossomError(r.body?.code ?? "HTTP_" + r.status, r.body?.error ?? `HTTP ${r.status}`, r.status);
  return r;
}

export interface KeyInfo { keyId?: string; application?: string; scopes: string[] }

const scopeCache = new Map<string, { at: number; info: KeyInfo }>();

/** Reads the key's own grant from /api/v1/capabilities (no scope needed) and refuses spend-capable keys. */
export async function checkKey(cfg: Config): Promise<KeyInfo | null> {
  if (!cfg.apiKey) return null;
  const hit = scopeCache.get(cfg.apiKey);
  if (hit && Date.now() - hit.at < 5 * 60_000) return enforce(cfg, hit.info);
  const r = await getJson("/api/v1/capabilities", cfg.apiKey);
  if (r.status === 401) throw new BlossomError("INVALID_KEY", "Blossom rejected this API key (unknown or revoked). Generate a read-only key at https://blossomtrade.dev/?tab=x.", 401);
  if (r.status >= 400) throw new BlossomError(r.body?.code ?? "HTTP_" + r.status, r.body?.error ?? `capabilities HTTP ${r.status}`, r.status);
  const k = r.body?.data?.key ?? {};
  let scopes: unknown = k.scopes ?? [];
  if (typeof scopes === "string") { try { scopes = JSON.parse(scopes); } catch { scopes = [scopes]; } }
  const info: KeyInfo = { keyId: k.keyId, application: k.application, scopes: Array.isArray(scopes) ? scopes.map(String) : [] };
  scopeCache.set(cfg.apiKey, { at: Date.now(), info });
  return enforce(cfg, info);
}

function enforce(cfg: Config, info: KeyInfo): KeyInfo {
  if (info.scopes.includes("wallet:trade")) {
    throw new BlossomError("SPEND_SCOPE_REFUSED",
      "This key has wallet:trade (it can spend from a server-held trading wallet). This connector is read-only and refuses it. " +
      "Rotate the key on https://blossomtrade.dev/?tab=x with ONLY signals:read and recaps:read ticked, and keep the trading key out of any AI tool.");
  }
  if (info.scopes.includes("send:preview") && !cfg.allowSendPreviewScope) {
    throw new BlossomError("SPEND_SCOPE_REFUSED",
      "This key has send:preview, which prepares spend actions. This connector is read-only and accepts only read scopes. " +
      "Rotate the key with ONLY signals:read and recaps:read ticked.");
  }
  return info;
}

/** Keyed GET against /api/v1/*. Requires a key that passed checkKey. */
export async function keyedGet(cfg: Config, path: string, needScope: string) {
  const info = await checkKey(cfg);
  if (!info) throw new BlossomError("KEY_REQUIRED", `This read needs your own Blossom API key with ${needScope}. Link X at https://blossomtrade.dev/?tab=x, generate a key with only signals:read + recaps:read, and set BLOSSOM_API_KEY.`);
  if (!info.scopes.includes(needScope)) throw new BlossomError("SCOPE_REQUIRED", `Your key lacks ${needScope}.`);
  const r = await getJson(path, cfg.apiKey);
  if (r.status >= 400 || r.body?.ok === false) throw new BlossomError(r.body?.code ?? "HTTP_" + r.status, r.body?.error ?? `HTTP ${r.status}`, r.status);
  return r;
}

export { SPEND_SCOPES };
