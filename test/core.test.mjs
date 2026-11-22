import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMemo, verifySealTx } from "../dist/seal.js";
import { configFromEnv } from "../dist/config.js";

const W = "954wdksZqnk9RQRJpgq564omv5aAiLfTG8Fqqb5y6AD9";
const MINT = "BDDdnX85YSmqDNHTyHjktmUd8ZzGLyXiWMAT1FLppump";
const SIG = "5HEqRCzaPP6gGYtitnKpuL4Kdp1hFrdZRVmEuBYyNPv4McSf4E1C9iYypM85wZC3J3xPyDKK1QDC8hPXeKCr1Au5";
const cfg = configFromEnv({ SOLANA_RPC_URL: "https://mock.invalid" });

function mockTx({ walletSigner, feePayer, memo, blockTime }) {
  const keys = feePayer === W
    ? [{ pubkey: W, signer: walletSigner }, { pubkey: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", signer: false }]
    : [{ pubkey: "Attacker1111111111111111111111111111111111", signer: true }, { pubkey: W, signer: walletSigner }, { pubkey: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", signer: false }];
  globalThis.fetch = async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {
    slot: 1, blockTime, meta: { err: null },
    transaction: { message: { accountKeys: keys, instructions: [{ programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", parsed: memo }] } },
  } }), { status: 200 });
}
const memo = (ts) => `BLSM1|${MINT}|SWJ|31160|${ts}|feed|2|0`;

test("parseMemo handles length prefix and symbols with spaces/pipes", () => {
  assert.equal(parseMemo(`[89] ${memo(1)}`).mint, MINT);
  assert.equal(parseMemo(`BLSM1|${MINT}|A B|C|5|10|f|3|1`).symbol, "A B|C");
  assert.equal(parseMemo("hello"), null);
});

test("a BLSM1 memo that merely REFERENCES the wallet (not signer) is rejected", async () => {
  mockTx({ walletSigner: false, feePayer: "attacker", memo: memo(1794607680768), blockTime: 1794607683 });
  const v = await verifySealTx(cfg, SIG, MINT);
  assert.equal(v.valid, false);
  assert.equal(v.checks.attestation_wallet_signed, false);
});

test("a backdated/forward-dated memo timestamp cannot override blockTime", async () => {
  mockTx({ walletSigner: true, feePayer: W, memo: memo(1794607680768 + 3600_000), blockTime: 1794607683 });
  const v = await verifySealTx(cfg, SIG, MINT);
  assert.equal(v.valid, false);
  assert.equal(v.checks.memo_time_not_after_block, false);
  assert.equal(v.sealedAtIso, new Date(1794607683 * 1000).toISOString());
});

test("genuine shape (wallet signer + fee payer) verifies; wrong mint is rejected", async () => {
  mockTx({ walletSigner: true, feePayer: W, memo: memo(1794607680768), blockTime: 1794607683 });
  assert.equal((await verifySealTx(cfg, SIG, MINT)).valid, true);
  assert.equal((await verifySealTx(cfg, SIG, "So11111111111111111111111111111111111111112")).valid, false);
});

import { checkKey } from "../dist/blossom.js";
test("keys with wallet:trade or send:preview are refused; read-only key accepted", async () => {
  const mk = (scopes) => { globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, data: { key: { keyId: "k", application: "a", scopes } } }), { status: 200 }); };
  mk(["signals:read", "wallet:trade", "send:preview"]);
  await assert.rejects(checkKey(configFromEnv({ BLOSSOM_API_KEY: "bsk_trade" })), /wallet:trade/);
  mk(["signals:read", "send:preview"]);
  await assert.rejects(checkKey(configFromEnv({ BLOSSOM_API_KEY: "bsk_preview" })), /send:preview/);
  mk(JSON.stringify(["signals:read", "recaps:read"]));
  assert.deepEqual((await checkKey(configFromEnv({ BLOSSOM_API_KEY: "bsk_ro" }))).scopes, ["signals:read", "recaps:read"]);
});
