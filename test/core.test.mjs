import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseMemo, verifySealByMint, verifySealTx } from "../dist/seal.js";
import { configFromEnv } from "../dist/config.js";
import { rpc } from "../dist/rpc.js";
import { createServer } from "../dist/tools.js";

const W = "954wdksZqnk9RQRJpgq564omv5aAiLfTG8Fqqb5y6AD9";
const MINT = "BDDdnX85YSmqDNHTyHjktmUd8ZzGLyXiWMAT1FLppump";
const SIG = "5HEqRCzaPP6gGYtitnKpuL4Kdp1hFrdZRVmEuBYyNPv4McSf4E1C9iYypM85wZC3J3xPyDKK1QDC8hPXeKCr1Au5";
const cfg = configFromEnv({ SOLANA_RPC_URL: "https://mock.invalid" });
const fallbackCfg = { ...cfg, rpcUrls: ["https://rpc-one.invalid", "https://rpc-two.invalid"] };
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const rpcResponse = (result) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));

function mockTx({ walletSigner, feePayer, memo, blockTime }) {
  const keys = feePayer === W
    ? [{ pubkey: W, signer: walletSigner }, { pubkey: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", signer: false }]
    : [{ pubkey: "Attacker1111111111111111111111111111111111", signer: true }, { pubkey: W, signer: walletSigner }, { pubkey: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", signer: false }];
  const receipt = {
    slot: 1, blockTime, meta: { err: null },
    transaction: { message: { accountKeys: keys, instructions: [{ programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", parsed: memo }] } },
  };
  globalThis.fetch = async (url) => rpcResponse(url === fallbackCfg.rpcUrls[0] ? null : receipt);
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

test("a pruned transaction falls back to the RPC with the finalized receipt", async () => {
  mockTx({ walletSigner: true, feePayer: W, memo: memo(1794607680768), blockTime: 1794607683 });
  const v = await verifySealTx(fallbackCfg, SIG, MINT);
  assert.equal(v.valid, true);
  assert.equal(v.sources.rpcHost, "rpc-two.invalid");
  assert.deepEqual(v.sources.rpcHostsTried, ["rpc-one.invalid", "rpc-two.invalid"]);
});

test("fallback still rejects an attacker paying for a memo that references the wallet", async () => {
  mockTx({ walletSigner: false, feePayer: "attacker", memo: memo(1794607680768), blockTime: 1794607683 });
  const v = await verifySealTx(fallbackCfg, SIG, MINT);
  assert.equal(v.sources.rpcHost, "rpc-two.invalid");
  assert.equal(v.checks.found_finalized, true);
  assert.equal(v.valid, false);
  assert.equal(v.checks.attestation_wallet_signed, false);
  assert.equal(v.checks.attestation_wallet_is_fee_payer, false);
});

for (const failure of ["null", "network error"]) {
  test(`receipt unavailable when all RPCs return ${failure}`, async () => {
    const urls = fallbackCfg.rpcUrls.map((url) => url + "/private-path?key=private-key");
    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(url);
      if (failure === "network error") throw new Error(`Could not reach ${url}`);
      return rpcResponse(null);
    };
    const v = await verifySealTx({ ...cfg, rpcUrls: urls }, SIG, MINT, { backoffMs: 0 });
    assert.deepEqual(calls, failure === "null" ? urls : [...urls, ...urls, ...urls]);
    assert.equal(v.valid, false);
    assert.equal(v.checks.found_finalized, false);
    assert.equal(v.sources.rpcHost, null);
    assert.deepEqual(v.sources.rpcHostsTried, ["rpc-one.invalid", "rpc-two.invalid"]);
    assert.match(v.problems.join(" "), /receipt unavailable/i);
    assert.doesNotMatch(JSON.stringify(v), /invalid seal|private-path|private-key/i);
  });
}

test("other RPC methods still return the first null result", async () => {
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(url); return rpcResponse(null); };
  assert.equal(await rpc(fallbackCfg, "getBlockTime", [1]), null);
  assert.deepEqual(calls, [fallbackCfg.rpcUrls[0]]);
});

test("verify_seal distinguishes unavailable receipts in the MCP verdict", async (t) => {
  globalThis.fetch = async () => rpcResponse(null);
  const server = createServer(fallbackCfg);
  const client = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const result = await client.callTool({ name: "verify_seal", arguments: { signature: SIG } });
  const v = JSON.parse(result.content[0].text);
  assert.equal(v.verdict, "NOT_VERIFIED");
  assert.equal(v.verdictReason, "RECEIPT_UNAVAILABLE");

  mockTx({ walletSigner: false, feePayer: "attacker", memo: memo(1794607680768), blockTime: 1794607683 });
  const rejected = await client.callTool({ name: "verify_seal", arguments: { signature: SIG } });
  const badSigner = JSON.parse(rejected.content[0].text);
  assert.equal(badSigner.verdict, "NOT_VERIFIED");
  assert.equal(badSigner.verdictReason, undefined);
  assert.equal(badSigner.checks.attestation_wallet_signed, false);
});

test("mint lookup reports unavailable receipts when RPC history fails", async () => {
  globalThis.fetch = async (url) => {
    if (!cfg.rpcUrls.includes(url)) return new Response("");
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32011, message: "History disabled" } }));
  };
  const v = await verifySealByMint(cfg, MINT);
  assert.equal(v.verdict, "NOT_VERIFIED");
  assert.equal(v.verdictReason, "RECEIPT_UNAVAILABLE");
  assert.equal(v.canonicalSeal, null);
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
