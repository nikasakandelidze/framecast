// Call a single Demo Studio MCP tool from the command line (handy for debugging).
// usage: npx tsx scripts/mcp-call.ts <tool> '<json args>'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const [tool, args = "{}"] = process.argv.slice(2);
const c = new Client({ name: "cli", version: "1" });
await c.connect(new StreamableHTTPClientTransport(new URL(process.env.DEMO_STUDIO_URL ?? "http://localhost:4317/mcp")));
const r: any = await c.callTool({ name: tool, arguments: JSON.parse(args) });
for (const x of r.content) console.log(x.type === "text" ? x.text : `[${x.type} ${x.mimeType}]`);
await c.close();
