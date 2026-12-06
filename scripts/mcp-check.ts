// End-to-end check of the MCP setup, used in CI (`npm run test:mcp`). It needs no recordings:
// 1. starts the server on a spare port with an empty temporary data folder,
// 2. lists tools and calls one over Streamable HTTP,
// 3. runs every editing tool against a fresh project, including input validation,
// 4. if ffmpeg is installed, uploads a generated test recording and runs the tools that look at media,
// 5. checks the Host / Origin protection,
// 6. does the same through the stdio bridge, with the server up and then down.
import { spawn, spawnSync } from "node:child_process";
import { request } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TSX = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const PORT = 43000 + Math.floor(Math.random() * 1000);
const URL_ = `http://127.0.0.1:${PORT}/mcp`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "framecast-check-"));

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};
const text = (r: any) => (r.content?.[0]?.text as string) ?? "";
/** The JSON payload tools print after their first line. */
const payload = (r: any) => JSON.parse(text(r).replace(/^[^\n]*\n/, ""));
const API = `http://127.0.0.1:${PORT}/api`;
const postJson = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);

const server = spawn(process.execPath, [TSX, path.join(ROOT, "server", "index.ts")], {
  env: { ...process.env, API_PORT: String(PORT), DATA_DIR: path.join(tmp, "projects") },
  stdio: ["ignore", "pipe", "inherit"],
});
server.stdout!.resume();

try {
  // wait for the server
  let up = false;
  for (let i = 0; i < 100 && !up; i++) {
    up = await fetch(`http://127.0.0.1:${PORT}/api/info`).then((r) => r.ok, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 150));
  }
  check("server starts", up);

  // HTTP
  const http = new Client({ name: "check", version: "1" });
  await http.connect(new StreamableHTTPClientTransport(new URL(URL_)));
  const tools = (await http.listTools()).tools;
  check("HTTP: lists tools", tools.length >= 20, `${tools.length} tools`);
  check("HTTP: instructions sent", /Framecast/.test(http.getInstructions() ?? ""));
  const list = await http.callTool({ name: "list_projects", arguments: {} });
  check("HTTP: list_projects works", !list.isError, text(list).split("\n")[0]);
  const bad = await http.callTool({ name: "get_project", arguments: { project_id: "does-not-exist" } });
  check("HTTP: errors are reported, not thrown", !!bad.isError);

  // editing tools, on a project with no media (like one still uploading)
  const call = (name: string, args: Record<string, unknown>) => http.callTool({ name, arguments: args });
  const proj = await postJson(`${API}/projects`, { name: "MCP check", hasScreen: true, audioIn: "screen" });
  const pid = proj.id as string;
  check("get_project by name", !(await call("get_project", { project_id: "MCP check" })).isError);
  const zr = await call("add_zooms", { project_id: pid, zooms: [{ start: 1, end: 3, x: 0.3, y: 0.4, to_x: 0.6, to_y: 0.5 }] });
  const zid = !zr.isError && payload(zr)[0]?.id;
  check("add_zooms", !!zid, text(zr).split("\n")[0]);
  check("add_zooms rejects x > 1", !!(await call("add_zooms", { project_id: pid, zooms: [{ start: 1, end: 3, x: 1.5, y: 0.4 }] })).isError);
  check("add_zooms rejects end before start", !!(await call("add_zooms", { project_id: pid, zooms: [{ start: 3, end: 1, x: 0.5, y: 0.5 }] })).isError);
  const uz = await call("update_zoom", { project_id: pid, zoom_id: zid, scale: 2.2, to_x: null });
  check("update_zoom", !uz.isError && payload(uz).scale === 2.2 && payload(uz).toX === undefined);
  check("update_zoom rejects unknown id", !!(await call("update_zoom", { project_id: pid, zoom_id: "nope", scale: 2 })).isError);
  check("update_zoom rejects a reversed range", !!(await call("update_zoom", { project_id: pid, zoom_id: zid, start: 4, end: 2 })).isError);
  const cr = await call("add_cuts", { project_id: pid, cuts: [{ start: 2, end: 2.5 }, { start: 2.4, end: 2.8 }] });
  check("add_cuts merges overlaps", !cr.isError && payload(cr).length === 1, text(cr).split("\n")[0]);
  check("set_trim", !(await call("set_trim", { project_id: pid, start: 0.2, end: 5.8 })).isError);
  check("set_trim rejects end before start", !!(await call("set_trim", { project_id: pid, start: 5, end: 1 })).isError);
  check("set_style", !(await call("set_style", { project_id: pid, background_preset: "ocean", padding: 0.1, aspect: "9:16" })).isError);
  check("set_style rejects unknown preset", !!(await call("set_style", { project_id: pid, background_preset: "nope" })).isError);
  check("set_camera", !(await call("set_camera", { project_id: pid, shape: "rounded", position: "top-left" })).isError);
  const lr = await call("set_layout_segments", { project_id: pid, segments: [{ start: 0, end: 1, mode: "camera" }], default_mode: "screen" });
  check("set_layout_segments", !lr.isError);
  const tr = await call("add_texts", { project_id: pid, texts: [{ start: 0.2, end: 1.5, text: "Hello", style: "title" }] });
  check("add_texts", !tr.isError);
  const nr = await call("add_notes", { project_id: pid, notes: [{ time: 2, text: "Check this" }] });
  const nid = !nr.isError && payload(nr)[0]?.id;
  check("add_notes", !!nid);
  const un = await call("update_note", { project_id: pid, note_id: nid, done: true });
  check("update_note", !un.isError && payload(un).done === true);
  check("set_audio", !(await call("set_audio", { project_id: pid, enhance: false, music: true, music_level: -30 })).isError);
  check("set_crop", !(await call("set_crop", { project_id: pid, x: 0.1, y: 0.1, w: 0.8, h: 0.8 })).isError);
  check("set_crop rejects partial input", !!(await call("set_crop", { project_id: pid, x: 0.1 })).isError);
  check("set_crop rejects a crop outside the frame", !!(await call("set_crop", { project_id: pid, x: 0.6, y: 0, w: 0.5, h: 0.5 })).isError);
  check("list_background_images", !(await call("list_background_images", {})).isError);
  check("remove_items", !(await call("remove_items", { project_id: pid, ids: [payload(tr)[0].id] })).isError);
  check("remove_items rejects unknown ids", !!(await call("remove_items", { project_id: pid, ids: ["nope"] })).isError);
  check("clear", !(await call("clear", { project_id: pid, kinds: ["layouts"] })).isError);
  check("undo", !(await call("undo", { project_id: pid })).isError);
  check("redo", !(await call("redo", { project_id: pid })).isError);
  check("redo with nothing to redo is an error", !!(await call("redo", { project_id: pid })).isError);
  const edited = payload(await call("get_project", { project_id: pid })).edit;
  check("edits persisted", edited.zooms.length === 1 && edited.cuts.length === 1 && edited.texts.length === 0 && edited.layouts.length === 0 && edited.style.aspect === "9:16");
  check("import_video rejects other file types", /\.mp4/.test(text(await call("import_video", { path: path.join(ROOT, "package.json") }))));
  check("import_video rejects a missing file", /No file at/.test(text(await call("import_video", { path: path.join(tmp, "nope.mp4") }))));
  check("media tools explain missing media", /not uploaded/.test(text(await call("get_frames", { project_id: pid, times: [1] }))));
  const ex = await call("export_video", { project_id: pid });
  check("export_video without an open editor fails clearly", !!ex.isError && /isn't open/.test(text(ex)));

  // tools that look at the recording (need ffmpeg)
  const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
  if (!hasFfmpeg) console.log("- skipping media tools: ffmpeg/ffprobe not installed");
  else {
    const video = path.join(tmp, "test.webm");
    // 2 s of test pattern + 2 s of colour bars; a tone, then 2 s of silence
    const gen = spawnSync("ffmpeg", [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15:duration=2",
      "-f", "lavfi", "-i", "smptebars=size=320x240:rate=15:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v];[2:a]apad=whole_dur=4[a]",
      "-map", "[v]", "-map", "[a]", "-t", "4", "-pix_fmt", "yuv420p", "-c:v", "libvpx", "-c:a", "libopus", video,
    ]);
    check("generate a test recording", gen.status === 0, gen.stderr?.toString().slice(-200));
    const mp = await postJson(`${API}/projects`, { name: "MCP media check", hasScreen: true, audioIn: "screen" });
    await fetch(`${API}/projects/${mp.id}/media/screen`, { method: "PUT", body: fs.readFileSync(video) });
    const fin = await postJson(`${API}/projects/${mp.id}/finalize`, {});
    check("upload + finalize", fin.ready === true && fin.duration > 3, `duration ${fin.duration}`);
    const fr = await call("get_frames", { project_id: mp.id, times: [0.5, 99] });
    check("get_frames (incl. a time past the end)", !fr.isError && (fr.content as any[]).filter((c) => c.type === "image").length === 2, text(fr).slice(0, 80));
    const sb = await call("get_storyboard", { project_id: mp.id, count: 4 });
    check("get_storyboard", !sb.isError && (sb.content as any[]).some((c) => c.type === "image"));
    const sc = await call("detect_scene_changes", { project_id: mp.id });
    check("detect_scene_changes", !sc.isError && payload(sc).some((t: number) => Math.abs(t - 2) < 0.2), text(sc).replace(/\s+/g, " "));
    const si = await call("detect_silences", { project_id: mp.id, min_duration: 0.5 });
    check("detect_silences", !si.isError && payload(si).some((r: any) => Math.abs(r.start - 2) < 0.2), text(si).replace(/\s+/g, " "));
    // An MP4 (MPEG-4 Part 2 + AAC, which every ffmpeg build can write) forces the re-encode path.
    const mp4 = path.join(tmp, "generated clip.mp4");
    const gen4 = spawnSync("ffmpeg", [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15:duration=3",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-pix_fmt", "yuv420p", "-c:v", "mpeg4", "-c:a", "aac", "-shortest", mp4,
    ]);
    check("generate a test MP4", gen4.status === 0, gen4.stderr?.toString().slice(-200));
    const iv = await call("import_video", { path: mp4 });
    const ivp = iv.isError ? null : payload(iv);
    check("import_video (MP4, re-encoded)", !!ivp && ivp.name === "generated clip" && ivp.duration > 2.5 && ivp.hasAudio === true, text(iv).split("\n")[0]);
    if (ivp) check("imported video works with get_frames", !(await call("get_frames", { project_id: ivp.id, times: [1] })).isError);
    const rest = await fetch(`${API}/import?name=rest&ext=.mp4`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: fs.readFileSync(mp4) }).then((r) => r.json() as Promise<any>);
    check("REST import", rest.ready === true && rest.screenSize?.w === 320, rest.error ?? "");
    const restBad = await fetch(`${API}/import?name=bad&ext=.mp4`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: "not a video" });
    const projectsAfter = (await fetch(`${API}/projects`).then((r) => r.json())) as any[];
    check("REST import rejects a broken file and cleans up", restBad.status === 400 && !projectsAfter.some((p) => p.name === "bad"));
    check("add_cuts rejects a range past the end", !!(await call("add_cuts", { project_id: mp.id, cuts: [{ start: 9, end: 12 }] })).isError);
  }
  await http.close();

  // protection
  // fetch() won't let us set Host, so use node:http
  const evilHost = await new Promise<number>((resolve, reject) =>
    request({ host: "127.0.0.1", port: PORT, path: "/api/info", headers: { Host: "evil.example" } }, (r) => {
      r.resume();
      resolve(r.statusCode ?? 0);
    })
      .on("error", reject)
      .end(),
  );
  check("rejects foreign Host header", evilHost === 403);
  const evilOrigin = await fetch(URL_, { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" });
  check("rejects foreign Origin", evilOrigin.status === 403);
  const localOrigin = await fetch(`http://127.0.0.1:${PORT}/api/info`, { headers: { Origin: "http://localhost:5173" } });
  check("allows the local web app's Origin", localOrigin.ok);

  // stdio bridge, launched like Claude Desktop does: absolute paths, unrelated cwd, minimal PATH
  const viaStdio = async (url: string) => {
    const c = new Client({ name: "check-stdio", version: "1" });
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [TSX, path.join(ROOT, "server", "mcp-stdio.ts")],
        cwd: os.tmpdir(),
        env: { PATH: "/usr/bin:/bin", FRAMECAST_URL: url, DATA_DIR: path.join(tmp, "projects") },
        stderr: "inherit",
      }),
    );
    const n = (await c.listTools()).tools.length;
    const r = await c.callTool({ name: "list_projects", arguments: {} });
    await c.close();
    return { n, r };
  };
  const live = await viaStdio(URL_);
  check("stdio: lists tools", live.n === tools.length, `${live.n} tools`);
  check("stdio: forwards calls", !live.r.isError);
  const down = await viaStdio("http://127.0.0.1:1/mcp");
  check("stdio: lists tools while the app is down", down.n === tools.length);
  check("stdio: clear error while the app is down", !!down.r.isError && /isn't running/.test(text(down.r)));
} catch (e) {
  check("unexpected error", false, String(e));
} finally {
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll MCP checks passed");
process.exit(failures ? 1 : 0);
