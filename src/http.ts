import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { configFromEnv } from "./config.js";
import { createServer, VERSION } from "./tools.js";

/**
 * Stateless Streamable HTTP handler (Web-standard Request/Response): runs in Node and in a Cloudflare Worker.
 * Each user brings THEIR OWN key in `Authorization: Bearer bsk_...`; it is used for that request only and never stored.
 * The server never falls back to an operator key in HTTP mode.
 */
export async function handleRequest(req: Request, env: Record<string, string | undefined>): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/" || url.pathname === "/health") {
    return Response.json({ ok: true, name: "blossom-mcp", version: VERSION, mode: "read-only", mcp: "/mcp" });
  }
  if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });
  if (url.searchParams.has("key") || url.searchParams.has("api_key")) {
    return Response.json({ ok: false, code: "CREDENTIAL_IN_URL", error: "Send the key in the Authorization header, never in the URL." }, { status: 400 });
  }
  const auth = req.headers.get("authorization") ?? "";
  const key = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
  const cfg = configFromEnv({ ...env, BLOSSOM_API_KEY: undefined }, key);
  const server = createServer(cfg);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}
