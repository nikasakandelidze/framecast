// Stdio bridge for MCP clients that only speak stdio (e.g. Claude Desktop).
// It forwards tool calls to the running Framecast server's HTTP MCP endpoint, so edits land in
// the same live project store the browser app watches.
//
// The tool list is served locally from the same definitions the server uses, so the client sees
// every tool even when it starts before Framecast does; calls then fail with a clear message
// until the server is up.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { buildMcpServer, INSTRUCTIONS } from "./tools.js";

const URL_ = process.env.FRAMECAST_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 4317}/mcp`;
const NOT_RUNNING = `Framecast isn't running at ${URL_}. Start it with "npm run dev" in the Framecast folder, then try again.`;

let upstreamClient: Client | null = null;
async function upstream(): Promise<Client> {
  if (upstreamClient) return upstreamClient;
  const c = new Client({ name: "framecast-stdio-bridge", version: "0.1.0" });
  try {
    await c.connect(new StreamableHTTPClientTransport(new URL(URL_)));
  } catch {
    throw new Error(NOT_RUNNING);
  }
  upstreamClient = c;
  return c;
}

// Local copy of the tool definitions (never used to execute anything).
async function localTools() {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const local = buildMcpServer({ requestExport: async () => ({ ok: false, message: NOT_RUNNING }) });
  await local.connect(a);
  const c = new Client({ name: "framecast-local-schema", version: "0.1.0" });
  await c.connect(b);
  const tools = await c.listTools();
  await c.close();
  return tools;
}

const server = new Server({ name: "framecast", version: "0.1.0" }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });

server.setRequestHandler(ListToolsRequestSchema, async () => {
  try {
    return await (await upstream()).listTools();
  } catch {
    upstreamClient = null;
    return localTools();
  }
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    // Long recordings can take minutes to analyse (scene detection, storyboard); don't give up at the SDK's 60 s default.
    return await (await upstream()).callTool(req.params, undefined, { timeout: 15 * 60_000 });
  } catch (e: any) {
    upstreamClient = null; // reconnect next time (the server may have restarted)
    const msg = String(e?.message ?? e);
    return { content: [{ type: "text", text: /fetch failed|ECONNREFUSED/i.test(msg) ? NOT_RUNNING : msg }], isError: true };
  }
});

await server.connect(new StdioServerTransport());
