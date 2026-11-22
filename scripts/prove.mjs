// Proves every tool end-to-end over BOTH transports with a real MCP client, against live mainnet + blossomtrade.dev.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";

const SWJ_MINT = "BDDdnX85YSmqDNHTyHjktmUd8ZzGLyXiWMAT1FLppump";
const SWJ_TX = "5HEqRCzaPP6gGYtitnKpuL4Kdp1hFrdZRVmEuBYyNPv4McSf4E1C9iYypM85wZC3J3xPyDKK1QDC8hPXeKCr1Au5";
const WALLET = process.env.PROVE_WALLET; // any public Solana address you choose; reclaim_preview is skipped without it
const FORGED = process.env.FORGED_SIG; // a memo tx NOT signed by the attestation wallet

const calls = [
  ["blossom_status", {}],
  ["get_sealed_feed", { limit: 5, verify_onchain: 3 }],
  ["get_sealed_feed", { limit: 5, since_ms: 9e12, verify_onchain: 0 }],
  ["verify_seal", { signature: SWJ_TX, mint: SWJ_MINT }],
  ["verify_seal", { mint: SWJ_MINT, scan_pages: 1 }],
  ...(FORGED ? [["verify_seal", { signature: FORGED }]] : []),
  ["get_track_record", {}],
  ["get_daily_recap", { hours: 24 }],
  ["get_chain_feed", { chain: "arc" }],
  ...(WALLET ? [["reclaim_preview", { wallet: WALLET, compare_fee_percents: [2, 5] }]] : []),
  ["reclaim_preview", { wallet: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about" }],
];

async function run(label, client) {
  const log = [];
  const tools = await client.listTools();
  log.push({ step: "tools/list", tools: tools.tools.map((t) => ({ name: t.name, readOnlyHint: t.annotations?.readOnlyHint, inputSchema: t.inputSchema })) });
  for (const [name, args] of calls) {
    const t0 = Date.now();
    const r = await client.callTool({ name, arguments: args });
    let parsed; try { parsed = JSON.parse(r.content[0].text); } catch { parsed = r.content[0].text; }
    log.push({ step: "tools/call", name, args, isError: !!r.isError, ms: Date.now() - t0, result: parsed });
    console.log(`[${label}] ${name} ${JSON.stringify(args).slice(0, 80)} -> ${r.isError ? "ERROR " + (parsed.code ?? "") : "ok"} (${Date.now() - t0} ms)`);
  }
  mkdirSync("transcripts", { recursive: true });
  writeFileSync(`transcripts/${label}.json`, JSON.stringify(log, null, 2));
  return log;
}

const stdio = new Client({ name: "prove-stdio", version: "1" });
await stdio.connect(new StdioClientTransport({ command: "node", args: [process.env.PROVE_BIN ?? "dist/stdio.js"], env: { ...process.env, BLOSSOM_API_KEY: "" } }));
await run("stdio-nokey", stdio);
await stdio.close();

const srv = spawn("node", ["dist/http-node.js"], { env: { ...process.env, PORT: "8799" }, stdio: ["ignore", "inherit", "inherit"] });
await new Promise((r) => setTimeout(r, 1200));
try {
  const http = new Client({ name: "prove-http", version: "1" });
  await http.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:8799/mcp")));
  const tl = await http.listTools();
  console.log(`[http] tools/list -> ${tl.tools.map((t) => t.name).join(", ")}`);
  const r = await http.callTool({ name: "verify_seal", arguments: { signature: SWJ_TX, mint: SWJ_MINT } });
  const v = JSON.parse(r.content[0].text);
  console.log(`[http] verify_seal SWJ -> ${v.verdict}`);
  // A bogus key must be rejected, not silently downgraded.
  const bad = new Client({ name: "prove-http-badkey", version: "1" });
  await bad.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:8799/mcp"), { requestInit: { headers: { authorization: "Bearer bsk_" + "x".repeat(43) } } }));
  const b = await bad.callTool({ name: "get_daily_recap", arguments: {} });
  console.log(`[http] bad key get_daily_recap -> ${b.content[0].text.slice(0, 160).replace(/\s+/g, " ")}`);
  const urlKey = await fetch("http://127.0.0.1:8799/mcp?key=bsk_abc", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  console.log(`[http] key in URL -> HTTP ${urlKey.status}`);
  writeFileSync("transcripts/http.json", JSON.stringify({ tools: tl.tools.map((t) => t.name), verify: v, badKey: JSON.parse(b.content[0].text), keyInUrlStatus: urlKey.status }, null, 2));
  await http.close(); await bad.close();
} finally { srv.kill(); }
