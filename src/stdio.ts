#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { configFromEnv } from "./config.js";
import { createServer } from "./tools.js";

const server = createServer(configFromEnv(process.env));
await server.connect(new StdioServerTransport());
console.error("blossom-mcp (read-only) on stdio");
