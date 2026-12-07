// End-to-end check of the MCP setup, used in CI (`npm run test:mcp`). It needs no recordings:
// 1. starts the server on a spare port with an empty temporary data folder,
// 2. lists tools and calls one over Streamable HTTP,
// 3. runs every editing tool against a fresh project and reads the state back, including input validation
//    (a rejected call must say what's wrong and leave the project untouched),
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
const API = `http://127.0.0.1:${PORT}/api`;
const EXPECTED_TOOLS = 25;
// A hung server or ffmpeg call must fail CI, not stall it until the job's own (much longer) timeout.
const TIMEOUT_MS = 180_000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "framecast-check-"));
const UPLOADS = path.join(tmp, "uploads");

let failures = 0;
let total = 0;
const check = (name: string, ok: boolean, detail = "") => {
  total++;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
};

const server = spawn(process.execPath, [TSX, path.join(ROOT, "server", "index.ts")], {
  env: { ...process.env, API_PORT: String(PORT), DATA_DIR: path.join(tmp, "projects"), ASSETS_DIR: UPLOADS },
  stdio: ["ignore", "pipe", "inherit"],
});
server.stdout!.resume();

let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
function bail(reason: string, code = 1): never {
  check(reason, false);
  cleanup();
  console.log(`\n${failures} of ${total} check(s) failed`);
  process.exit(code);
}
const timer = setTimeout(() => bail(`finished within ${TIMEOUT_MS / 1000}s`), TIMEOUT_MS);
process.on("SIGINT", () => bail("not interrupted", 130));
process.on("SIGTERM", () => bail("not terminated", 143));

type Result = Awaited<ReturnType<Client["callTool"]>>;
const text = (r: Result) => ((r.content as { text?: string }[])?.[0]?.text as string) ?? "";
const firstLine = (r: Result) => text(r).split("\n")[0];
/** The JSON payload tools print after their first line. */
const payload = (r: Result) => JSON.parse(text(r).replace(/^[^\n]*\n/, ""));
const postJson = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);
/** JSON with sorted keys, so state comparisons don't depend on property order. */
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const uploadsCount = () => (fs.existsSync(UPLOADS) ? fs.readdirSync(UPLOADS).length : 0);
// A 1x1 PNG, so the local-image import is tested without depending on ffmpeg.
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

try {
  // wait for the server; there's no point continuing without it
  let up = false;
  let exited = false;
  server.once("exit", () => (exited = true));
  for (let i = 0; i < 100 && !up && !exited; i++) {
    up = await fetch(`${API}/info`).then((r) => r.ok, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 150));
  }
  if (!up) bail(exited ? "server starts (it exited early)" : "server starts (no answer on /api/info)");
  check("server starts", true);

  // HTTP
  const http = new Client({ name: "check", version: "1" });
  await http.connect(new StreamableHTTPClientTransport(new URL(URL_)));
  const tools = (await http.listTools()).tools;
  check(`HTTP: lists ${EXPECTED_TOOLS} tools`, tools.length === EXPECTED_TOOLS, `${tools.length} tools`);
  check("HTTP: instructions sent", /Framecast/.test(http.getInstructions() ?? ""));
  const list = await http.callTool({ name: "list_projects", arguments: {} });
  check("HTTP: list_projects works", !list.isError, firstLine(list));
  const bad = await http.callTool({ name: "get_project", arguments: { project_id: "does-not-exist" } });
  check("HTTP: errors are reported, not thrown", !!bad.isError);

  const call = (name: string, args: Record<string, unknown>) => http.callTool({ name, arguments: args });
  const getEdit = async (id: string) => payload(await call("get_project", { project_id: id })).edit;
  /** A rejected call must explain itself and change nothing. */
  const rejects = async (name: string, tool: string, args: Record<string, unknown>, re: RegExp, stateOf?: string) => {
    const before = stateOf ? canon(await getEdit(stateOf)) : "";
    const r = await call(tool, args);
    const after = stateOf ? canon(await getEdit(stateOf)) : "";
    check(name, !!r.isError && re.test(text(r)) && before === after, r.isError ? (re.test(text(r)) ? (before === after ? "" : "state changed") : text(r).slice(0, 160)) : "no error");
  };

  // editing tools, on a project with no media (like one still uploading)
  const proj = await postJson(`${API}/projects`, { name: "MCP check", hasScreen: true, audioIn: "screen" });
  const pid = proj.id as string;
  check("get_project by name", payload(await call("get_project", { project_id: "MCP check" })).id === pid);

  // zooms
  const zr = await call("add_zooms", { project_id: pid, zooms: [{ start: 1, end: 3, x: 0.3, y: 0.4, to_x: 0.6, to_y: 0.5 }] });
  const zAdded = zr.isError ? [] : payload(zr);
  const zid: string = zAdded[0]?.id;
  let e = await getEdit(pid);
  check("add_zooms returns only the new zoom", zAdded.length === 1 && firstLine(zr).includes(zid), firstLine(zr));
  const z0 = e.zooms.find((z: any) => z.id === zid);
  check("add_zooms stored it", e.zooms.length === 1 && z0?.x === 0.3 && z0?.toX === 0.6 && z0?.scale === 1.8 && z0?.easing === "smooth");
  const zr2 = await call("add_zooms", { project_id: pid, zooms: [{ start: 4, end: 5, x: 0.5, y: 0.5 }, { start: 6, end: 7, x: 0.2, y: 0.2, scale: 2 }] });
  const z2 = zr2.isError ? [] : payload(zr2);
  check("add_zooms batch returns just the batch", z2.length === 2 && !z2.some((z: any) => z.id === zid) && z2.every((z: any) => firstLine(zr2).includes(z.id)), firstLine(zr2));
  check("add_zooms batch stored", (await getEdit(pid)).zooms.length === 3);
  await rejects("add_zooms rejects x > 1", "add_zooms", { project_id: pid, zooms: [{ start: 1, end: 3, x: 1.5, y: 0.4 }] }, /less than or equal to 1|too[ _]big/i, pid);
  await rejects("add_zooms rejects end before start", "add_zooms", { project_id: pid, zooms: [{ start: 3, end: 1, x: 0.5, y: 0.5 }] }, /end \(1s\) must be at least 0\.05s after start/, pid);
  await rejects(
    "add_zooms batch with one bad item adds nothing",
    "add_zooms",
    { project_id: pid, zooms: [{ start: 8, end: 9, x: 0.5, y: 0.5 }, { start: 9, end: 9, x: 0.5, y: 0.5 }] },
    /must be at least 0\.05s after start/,
    pid,
  );
  await rejects("add_zooms rejects scale 5", "add_zooms", { project_id: pid, zooms: [{ start: 1, end: 3, x: 0.5, y: 0.5, scale: 5 }] }, /less than or equal to 4|too[ _]big/i, pid);
  const uz = await call("update_zoom", { project_id: pid, zoom_id: zid, scale: 2.2, to_x: null });
  e = await getEdit(pid);
  const zu = e.zooms.find((z: any) => z.id === zid);
  check("update_zoom", !uz.isError && payload(uz).scale === 2.2 && payload(uz).toX === undefined && zu?.scale === 2.2 && zu?.toX === undefined && zu?.x === 0.3, firstLine(uz));
  await rejects("update_zoom rejects unknown id", "update_zoom", { project_id: pid, zoom_id: "nope", scale: 2 }, /No zoom nope.*get_project/, pid);
  await rejects("update_zoom rejects a reversed range", "update_zoom", { project_id: pid, zoom_id: zid, start: 4, end: 2 }, /end \(2s\) must be at least/, pid);
  check("remove_items (zooms)", !(await call("remove_items", { project_id: pid, ids: z2.map((z: any) => z.id) })).isError && (await getEdit(pid)).zooms.length === 1);

  // cuts
  const cr = await call("add_cuts", { project_id: pid, cuts: [{ start: 2, end: 2.5 }, { start: 2.4, end: 2.8 }] });
  const cp = cr.isError ? null : payload(cr);
  e = await getEdit(pid);
  check("add_cuts merges overlaps", !!cp && cp.added.length === 1 && cp.cuts.length === 1 && e.cuts.length === 1 && e.cuts[0].id === cp.added[0] && e.cuts[0].start === 2 && e.cuts[0].end === 2.8, firstLine(cr));
  const cr2 = await call("add_cuts", { project_id: pid, cuts: [{ start: 2.7, end: 3.2 }] });
  const cp2 = cr2.isError ? null : payload(cr2);
  e = await getEdit(pid);
  check("add_cuts reports a merge into an existing cut", !!cp2 && cp2.added.length === 0 && cp2.merged[0] === cp?.added[0] && e.cuts.length === 1 && e.cuts[0].end === 3.2, firstLine(cr2));
  await rejects("add_cuts batch with one bad range adds nothing", "add_cuts", { project_id: pid, cuts: [{ start: 5, end: 6 }, { start: 7, end: 6 }] }, /Cut: end \(6s\) must be at least/, pid);

  // trim
  const st = await call("set_trim", { project_id: pid, start: 0.2, end: 5.8 });
  e = await getEdit(pid);
  check("set_trim", !st.isError && e.trim.start === 0.2 && e.trim.end === 5.8, firstLine(st));
  await rejects("set_trim rejects end before start", "set_trim", { project_id: pid, start: 5, end: 1 }, /Trim: end \(1s\) must be at least 0\.1s after start/, pid);
  await rejects("set_trim rejects a range under 0.1s", "set_trim", { project_id: pid, start: 1, end: 1.07 }, /at least 0\.1s/, pid);

  // style
  const ss = await call("set_style", { project_id: pid, background_preset: "ocean", padding: 0.1, aspect: "9:16" });
  e = await getEdit(pid);
  check("set_style preset", !ss.isError && e.style.background.preset === "ocean" && e.style.background.colors.length === 3 && e.style.padding === 0.1 && e.style.aspect === "9:16");
  await rejects("set_style rejects unknown preset", "set_style", { project_id: pid, background_preset: "nope" }, /background_preset|Invalid enum/i, pid);
  await rejects("set_style rejects a non-hex color", "set_style", { project_id: pid, background_colors: ["red"] }, /hex color/, pid);
  await rejects("set_style rejects 4 colors", "set_style", { project_id: pid, background_colors: ["#000", "#111", "#222", "#333"] }, /at most 3|too[ _]big/i, pid);
  const sc = await call("set_style", { project_id: pid, background_colors: ["#112233", "#445566"], background_angle: 90 });
  e = await getEdit(pid);
  check("set_style custom colors", !sc.isError && e.style.background.preset === "custom" && canon(e.style.background.colors) === canon(["#112233", "#445566"]) && e.style.background.angle === 90);
  const png = path.join(tmp, "wallpaper.png");
  fs.writeFileSync(png, Buffer.from(PNG_1PX, "base64"));
  const filesBefore = uploadsCount();
  await rejects("set_style with a bad project id fails", "set_style", { project_id: "does-not-exist", background_image: png }, /does-not-exist|not found|No project/i);
  check("set_style with a bad project id leaves no imported file", uploadsCount() === filesBefore, `${uploadsCount()} files`);
  await rejects("set_style with a bad preset imports nothing", "set_style", { project_id: pid, background_preset: "nope", background_image: png }, /background_preset|Invalid enum/i, pid);
  check("…and leaves no imported file", uploadsCount() === filesBefore);
  const si = await call("set_style", { project_id: pid, background_image: png, background_blur: 4 });
  e = await getEdit(pid);
  const img: string | undefined = e.style.background.image;
  check(
    "set_style imports a local image",
    !si.isError && e.style.background.preset === "image" && /^\/uploads\/[\w.-]+\.png$/.test(img ?? "") && e.style.background.blur === 4 && fs.existsSync(path.join(UPLOADS, path.basename(img ?? "x"))),
    img,
  );
  const bl = await call("list_background_images", {});
  check("list_background_images lists it", !bl.isError && payload(bl).some((u: any) => u.url === img));

  // camera
  const sca = await call("set_camera", { project_id: pid, shape: "rounded", position: "top-left", border_color: "#ffffff" });
  e = await getEdit(pid);
  check("set_camera", !sca.isError && e.camera.shape === "rounded" && e.camera.position === "top-left" && e.camera.borderColor === "#ffffff");
  await rejects("set_camera rejects size 1", "set_camera", { project_id: pid, size: 1 }, /less than or equal to 0\.6|too[ _]big/i, pid);

  // layouts and texts
  const lr = await call("set_layout_segments", { project_id: pid, segments: [{ start: 0, end: 1, mode: "camera" }], default_mode: "screen" });
  const lid = lr.isError ? undefined : payload(lr)[0]?.id;
  e = await getEdit(pid);
  check("set_layout_segments", !!lid && payload(lr).length === 1 && e.layouts.some((l: any) => l.id === lid && l.mode === "camera") && e.defaultLayout === "screen", firstLine(lr));
  const tr = await call("add_texts", { project_id: pid, texts: [{ start: 0.2, end: 1.5, text: "Hello", style: "title" }] });
  const tid = tr.isError ? undefined : payload(tr)[0]?.id;
  e = await getEdit(pid);
  check("add_texts", !!tid && firstLine(tr).includes(tid) && e.texts.some((t: any) => t.id === tid && t.text === "Hello" && t.style === "title"), firstLine(tr));

  // notes
  const nr = await call("add_notes", { project_id: pid, notes: [{ time: 2, text: "Check this" }] });
  const nid = nr.isError ? undefined : payload(nr)[0]?.id;
  e = await getEdit(pid);
  check("add_notes", !!nid && payload(nr).length === 1 && e.notes.some((n: any) => n.id === nid && n.author === "claude" && n.text === "Check this"), firstLine(nr));
  const un = await call("update_note", { project_id: pid, note_id: nid, done: true });
  e = await getEdit(pid);
  check("update_note", !un.isError && payload(un).done === true && e.notes.find((n: any) => n.id === nid)?.done === true && e.notes.find((n: any) => n.id === nid)?.text === "Check this");
  await rejects("update_note rejects empty text", "update_note", { project_id: pid, note_id: nid, text: "" }, /can't be empty/, pid);
  await rejects("update_note rejects whitespace-only text", "update_note", { project_id: pid, note_id: nid, text: "   " }, /can't be empty/, pid);
  await rejects("update_note rejects unknown id", "update_note", { project_id: pid, note_id: "nope", done: true }, /No note nope/, pid);
  await rejects("add_notes rejects empty text", "add_notes", { project_id: pid, notes: [{ time: 1, text: " " }] }, /can't be empty/, pid);

  // audio
  const sa = await call("set_audio", { project_id: pid, music_level: -30 });
  e = await getEdit(pid);
  check("set_audio music_level alone keeps music off", !sa.isError && e.audio.music?.enabled === false && e.audio.music?.level === -30);
  const sa2 = await call("set_audio", { project_id: pid, enhance: false, music: true });
  e = await getEdit(pid);
  check("set_audio music on keeps the level", !sa2.isError && e.audio.enhance === false && e.audio.music?.enabled === true && e.audio.music?.level === -30);
  await rejects("set_audio rejects music_level 0", "set_audio", { project_id: pid, music_level: 0 }, /less than or equal to -10|too[ _]big/i, pid);

  // crop
  const cc = await call("set_crop", { project_id: pid, x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  e = await getEdit(pid);
  check("set_crop", !cc.isError && canon(e.crop) === canon({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 }));
  await rejects("set_crop rejects partial input", "set_crop", { project_id: pid, x: 0.1 }, /missing x, y, w or h/, pid);
  await rejects("set_crop rejects a crop outside the frame", "set_crop", { project_id: pid, x: 0.6, y: 0, w: 0.5, h: 0.5 }, /outside the frame/, pid);
  const ccl = await call("set_crop", { project_id: pid, clear: true });
  check("set_crop clear removes the crop", !ccl.isError && (await getEdit(pid)).crop === undefined);

  // remove / clear
  check("remove_items", !(await call("remove_items", { project_id: pid, ids: [tid] })).isError && !(await getEdit(pid)).texts.some((t: any) => t.id === tid));
  await rejects("remove_items rejects unknown ids", "remove_items", { project_id: pid, ids: ["nope"] }, /No items with id nope/, pid);
  const cl = await call("clear", { project_id: pid, kinds: ["layouts"] });
  e = await getEdit(pid);
  check("clear", !cl.isError && e.layouts.length === 0 && e.zooms.length === 1);
  // voice clips arrive through the editor (REST); agents can remove them like any other item
  const withVoices = { ...(await getEdit(pid)), voices: ["v_one", "v_two"].map((id, i) => ({ id, start: i, end: i + 0.5, offset: 0, file: "voices/v_abc123.webm", fileDuration: 1, gain: 1, mode: "replace" })) };
  await fetch(`${API}/projects/${pid}/edit`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ edit: withVoices, message: "voices" }) });
  check("remove_items (voice clip)", !(await call("remove_items", { project_id: pid, ids: ["v_one"] })).isError && (await getEdit(pid)).voices.map((v: any) => v.id).join() === "v_two");
  check("clear voices", !(await call("clear", { project_id: pid, kinds: ["voices"] })).isError && (await getEdit(pid)).voices.length === 0);
  await rejects("clear rejects unknown kinds", "clear", { project_id: pid, kinds: ["foo"] }, /Invalid enum|kinds/i, pid);

  // undo / redo restore exact states
  const beforeEdit = canon(await getEdit(pid));
  await call("set_camera", { project_id: pid, mirror: false, size: 0.3 });
  const afterEdit = canon(await getEdit(pid));
  check("set_camera changed something to undo", afterEdit !== beforeEdit);
  check("undo restores the exact previous state", !(await call("undo", { project_id: pid })).isError && canon(await getEdit(pid)) === beforeEdit);
  check("redo reapplies it", !(await call("redo", { project_id: pid })).isError && canon(await getEdit(pid)) === afterEdit);
  await rejects("redo with nothing to redo is an error", "redo", { project_id: pid }, /Nothing to redo/, pid);
  const fresh = await postJson(`${API}/projects`, { name: "MCP check empty history", hasScreen: true, audioIn: "screen" });
  await rejects("undo with an empty history is an error", "undo", { project_id: fresh.id }, /Nothing to undo/, fresh.id);

  // the user's editor sees the same thing
  const rest = await fetch(`${API}/projects/${pid}`).then((r) => r.json() as Promise<any>);
  check("REST sees MCP edits", canon(rest.edit) === afterEdit && rest.history?.canUndo === true && rest.activity?.[0]?.source === "claude", rest.activity?.[0]?.message);

  check("import_video rejects other file types", /\.mp4/.test(text(await call("import_video", { path: path.join(ROOT, "package.json") }))));
  check("import_video rejects a missing file", /No file at/.test(text(await call("import_video", { path: path.join(tmp, "nope.mp4") }))));
  await rejects("media tools explain missing media", "get_frames", { project_id: pid, times: [1] }, /not uploaded/);
  await rejects("get_frames rejects more than 8 times", "get_frames", { project_id: pid, times: [0, 1, 2, 3, 4, 5, 6, 7, 8] }, /at most 8|too[ _]big/i);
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
    const sl = await call("detect_silences", { project_id: mp.id, min_duration: 0.5 });
    check("detect_silences", !sl.isError && payload(sl).some((r: any) => Math.abs(r.start - 2) < 0.2), text(sl).replace(/\s+/g, " "));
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
    check("import_video (MP4, re-encoded)", !!ivp && ivp.name === "generated clip" && ivp.duration > 2.5 && ivp.hasAudio === true, firstLine(iv));
    if (ivp) check("imported video works with get_frames", !(await call("get_frames", { project_id: ivp.id, times: [1] })).isError);
    const restImp = await fetch(`${API}/import?name=rest&ext=.mp4`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: fs.readFileSync(mp4) }).then((r) => r.json() as Promise<any>);
    check("REST import", restImp.ready === true && restImp.screenSize?.w === 320, restImp.error ?? "");
    const restBad = await fetch(`${API}/import?name=bad&ext=.mp4`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: "not a video" });
    const projectsAfter = (await fetch(`${API}/projects`).then((r) => r.json())) as any[];
    check("REST import rejects a broken file and cleans up", restBad.status === 400 && !projectsAfter.some((p) => p.name === "bad"));
    // ranges and moments past the end of a real recording
    await rejects("add_cuts rejects a range past the end", "add_cuts", { project_id: mp.id, cuts: [{ start: 9, end: 12 }] }, /past the end of the recording/, mp.id);
    await rejects("set_layout_segments rejects a segment past the end", "set_layout_segments", { project_id: mp.id, segments: [{ start: 9, end: 12, mode: "split" }] }, /past the end of the recording/, mp.id);
    await rejects("add_texts rejects a text past the end", "add_texts", { project_id: mp.id, texts: [{ start: 9, end: 12, text: "Late" }] }, /past the end of the recording/, mp.id);
    await rejects("add_notes rejects a time past the end", "add_notes", { project_id: mp.id, notes: [{ time: 1, text: "ok" }, { time: 30, text: "Too late" }] }, /past the end of the recording/, mp.id);
    const mn = await call("add_notes", { project_id: mp.id, notes: [{ time: 3.5, text: "Inside" }] });
    check("add_notes inside the recording", !mn.isError && (await getEdit(mp.id)).notes.some((n: any) => n.id === payload(mn)[0]?.id && n.time === 3.5));
    const mt = await call("set_trim", { project_id: mp.id, start: 0.5, end: 99 });
    const mte = (await getEdit(mp.id)).trim;
    check("set_trim clamps an end past the recording", !mt.isError && mte.start === 0.5 && Math.abs(mte.end - fin.duration) < 0.01, `${mte.end} vs ${fin.duration}`);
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
  const localOrigin = await fetch(`${API}/info`, { headers: { Origin: "http://localhost:5173" } });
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
} catch (err) {
  check("no unexpected error", false, String(err));
} finally {
  clearTimeout(timer);
  cleanup();
}

console.log(failures ? `\n${failures} of ${total} check(s) failed` : `\nAll ${total} MCP checks passed`);
process.exit(failures ? 1 : 0);
