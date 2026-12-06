import fs from "node:fs";
import path from "node:path";
import type { Project } from "../shared/types.js";
import { createProject, deleteProject, getProject, projectDir, saveProject } from "./store.js";
import { probe, run } from "./ffmpeg.js";
import { formatBytes } from "./http.js";

const VIDEO_EXTS = ["mp4", "mov", "m4v", "webm", "mkv"];
export const VIDEO_EXT = new RegExp(`\\.(${VIDEO_EXTS.join("|")})$`, "i");
const EXACT_VIDEO_EXT = new RegExp(`^\\.(${VIDEO_EXTS.join("|")})$`);
// FRAMECAST_MAX_IMPORT_BYTES exists so tests can exercise the limit without sending 8 GB.
export const MAX_IMPORT_BYTES = Number(process.env.FRAMECAST_MAX_IMPORT_BYTES) || 8 * 1024 ** 3;

/**
 * The extension becomes part of a file path (`source${ext}`), so it must be exactly a dot and a known
 * video extension: anything with a slash or `..` in it could write outside the project folder.
 * Returns the lowercased extension, or null if it isn't one.
 */
export function normalizeVideoExt(ext: unknown): string | null {
  const e = String(ext ?? "").toLowerCase();
  return EXACT_VIDEO_EXT.test(e) ? e : null;
}

/**
 * The editor, renderer and every MCP tool read `screen.webm`, so an imported file becomes one.
 * WebM-compatible codecs (VP8/VP9/AV1 + Opus/Vorbis) are copied as is; anything else (H.264/HEVC MP4s
 * from cameras, video models or ffmpeg scripts) is re-encoded with fast VP9 settings.
 */
async function toWebm(input: string, output: string, hasAudio: boolean) {
  try {
    await run("ffmpeg", ["-y", "-v", "error", "-fflags", "+genpts", "-i", input, "-map", "0:v:0", ...(hasAudio ? ["-map", "0:a:0"] : []), "-c", "copy", output]);
    return;
  } catch {
    fs.rmSync(output, { force: true });
  }
  await run("ffmpeg", [
    "-y", "-v", "error", "-i", input,
    "-map", "0:v:0", ...(hasAudio ? ["-map", "0:a:0"] : []),
    "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1", "-b:v", "0", "-crf", "30",
    // Keyframes every 2 s keep scrubbing and get_frames fast.
    "-g", "60", "-pix_fmt", "yuv420p",
    ...(hasAudio ? ["-c:a", "libopus", "-b:a", "160k"] : []),
    output,
  ]);
}

/**
 * Create a project from an existing video file. `fill` writes the source file to the path it's given
 * (a copy from disk for MCP, a streamed upload for the REST API). The project shows as processing in the
 * library until the conversion finishes; on failure it's removed again.
 */
export async function importVideo(opts: { name: string; ext: string; fill: (dest: string) => Promise<void> }): Promise<Project> {
  const ext = normalizeVideoExt(opts.ext);
  if (!ext) throw new Error("Video must be a .mp4, .mov, .m4v, .webm or .mkv file.");
  const p = createProject({ name: opts.name.slice(0, 120) || "Imported video", hasScreen: true, hasCamera: false, audioIn: "none" });
  const dir = projectDir(p.id);
  const src = path.join(dir, `source${ext}`);
  try {
    await opts.fill(src);
    const info = await probe(src).catch(() => null);
    if (!info || !info.width || !info.height) throw new Error("That file has no readable video stream.");
    const out = path.join(dir, "screen.webm");
    await toWebm(src, out, info.hasAudio);
    const s = await probe(out);
    const final = structuredClone(getProject(p.id));
    final.screenSize = { w: s.width, h: s.height };
    final.duration = s.duration || info.duration;
    final.audioIn = s.hasAudio ? "screen" : "none";
    final.edit.trim = { start: 0, end: final.duration };
    final.edit.camera.visible = false;
    final.ready = true;
    return saveProject(final);
  } catch (e) {
    deleteProject(p.id);
    throw e;
  } finally {
    fs.rmSync(src, { force: true });
  }
}

/** Import a file from the local disk (used by the MCP tool, which runs on the user's machine). */
export function importLocalVideo(file: string, name?: string): Promise<Project> {
  const abs = path.resolve(file);
  if (!VIDEO_EXT.test(abs)) throw new Error("Video must be a .mp4, .mov, .m4v, .webm or .mkv file.");
  if (!fs.existsSync(abs)) throw new Error(`No file at ${abs}. Pass an absolute path.`);
  const st = fs.statSync(abs);
  if (!st.isFile()) throw new Error(`${abs} is not a file.`);
  if (st.size > MAX_IMPORT_BYTES) throw new Error(`Video too large (max ${formatBytes(MAX_IMPORT_BYTES)}).`);
  return importVideo({
    name: name ?? path.basename(abs, path.extname(abs)),
    ext: path.extname(abs),
    fill: (dest) => fs.promises.copyFile(abs, dest),
  });
}
