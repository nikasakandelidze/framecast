import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { defaultEdit, uid, type EditState } from "../shared/types.js";
import {
  ASSETS_DIR,
  bus,
  createProject,
  DATA_DIR,
  deleteProject,
  ROOT,
  getProject,
  historyInfo,
  HttpError,
  listProjects,
  projectDir,
  redo,
  saveProject,
  undo,
  updateEdit,
  type BusEvent,
  type ExportOptions,
} from "./store.js";
import { detectSilences, encodeFinal, encodeVoice, probe, remux, run } from "./ffmpeg.js";
import { buildMcpServer } from "./tools.js";
import { generateMusic } from "./music.js";
import { listUploads } from "./uploads.js";
import { importVideo, MAX_IMPORT_BYTES, normalizeVideoExt } from "./importer.js";
import { allowedHosts, checkRequest, writeBody } from "./http.js";
import { registerWindowRoutes } from "./windows.js";
import { registerPrompterRoutes } from "./prompter.js";

const PORT = Number(process.env.API_PORT ?? 4317);
// Loopback only by default: the API can read local files (background images) and drive the editor.
const HOST = process.env.HOST ?? "127.0.0.1";
const PROD = process.env.NODE_ENV === "production";
const WEB_URL = PROD ? `http://localhost:${PORT}` : `http://localhost:${process.env.WEB_PORT ?? 5173}`;
const app = express();

// Host / Origin checks against DNS rebinding and cross-site requests; see checkRequest in http.ts.
const ALLOWED_HOSTS = allowedHosts();
app.use((req, res, next) => {
  const error = checkRequest({ host: req.headers.host, origin: req.headers.origin, method: req.method }, ALLOWED_HOSTS);
  if (error) return res.status(403).json({ error });
  next();
});

// Upload limits. Bodies are counted as they stream in (see writeBody), so chunked uploads can't skip them.
const MAX_TRACK_BYTES = 8 * 1024 ** 3;
const MAX_EXPORT_BYTES = 8 * 1024 ** 3;
const MAX_IMAGE_BYTES = 40 * 1024 * 1024;
const AUDIO_INPUTS = ["screen", "camera", "none"] as const;

// ---------- live clients (SSE) ----------
interface Client {
  id: string;
  res: Response;
  projectId?: string;
}
const clients = new Map<string, Client>();

function send(res: Response, ev: unknown) {
  // requestExport ends unresponsive streams; writing to one afterwards would throw
  if (res.writableEnded) return;
  res.write(`data: ${JSON.stringify(ev)}\n\n`);
}

bus.on("event", (ev: BusEvent) => {
  if (ev.type === "export-request") return; // targeted, see requestExport
  for (const c of clients.values()) send(c.res, ev);
});

app.get("/api/events", (req, res) => {
  const id = String(req.query.clientId ?? uid());
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.write("event: ping\ndata: {}\n\n");
  clients.set(id, { id, res, projectId: req.query.projectId ? String(req.query.projectId) : undefined });
  // Real events (not SSE comments) so the browser can detect a dead stream and reconnect.
  const ping = setInterval(() => {
    if (!res.writableEnded) res.write("event: ping\ndata: {}\n\n");
  }, 10000);
  const stop = () => {
    clearInterval(ping);
    // A tab that reconnects reuses its clientId, and the old socket's close can arrive after the new one
    // registered: only remove the entry if it's still this connection.
    if (clients.get(id)?.res === res) clients.delete(id);
  };
  req.on("close", stop);
  res.on("finish", stop);
});

app.post("/api/clients/:id/focus", express.json(), (req, res) => {
  const c = clients.get(req.params.id);
  if (c) c.projectId = req.body?.projectId ?? undefined;
  res.json({ ok: true });
});

const pendingAcks = new Map<string, () => void>();

app.post("/api/clients/ack", express.json(), (req, res) => {
  pendingAcks.get(String(req.body?.requestId))?.();
  res.json({ ok: true });
});

/**
 * Ask an open editor tab to render an export. Tabs are tried newest-first (ones showing this project first)
 * and must acknowledge within 6s, so a stale connection can't silently swallow the request.
 */
async function requestExport(projectId: string, options: ExportOptions) {
  const all = [...clients.values()].reverse();
  const candidates = [...all.filter((c) => c.projectId === projectId), ...all.filter((c) => c.projectId !== projectId)];
  for (const target of candidates) {
    const requestId = uid("x_");
    const acked = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        pendingAcks.delete(requestId);
        resolve(false);
      }, 6000);
      pendingAcks.set(requestId, () => {
        clearTimeout(timer);
        pendingAcks.delete(requestId);
        resolve(true);
      });
    });
    send(target.res, { type: "export-request", projectId, options, requestId } satisfies BusEvent);
    if (await acked) return { ok: true, message: `Export started in the user's editor (${options.height}p, ${options.fps}fps). It renders in real time (about as long as the video); poll get_project for status.` };
    // Didn't answer: the connection is dead, or the tab can't export right now (e.g. it's recording).
    // Closing the stream drops a dead one; a live tab reconnects on its own and keeps getting live edits.
    if (clients.get(target.id) === target) clients.delete(target.id);
    target.res.end();
  }
  if (candidates.length)
    return { ok: false, message: `No open Framecast tab accepted the export (a tab on the recording screen can't export). Ask the user to open the project in the editor (${WEB_URL}) and try again.` };
  return { ok: false, message: `The Framecast app isn't open in a browser. Ask the user to open ${WEB_URL} and try again.` };
}

// ---------- MCP (Streamable HTTP, stateless) ----------
app.post("/mcp", express.json({ limit: "4mb" }), async (req, res) => {
  const server = buildMcpServer({ requestExport });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("MCP error", err);
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
  }
});
app.get("/mcp", (_req, res) => res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }));
app.delete("/mcp", (_req, res) => res.status(405).end());

// ---------- REST ----------
const api = express.Router();
api.use(express.json({ limit: "10mb" }));

const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch(next);

api.get("/projects", (_req, res) => res.json(listProjects()));

api.post(
  "/projects",
  wrap((req, res) => {
    const b = req.body ?? {};
    // audioIn names a file on disk (`${audioIn}.webm`), so only the known values are accepted
    if (b.audioIn != null && !AUDIO_INPUTS.includes(b.audioIn)) throw new HttpError(400, `audioIn must be one of ${AUDIO_INPUTS.join(", ")}.`);
    const edit: EditState = defaultEdit(0, b.style, b.camera, b.layout);
    const p = createProject({
      name: b.name || `Recording ${new Date().toLocaleString()}`,
      hasScreen: !!b.hasScreen,
      hasCamera: !!b.hasCamera,
      audioIn: b.audioIn ?? "screen",
      script: typeof b.script === "string" ? b.script.slice(0, 20000) : undefined,
      edit: {
        ...edit,
        notes: Array.isArray(b.notes)
          ? b.notes.slice(0, 500).map((n: any) => ({ id: uid("n_"), time: Number(n.time) || 0, text: String(n.text ?? "").slice(0, 2000), author: "user" as const }))
          : [],
      },
    });
    res.json(p);
  }),
);

// Import an existing video file (an AI-generated clip, a screen capture from another tool, ...) as a new project.
// The raw file is the request body; ?name= and ?ext= describe it.
api.post(
  "/import",
  wrap(async (req, res) => {
    const ext = normalizeVideoExt(req.query.ext);
    if (!ext) throw new HttpError(400, "Video must be a .mp4, .mov, .m4v, .webm or .mkv file.");
    const p = await importVideo({
      name: String(req.query.name ?? "Imported video"),
      ext,
      fill: async (dest) => {
        await writeBody(req, dest, MAX_IMPORT_BYTES, "Video");
      },
    }).catch((e) => {
      throw e instanceof HttpError ? e : new HttpError(400, `Couldn't import that video: ${e.message}`);
    });
    res.json(p);
  }),
);

api.get("/projects/:id", wrap((req, res) => res.json({ ...getProject(req.params.id), history: historyInfo(req.params.id) })));

api.patch(
  "/projects/:id",
  wrap((req, res) => {
    const p = structuredClone(getProject(req.params.id));
    if (typeof req.body?.name === "string") p.name = req.body.name.slice(0, 120);
    res.json(saveProject(p));
  }),
);

api.delete(
  "/projects/:id",
  wrap((req, res) => {
    getProject(req.params.id);
    deleteProject(req.params.id);
    res.json({ ok: true });
  }),
);

// Stream raw upload of a recording track to disk.
api.put(
  "/projects/:id/media/:kind",
  wrap(async (req, res) => {
    const { id, kind } = req.params;
    if (kind !== "screen" && kind !== "camera") throw new HttpError(400, "kind must be screen or camera");
    getProject(id);
    const dir = projectDir(id);
    const raw = path.join(dir, `${kind}.raw.webm`);
    await writeBody(req, raw, MAX_TRACK_BYTES, "Recording");
    try {
      await remux(raw, path.join(dir, `${kind}.webm`));
    } finally {
      fs.rmSync(raw, { force: true });
    }
    res.json({ ok: true });
  }),
);

// A voice clip (re-recorded line or voiceover): any audio file, stored as voices/v_*.webm. The editor then
// adds a VoiceClip pointing at it through the normal edit endpoint, so it gets undo and live sync.
const MAX_VOICE_BYTES = 512 * 1024 ** 2;
api.put(
  "/projects/:id/voices",
  wrap(async (req, res) => {
    getProject(req.params.id);
    const dir = path.join(projectDir(req.params.id), "voices");
    fs.mkdirSync(dir, { recursive: true });
    const vid = uid("v_");
    const raw = path.join(dir, `${vid}.raw`);
    const out = path.join(dir, `${vid}.webm`);
    await writeBody(req, raw, MAX_VOICE_BYTES, "Audio");
    try {
      const duration = await encodeVoice(raw, out);
      res.json({ file: `voices/${vid}.webm`, duration: +duration.toFixed(3) });
    } catch {
      fs.rmSync(out, { force: true });
      throw new HttpError(400, "Couldn't read that audio. Use a common audio or video file (WAV, MP3, M4A, WebM…).");
    } finally {
      fs.rmSync(raw, { force: true });
    }
  }),
);

api.post(
  "/projects/:id/finalize",
  wrap(async (req, res) => {
    const p = structuredClone(getProject(req.params.id));
    const dir = projectDir(p.id);
    let duration = 0;
    if (p.hasScreen) {
      const s = await probe(path.join(dir, "screen.webm"));
      p.screenSize = { w: s.width, h: s.height };
      duration = Math.max(duration, s.duration);
    }
    if (p.hasCamera) {
      const c = await probe(path.join(dir, "camera.webm"));
      p.cameraSize = { w: c.width, h: c.height };
      duration = Math.max(duration, c.duration);
    }
    p.duration = duration;
    p.edit.trim = { start: 0, end: duration };
    if (!p.hasCamera) p.edit.camera.visible = false;
    if (!p.hasScreen) p.edit.defaultLayout = "camera";
    p.ready = true;
    res.json(saveProject(p));
  }),
);

api.put(
  "/projects/:id/edit",
  wrap((req, res) => {
    const { edit, message, clientId } = req.body ?? {};
    if (!edit) throw new HttpError(400, "edit required");
    const p = updateEdit(req.params.id, () => edit as EditState, { source: "user", message: message ?? "", clientId });
    res.json({ ...p, history: historyInfo(p.id) });
  }),
);

// Silent ranges in the mic audio, for one-click "Remove silences".
api.get(
  "/projects/:id/silences",
  wrap(async (req, res) => {
    const p = getProject(req.params.id);
    if (p.audioIn === "none") throw new HttpError(400, "This recording has no audio track.");
    const min = Math.min(10, Math.max(0.3, Number(req.query.min) || 0.8));
    const noise = Math.min(-10, Math.max(-70, Number(req.query.noise) || -35));
    res.json(await detectSilences(path.join(projectDir(p.id), `${p.audioIn}.webm`), noise, min));
  }),
);

api.post("/projects/:id/undo", wrap((req, res) => res.json(undo(req.params.id, "user", req.body?.clientId))));
api.post("/projects/:id/redo", wrap((req, res) => res.json(redo(req.params.id, "user", req.body?.clientId))));
api.get("/projects/:id/history", wrap((req, res) => res.json(historyInfo(req.params.id))));

// Exports: browser renders the composited WebM, server encodes the final MP4.
api.post(
  "/projects/:id/exports",
  wrap((req, res) => {
    const p = structuredClone(getProject(req.params.id));
    const xid = uid("e");
    const safe = p.name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 40) || "demo";
    const file = `${safe}-${xid}.mp4`;
    p.exports.unshift({
      id: xid,
      file,
      url: `/media/${p.id}/exports/${file}`,
      createdAt: Date.now(),
      status: "rendering",
      resolution: req.body?.resolution,
    });
    saveProject(p);
    res.json({ id: xid });
  }),
);

function setExport(id: string, xid: string, patch: Record<string, unknown>) {
  const p = structuredClone(getProject(id));
  const x = p.exports.find((e) => e.id === xid);
  if (!x) throw new HttpError(404, "export not found");
  Object.assign(x, patch);
  return saveProject(p);
}

api.put(
  "/projects/:id/exports/:xid",
  wrap(async (req, res) => {
    const { id, xid } = req.params;
    const p = getProject(id);
    const x = p.exports.find((e) => e.id === xid);
    if (!x) throw new HttpError(404, "export not found");
    const fps = req.query.fps == null ? 30 : Number(req.query.fps);
    if (fps !== 30 && fps !== 60) throw new HttpError(400, "fps must be 30 or 60.");
    const dir = path.join(projectDir(id), "exports");
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `${xid}.render.webm`);
    await writeBody(req, tmp, MAX_EXPORT_BYTES, "Export");
    setExport(id, xid, { status: "encoding" });
    res.json({ ok: true });
    try {
      let music: { file: (seconds: number) => string; level: number } | undefined;
      if (p.edit.audio.music?.enabled) {
        // generated to the exact length needed (cached per 30 s bucket), so it never loops audibly
        const file = (seconds: number) => {
          const len = Math.ceil(seconds / 30) * 30;
          const dir = path.join(DATA_DIR, "..", "music");
          fs.mkdirSync(dir, { recursive: true });
          const f = path.join(dir, `ambient-${len}s.wav`);
          if (!fs.existsSync(f)) generateMusic(f, len);
          return f;
        };
        music = { file, level: p.edit.audio.music.level };
      }
      await encodeFinal(tmp, path.join(dir, x.file), {
        fps,
        enhance: p.edit.audio.enhance,
        volume: p.edit.audio.volume,
        music,
      });
      setExport(id, xid, { status: "done", path: path.join(dir, x.file) });
    } catch (e: any) {
      console.error(e);
      setExport(id, xid, { status: "error", error: String(e.message).slice(0, 500) });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }),
);

api.delete(
  "/projects/:id/exports/:xid",
  wrap((req, res) => {
    const p = structuredClone(getProject(req.params.id));
    const x = p.exports.find((e) => e.id === req.params.xid);
    if (!x) throw new HttpError(404, "Export not found");
    if (x.file) fs.rmSync(path.join(projectDir(p.id), "exports", path.basename(x.file)), { force: true });
    p.exports = p.exports.filter((e) => e.id !== x.id);
    res.json(saveProject(p));
  }),
);
// Export helper: a copy of each video-only track with a silent audio track added. Chrome pauses
// video-only media in background tabs; a (silent) audio track keeps it decoding at full speed.
api.post(
  "/projects/:id/export-media",
  wrap(async (req, res) => {
    const p = getProject(req.params.id);
    const dir = projectDir(p.id);
    const out: Record<string, string> = {};
    for (const kind of ["screen", "camera"] as const) {
      if (kind === "screen" ? !p.hasScreen : !p.hasCamera) continue;
      const src = path.join(dir, `${kind}.webm`);
      if ((await probe(src)).hasAudio) {
        out[kind] = `${kind}.webm`;
        continue;
      }
      const dst = path.join(dir, `${kind}.av.webm`);
      if (!fs.existsSync(dst) || fs.statSync(dst).mtimeMs < fs.statSync(src).mtimeMs) {
        await run("ffmpeg", ["-y", "-v", "error", "-i", src, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "libopus", "-b:a", "16k", "-shortest", dst]);
      }
      out[kind] = `${kind}.av.webm`;
    }
    // camera frame timestamps, so the exporter can emit exactly one output frame per camera frame
    let cameraPts: number[] = [];
    if (p.hasCamera) {
      const src = path.join(dir, "camera.webm");
      const cache = path.join(dir, "camera.pts.json");
      if (fs.existsSync(cache) && fs.statSync(cache).mtimeMs >= fs.statSync(src).mtimeMs) cameraPts = JSON.parse(fs.readFileSync(cache, "utf8"));
      else {
        const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", src]);
        cameraPts = stdout.toString().split("\n").map(Number).filter((x) => isFinite(x) && x >= 0).sort((a, b) => a - b);
        fs.writeFileSync(cache, JSON.stringify(cameraPts));
      }
    }
    res.json({ ...out, cameraPts });
  }),
);

api.post("/projects/:id/exports/:xid/fail", wrap((req, res) => res.json(setExport(req.params.id, req.params.xid, { status: "error", error: req.body?.error ?? "failed" }))));

// Background images (shared library, not tied to a project so they work before recording).
const IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" };

api.post(
  "/uploads",
  wrap(async (req, res) => {
    const ext = IMAGE_TYPES[String(req.headers["content-type"] ?? "").split(";")[0]];
    if (!ext) throw new HttpError(400, "Upload a JPEG, PNG, WebP, GIF or AVIF image");
    const file = `${uid("img_")}.${ext}`;
    await writeBody(req, path.join(ASSETS_DIR, file), MAX_IMAGE_BYTES, "Image");
    res.json({ url: `/uploads/${file}` });
  }),
);

api.get("/uploads", (_req, res) => res.json(listUploads()));

registerWindowRoutes(api);
registerPrompterRoutes(api);

api.delete(
  "/uploads/:file",
  wrap((req, res) => {
    if (!/^[\w.-]+$/.test(req.params.file)) throw new HttpError(400, "bad name");
    fs.rmSync(path.join(ASSETS_DIR, req.params.file), { force: true });
    res.json({ ok: true });
  }),
);

api.get("/info", (_req, res) =>
  res.json({ mcpUrl: `http://localhost:${PORT}/mcp`, liveClients: clients.size, clients: [...clients.values()].map((c) => ({ id: c.id, projectId: c.projectId ?? null })), dataDir: DATA_DIR, cwd: ROOT, stdioScript: path.join(ROOT, "server", "mcp-stdio.ts"), nodePath: process.execPath, tsxCli: path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs") }),
);

app.use("/api", api);
app.use("/uploads", express.static(ASSETS_DIR, { fallthrough: false, maxAge: "1y", immutable: true }));
app.use("/media", express.static(DATA_DIR, { acceptRanges: true, fallthrough: false }));

const dist = path.join(ROOT, "dist");
if (PROD && fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get("*", (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  const status = err instanceof HttpError ? err.status : 500;
  // An upload rejected part-way still has body bytes in flight: close the connection after replying
  // rather than reading the rest of a possibly huge body.
  if (!req.complete) res.setHeader("Connection", "close");
  if (status === 500) console.error(err);
  res.status(status).json({ error: err.message ?? "error" });
});

app.listen(PORT, HOST, () => {
  console.log(`Framecast server on http://localhost:${PORT}`);
  console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
  console.log(`Open the app: ${WEB_URL}`);
});
