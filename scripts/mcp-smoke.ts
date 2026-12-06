// Run a set of MCP tools against a real project in the running app (it edits the project; undo in the editor).
// usage: npm run mcp:smoke -- <project_id>
// Exits non-zero if any tool that should work returns an error.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const id = process.argv[2];
if (!id) {
  console.error("usage: npm run mcp:smoke -- <project_id>");
  process.exit(1);
}
const c = new Client({ name: "smoke", version: "1" });
await c.connect(new StreamableHTTPClientTransport(new URL(process.env.FRAMECAST_URL ?? "http://127.0.0.1:4317/mcp")));

type Content = { type: string; text?: string; data?: string; mimeType?: string };
let failures = 0;
const show = (content: Content[]) => content.map((x) => (x.type === "image" ? `[image ${x.data?.length ?? 0}b64]` : (x.text ?? "").replace(/\s+/g, " ").slice(0, 300))).join(" | ");
/** Call a tool and print a short result. `expectError` marks calls that are supposed to be rejected. */
async function run(label: string, name: string, args: Record<string, unknown>, expectError = false, max = 120) {
  const r = await c.callTool({ name, arguments: args });
  const failed = !!r.isError !== expectError;
  if (failed) failures++;
  console.log(`${failed ? "✗" : "✓"} ${label}: ${show(r.content as Content[]).slice(0, max)}`);
  return r;
}

const tools = await c.listTools();
console.log("tools:", tools.tools.map((t) => t.name).join(", "));
const proj = await run("get_project", "get_project", { project_id: id }, false, 60);
if (proj.isError) process.exit(1);
const info = JSON.parse(((proj.content as Content[])[0].text ?? "").replace(/^[^\n]*\n/, ""));
const D: number = info.sourceDuration;
if (!(D > 1)) {
  console.error(`Project ${id} is ${D}s long; use a recording of at least 1 s.`);
  process.exit(1);
}
// All times are fractions of the recording, so this works on short clips as well as long ones.
const at = (f: number) => +(D * f).toFixed(2);

await run("silences", "detect_silences", { project_id: id }, false, 300);
await run("scenes", "detect_scene_changes", { project_id: id });
await run("frames", "get_frames", { project_id: id, times: [at(0.2), at(0.7)] }, false, 300);
await run("storyboard", "get_storyboard", { project_id: id, count: 8 });
await run("zooms", "add_zooms", { project_id: id, zooms: [{ start: at(0.1), end: at(0.35), scale: 2, x: 0.25, y: 0.3 }, { start: at(0.4), end: at(0.65), scale: 1.6, x: 0.7, y: 0.6, to_x: 0.4, to_y: 0.5 }] });
await run("cuts", "add_cuts", { project_id: id, cuts: [{ start: at(0.36), end: at(0.39) }] });
await run("layout", "set_layout_segments", { project_id: id, segments: [{ start: 0, end: at(0.1), mode: "camera" }, { start: at(0.75), end: at(0.95), mode: "split" }] });
await run("text", "add_texts", { project_id: id, texts: [{ start: at(0.02), end: at(0.12), text: "Framecast", subtitle: "Product walkthrough", style: "title" }, { start: at(0.76), end: at(0.92), text: "Ada Lovelace", subtitle: "Founder", style: "lower-third" }] });
await run("style", "set_style", { project_id: id, background_preset: "midnight", radius: 24 });
await run("bad zoom id (expected error)", "update_zoom", { project_id: id, zoom_id: "nope", scale: 2 }, true);

const p = await c.callTool({ name: "get_project", arguments: { project_id: id } });
const j = JSON.parse(((p.content as Content[])[0].text ?? "").replace(/^[^\n]*\n/, ""));
console.log("summary:", j.sourceDuration, j.outputDuration, JSON.stringify(j.keptSegments), "zooms", j.edit.zooms.length);
await c.close();
if (failures) console.error(`\n${failures} call(s) didn't behave as expected`);
process.exit(failures ? 1 : 0);
