// Stdio bridge for MCP clients that only speak stdio (e.g. Claude Desktop).
// It forwards everything to the running Demo Studio server's HTTP MCP endpoint,
// so edits land in the same live project store the browser app watches.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const URL_ = process.env.DEMO_STUDIO_URL ?? "http://localhost:4317/mcp";

let client: Client | null = null;
async function upstream(): Promise<Client> {
  if (client) return client;
  const c = new Client({ name: "demo-studio-stdio-bridge", version: "1.0.0" });
  try {
    await c.connect(new StreamableHTTPClientTransport(new URL(URL_)));
  } catch {
    throw new Error(`Demo Studio isn't running at ${URL_}. Start it with "npm run dev" in the project folder.`);
  }
  client = c;
  return c;
}

const server = new Server(
  { name: "demo-studio", version: "1.0.0" },
  { capabilities: { tools: {} }, instructions: "Demo Studio video editor. Call list_projects first. Times are source seconds; zoom x/y are normalized 0-1." },
);

server.setRequestHandler(ListToolsRequestSchema, async () => (await upstream()).listTools());
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    return await (await upstream()).callTool(req.params);
  } catch (e: any) {
    client = null; // reconnect next time
    return { content: [{ type: "text", text: String(e?.message ?? e) }], isError: true };
  }
});

await server.connect(new StdioServerTransport());
