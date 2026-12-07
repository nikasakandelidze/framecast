import path from "node:path";
import fs from "node:fs";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  addCut,
  BACKGROUND_PRESETS,
  fmtTime,
  keptSegments,
  LIMITS,
  outputDuration,
  uid,
  type EditState,
  type Project,
} from "../shared/types.js";
import { ASSETS_DIR, findProject, historyInfo, listProjects, projectDir, undo, redo, updateEdit, type ExportOptions } from "./store.js";
import { detectScenes, detectSilences, frameAt, storyboard } from "./ffmpeg.js";
import { importLocalImage, isUploadUrl, listUploads } from "./uploads.js";
import { importLocalVideo } from "./importer.js";

export interface ToolContext {
  requestExport: (projectId: string, options: ExportOptions) => Promise<{ ok: boolean; message: string }>;
}

export const INSTRUCTIONS = `Framecast is a local screen-recording editor (a Loom / Screen Studio alternative).
The user's app is open in a browser and updates LIVE as you edit — every change you make appears instantly in their editor and can be undone there.

How to edit a recording well:
1. list_projects -> pick the project (default: most recent). To edit an existing video file (e.g. a clip the user
   generated with an AI video model), import_video it first; it then behaves exactly like a recording.
2. get_project to read the edit state. ALL times are SOURCE seconds (into the raw recording).
3. Look at the video before deciding: get_storyboard for an overview, get_frames for exact moments,
   detect_scene_changes to find when the screen changes, detect_silences to find dead air.
4. Zoom focus points (x, y) are normalized 0-1 over the raw screen frame: (0,0)=top-left, (1,1)=bottom-right.
   Find the UI element in a frame and estimate its position. Typical cinematic zoom: scale 1.6-2.2, 2-6 s long.
   Add a pan with to_x/to_y to follow the action (e.g. typing across a form).
5. Cut silences / mistakes with add_cuts, trim head/tail with set_trim.
6. Polish: set_style (background, padding, corner radius), set_camera, layout segments (camera full-screen intro, split, screen-only), text overlays (title card, lower-third).
7. export_video renders a professional MP4 inside the open editor.

Private notes: the user may leave timestamped notes (edit.notes) and a pre-recording script (script).
These are NEVER rendered in the video. Read them first — they often say what to do ("zoom on the chart here",
"cut this mistake"). Resolve notes you've handled with update_note(done=true), and use add_notes to leave the
user review comments or questions at specific moments instead of putting text in the video.

Voice clips (edit.voices) are lines the user re-recorded or imported over the video. mode "replace" mutes the
recording's own sound while the clip plays. detect_silences only hears the recording, not the clips, so don't
cut inside a voice clip unless asked.

Prefer several small, well-described edits over one giant change so the user can follow and undo.`;

const ok = (text: string, extra?: unknown) => ({
  content: [{ type: "text" as const, text: extra === undefined ? text : `${text}\n${JSON.stringify(extra, null, 2)}` }],
});

function summarize(p: Project) {
  const e = p.edit;
  return {
    id: p.id,
    name: p.name,
    ready: p.ready,
    sourceDuration: +p.duration.toFixed(2),
    outputDuration: +outputDuration(e).toFixed(2),
    hasScreen: p.hasScreen,
    hasCamera: p.hasCamera,
    screenSize: p.screenSize,
    script: p.script ?? null,
    keptSegments: keptSegments(e).map(([s, t]) => [+s.toFixed(2), +t.toFixed(2)]),
    edit: e,
    exports: p.exports.map((x) => ({ id: x.id, status: x.status, url: x.url, file: x.file, error: x.error })),
  };
}

function screenFile(p: Project): string {
  const dir = projectDir(p.id);
  const f = p.hasScreen ? "screen.webm" : "camera.webm";
  const file = path.join(dir, f);
  if (!fs.existsSync(file)) throw new Error("Recording media is not uploaded yet. Wait for the recording to finish uploading, then try again.");
  return file;
}

function audioFile(p: Project): string {
  if (p.audioIn === "none") throw new Error("This recording has no audio track, so there is nothing to analyse.");
  const file = path.join(projectDir(p.id), `${p.audioIn}.webm`);
  if (!fs.existsSync(file)) throw new Error("Recording media is not uploaded yet. Wait for the recording to finish uploading, then try again.");
  return file;
}

/** A frame at t, stepping back a little if t is past the last video frame (audio often runs slightly longer). */
async function frameNear(file: string, t: number, width: number): Promise<{ img: Buffer; at: number }> {
  let err: unknown;
  for (const back of [0, 0.1, 0.3, 0.6, 1, 2]) {
    const at = Math.max(0, t - back);
    try {
      const img = await frameAt(file, at, width);
      if (img.length) return { img, at };
    } catch (e) {
      err = e;
    }
    if (at === 0) break;
  }
  throw err instanceof Error ? err : new Error(`Couldn't read a frame at ${t.toFixed(2)}s.`);
}

/**
 * Reject ranges that are empty, reversed or entirely past the end, instead of letting them silently disappear.
 * `minLength` matches what sanitize() in the store would otherwise enforce by clamping (trim needs 0.1s).
 */
function checkRange(p: Project, start: number, end: number, what: string, minLength: number = LIMITS.minItem) {
  if (end - start < minLength) throw new Error(`${what}: end (${end}s) must be at least ${minLength}s after start (${start}s). Swap or widen the range.`);
  if (p.duration > 0 && start > p.duration - 0.05)
    throw new Error(`${what}: start (${start}s) is past the end of the recording (${p.duration.toFixed(2)}s source). Use a start before ${(p.duration - 0.05).toFixed(2)}s.`);
}

/** Copy only the fields the caller actually passed, so optional tool arguments never overwrite with undefined. */
function assignDefined<T extends object>(target: T, patch: Partial<T>) {
  for (const k of Object.keys(patch) as (keyof T)[]) {
    const v = patch[k];
    if (v !== undefined) target[k] = v as T[keyof T];
  }
}

/** Look items up by id after updateEdit, because sanitize() may have clamped (or dropped) them. */
function pick<T extends { id: string }>(arr: T[], ids: string[]): T[] {
  return ids.map((id) => arr.find((x) => x.id === id)).filter((x): x is T => !!x);
}

/** Notes are moments, not ranges, so they only need to fall inside the recording. */
function checkNoteTime(p: Project, t: number) {
  if (p.duration > 0 && t > p.duration)
    throw new Error(`Note: time (${t}s) is past the end of the recording (${p.duration.toFixed(2)}s source). Use a time between 0 and ${p.duration.toFixed(2)}s.`);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const projectArg = z.string().describe("Project id (or exact name). Use list_projects to find it.");
const time = z.number().min(0);
const unit = z.number().min(0).max(1);
const scale = z.number().min(LIMITS.zoomScale.min).max(LIMITS.zoomScale.max);
const layoutMode = z.enum(["pip", "screen", "camera", "split"]);
const easing = z.enum(["smooth", "snappy", "linear"]).optional();
const hexColor = z.string().regex(/^#[0-9a-f]{3,8}$/i, "Use a CSS hex color like #1e3c72.");
const noteText = z.string().max(2000).refine((s) => s.trim().length > 0, "Note text can't be empty; write what the note should say.");
const presetNames = Object.keys(BACKGROUND_PRESETS) as [string, ...string[]];

export function buildMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "framecast", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  const edit = (projectId: string, message: string, fn: (e: EditState, p: Project) => EditState | void) => {
    const p = findProject(projectId);
    return updateEdit(p.id, fn, { source: "claude", message });
  };

  server.registerTool(
    "list_projects",
    { description: "List recordings in Framecast, newest first.", inputSchema: {} },
    async () =>
      ok(
        "Projects:",
        listProjects().map((p) => ({
          id: p.id,
          name: p.name,
          created: new Date(p.createdAt).toISOString(),
          duration: +p.duration.toFixed(1),
          ready: p.ready,
        })),
      ),
  );

  server.registerTool(
    "import_video",
    {
      description:
        "Create a new project from a video file on this machine: a clip from an AI video model (Veo, Sora, Runway, Kling...), " +
        "a render from your own script, or a recording from another tool. Afterwards every editing tool works on it like a recording " +
        "(it plays as the screen track, with no camera). Non-WebM files are converted, which can take a while for long videos.",
      inputSchema: {
        path: z.string().min(1).describe("Absolute path to a .mp4, .mov, .m4v, .webm or .mkv file on the user's machine."),
        name: z.string().max(120).optional().describe("Project name. Defaults to the file name."),
      },
    },
    async ({ path: file, name }) => {
      const p = await importLocalVideo(file, name);
      return ok(`Imported as project ${p.id}. Use get_storyboard to look at it before editing.`, {
        id: p.id,
        name: p.name,
        duration: +p.duration.toFixed(2),
        size: p.screenSize,
        hasAudio: p.audioIn !== "none",
      });
    },
  );

  server.registerTool(
    "get_project",
    { description: "Full edit state of a project: trim, cuts, zooms, layouts, text overlays, style, camera, audio, exports.", inputSchema: { project_id: projectArg } },
    async ({ project_id }) => ok("Project:", summarize(findProject(project_id))),
  );

  server.registerTool(
    "get_frames",
    {
      description: "Grab still frames from the raw screen recording at given source times, to see what is on screen. Use these to choose zoom targets. Frames are the full raw frame: crop, zooms and styling are applied at render time, and zoom focus points / crop coordinates are measured on this raw frame.",
      inputSchema: {
        project_id: projectArg,
        times: z.array(time).min(1).max(8).describe("Source times in seconds"),
        width: z.number().int().min(320).max(1920).optional().describe("Frame width px (default 1280)"),
      },
    },
    async ({ project_id, times, width }) => {
      const p = findProject(project_id);
      const file = screenFile(p);
      const content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [];
      for (const t of times) {
        const { img, at } = await frameNear(file, Math.min(t, Math.max(0, p.duration - 0.05)), width ?? 1280);
        const note = Math.abs(at - t) > 0.01 ? ` (requested ${t.toFixed(2)}s; the recording ends at ${p.duration.toFixed(2)}s)` : "";
        content.push({ type: "text", text: `Frame at ${at.toFixed(2)}s (${fmtTime(at)})${note}. Source size ${p.screenSize.w}x${p.screenSize.h}.` });
        content.push({ type: "image", data: img.toString("base64"), mimeType: "image/jpeg" });
      }
      return { content };
    },
  );

  server.registerTool(
    "get_storyboard",
    {
      description: "One contact-sheet image of evenly spaced raw frames across the recording (left-to-right, top-to-bottom), before trim, cuts, crop or zooms. Good first look at a video.",
      inputSchema: { project_id: projectArg, count: z.number().int().min(4).max(24).optional().describe("Number of frames (default 12)") },
    },
    async ({ project_id, count }) => {
      const p = findProject(project_id);
      const n = count ?? 12;
      const { image, times } = await storyboard(screenFile(p), p.duration, n);
      return {
        content: [
          { type: "text" as const, text: `Storyboard, 4 per row. Tile times (s): ${times.map((t) => t.toFixed(1)).join(", ")}` },
          { type: "image" as const, data: image.toString("base64"), mimeType: "image/jpeg" },
        ],
      };
    },
  );

  server.registerTool(
    "detect_silences",
    {
      description: "Find silent stretches in the mic audio (dead air, pauses). Returns source time ranges you can pass to add_cuts (leave ~0.15s of padding on each side so speech isn't clipped).",
      inputSchema: {
        project_id: projectArg,
        noise_db: z.number().min(-70).max(-10).optional().describe("Silence threshold in dB (default -35)"),
        min_duration: z.number().min(0.2).max(10).optional().describe("Minimum silence length in s (default 0.7)"),
      },
    },
    async ({ project_id, noise_db, min_duration }) => {
      const p = findProject(project_id);
      const s = await detectSilences(audioFile(p), noise_db ?? -35, min_duration ?? 0.7).catch((e) => {
        throw /does not contain any stream|matches no streams/i.test(String(e?.message)) ? new Error("This recording has no audio track.") : e;
      });
      return ok(`Found ${s.length} silent ranges:`, s);
    },
  );

  server.registerTool(
    "detect_scene_changes",
    {
      description: "Find moments where the screen content changes significantly (page loads, navigation, modals). Useful anchors for zooms and cuts.",
      inputSchema: { project_id: projectArg, threshold: z.number().min(0.05).max(0.9).optional().describe("Sensitivity, lower = more changes (default 0.25)") },
    },
    async ({ project_id, threshold }) => {
      const p = findProject(project_id);
      const t = await detectScenes(screenFile(p), threshold ?? 0.25);
      return ok(`Found ${t.length} scene changes (source seconds):`, t);
    },
  );

  server.registerTool(
    "add_zooms",
    {
      description:
        "Add one or more cinematic zooms. Each zooms into (x,y) at `scale` from start to end (source seconds) with eased in/out motion; optional to_x/to_y pans the camera while zoomed. Returns the new zoom ids.",
      inputSchema: {
        project_id: projectArg,
        zooms: z
          .array(
            z.object({
              start: time,
              end: time,
              scale: scale.optional().describe("Default 1.8"),
              x: unit,
              y: unit,
              to_x: unit.optional(),
              to_y: unit.optional(),
              easing,
            }),
          )
          .min(1),
      },
    },
    async ({ project_id, zooms }) => {
      const ids: string[] = [];
      const p = edit(project_id, `Claude added ${plural(zooms.length, "zoom")}`, (e, proj) => {
        for (const z of zooms) {
          checkRange(proj, z.start, z.end, "Zoom");
          const id = uid("z_");
          ids.push(id);
          e.zooms.push({ id, start: z.start, end: z.end, scale: z.scale ?? 1.8, x: z.x, y: z.y, toX: z.to_x, toY: z.to_y, easing: z.easing ?? "smooth" });
        }
      });
      const added = pick(p.edit.zooms, ids);
      return ok(`Added ${plural(added.length, "zoom")}: ${added.map((z) => z.id).join(", ")}.`, added);
    },
  );

  server.registerTool(
    "update_zoom",
    {
      description: "Change an existing zoom (timing, scale, focus point, pan, easing). Only the fields you pass change. Returns the updated zoom.",
      inputSchema: {
        project_id: projectArg,
        zoom_id: z.string(),
        start: time.optional(),
        end: time.optional(),
        scale: scale.optional(),
        x: unit.optional(),
        y: unit.optional(),
        to_x: unit.nullable().optional().describe("null removes the pan"),
        to_y: unit.nullable().optional(),
        easing,
      },
    },
    async ({ project_id, zoom_id, to_x, to_y, ...rest }) => {
      const p = edit(project_id, `Claude adjusted zoom ${zoom_id}`, (e, proj) => {
        const z = e.zooms.find((x) => x.id === zoom_id);
        if (!z) throw new Error(`No zoom ${zoom_id}. Use get_project to see zoom ids (edit.zooms).`);
        assignDefined(z, rest);
        if (to_x !== undefined) z.toX = to_x ?? undefined;
        if (to_y !== undefined) z.toY = to_y ?? undefined;
        checkRange(proj, z.start, z.end, "Zoom");
      });
      const updated = p.edit.zooms.find((z) => z.id === zoom_id);
      // checkRange should prevent this, but never report success for a zoom the store dropped.
      if (!updated)
        return { content: [{ type: "text" as const, text: `Zoom ${zoom_id} fell outside the recording and was removed. Call undo to restore it, then pick a range inside the recording.` }], isError: true };
      return ok(`Updated zoom ${zoom_id}.`, updated);
    },
  );

  server.registerTool(
    "remove_items",
    {
      description: "Remove zooms, cuts, layout segments, text overlays, voice clips or private notes by id (ids are in get_project).",
      inputSchema: { project_id: projectArg, ids: z.array(z.string()).min(1) },
    },
    async ({ project_id, ids }) => {
      const set = new Set(ids);
      const found = new Set<string>();
      const keep = <T extends { id: string }>(arr: T[]) => arr.filter((x) => !(set.has(x.id) && found.add(x.id)));
      edit(project_id, `Claude removed ${plural(ids.length, "item")}`, (e) => {
        e.zooms = keep(e.zooms);
        e.cuts = keep(e.cuts);
        e.layouts = keep(e.layouts);
        e.texts = keep(e.texts);
        e.notes = keep(e.notes);
        e.voices = keep(e.voices);
        if (!found.size) throw new Error(`No items with id ${ids.join(", ")}. Use get_project to see ids.`);
      });
      const missing = ids.filter((id) => !found.has(id));
      return ok(`Removed ${[...found].join(", ")}.${missing.length ? ` Not found: ${missing.join(", ")}.` : ""}`);
    },
  );

  server.registerTool(
    "clear",
    {
      description: "Remove all items of the given kinds.",
      inputSchema: { project_id: projectArg, kinds: z.array(z.enum(["zooms", "cuts", "layouts", "texts", "notes", "voices"])).min(1) },
    },
    async ({ project_id, kinds }) => {
      edit(project_id, `Claude cleared ${kinds.join(", ")}`, (e) => {
        for (const k of kinds) e[k] = [];
      });
      return ok(`Cleared ${kinds.join(", ")}.`);
    },
  );

  server.registerTool(
    "set_trim",
    {
      description: "Set the in/out points of the video (source seconds). end must be at least 0.1 s after start. An end past the recording is clamped to its length.",
      inputSchema: { project_id: projectArg, start: time, end: time },
    },
    async ({ project_id, start, end }) => {
      const p = edit(project_id, `Claude trimmed to ${fmtTime(start)}–${fmtTime(end)}`, (e, proj) => {
        checkRange(proj, start, end, "Trim", LIMITS.minTrim);
        e.trim = { start, end };
      });
      const { start: s, end: t } = p.edit.trim;
      return ok(`Trim set to ${s}s–${t}s.${p.duration > 0 ? ` Output duration ${outputDuration(p.edit).toFixed(1)}s.` : ""}`, p.edit.trim);
    },
  );

  server.registerTool(
    "add_cuts",
    {
      description:
        "Remove ranges from the video (dead air, mistakes, loading spinners). Source seconds. A range that overlaps or touches an existing cut is merged into it (keeping that cut's id). Returns the new and merged cut ids and the full resulting cut list.",
      inputSchema: { project_id: projectArg, cuts: z.array(z.object({ start: time, end: time })).min(1) },
    },
    async ({ project_id, cuts }) => {
      let before = new Map<string, string>();
      const p = edit(project_id, `Claude cut ${plural(cuts.length, "section")}`, (e, proj) => {
        before = new Map(e.cuts.map((c) => [c.id, `${c.start}-${c.end}`]));
        for (const c of cuts) {
          checkRange(proj, c.start, c.end, "Cut");
          e.cuts = addCut(e.cuts, c.start, c.end);
        }
      });
      const added = p.edit.cuts.filter((c) => !before.has(c.id)).map((c) => c.id);
      const merged = p.edit.cuts.filter((c) => before.has(c.id) && before.get(c.id) !== `${c.start}-${c.end}`).map((c) => c.id);
      const parts = [added.length ? `added ${added.join(", ")}` : "", merged.length ? `extended existing ${merged.join(", ")}` : ""].filter(Boolean);
      const summary = `Cuts: ${parts.join("; ") || "no change (already cut)"}.${p.duration > 0 ? ` Output duration now ${outputDuration(p.edit).toFixed(1)}s.` : ""}`;
      return ok(summary, { added, merged, cuts: p.edit.cuts });
    },
  );

  server.registerTool(
    "set_layout_segments",
    {
      description:
        "Add layout segments that change how screen and camera are framed over a time range. Modes: pip (screen + camera bubble), screen (screen only), camera (camera full frame, great for intros/outros), split (screen and camera side by side). Transitions animate automatically. Returns the new segments.",
      inputSchema: {
        project_id: projectArg,
        segments: z.array(z.object({ start: time, end: time, mode: layoutMode })).min(1),
        default_mode: layoutMode.optional().describe("Layout used outside any segment"),
      },
    },
    async ({ project_id, segments, default_mode }) => {
      const ids: string[] = [];
      const p = edit(project_id, `Claude set ${plural(segments.length, "layout segment")}`, (e, proj) => {
        for (const s of segments) {
          checkRange(proj, s.start, s.end, "Layout segment");
          const id = uid("l_");
          ids.push(id);
          e.layouts.push({ id, ...s });
        }
        if (default_mode) e.defaultLayout = default_mode;
      });
      const added = pick(p.edit.layouts, ids);
      const def = default_mode ? ` Default layout is now ${p.edit.defaultLayout}.` : "";
      return ok(`Added ${plural(added.length, "layout segment")}: ${added.map((l) => l.id).join(", ")}.${def}`, added);
    },
  );

  server.registerTool(
    "add_texts",
    {
      description:
        "Add text overlays. Styles: title (big centered title card), lower-third (name/label bottom-left), caption (subtitle pill bottom-center), badge (small label top-left). Returns the new overlays.",
      inputSchema: {
        project_id: projectArg,
        texts: z
          .array(
            z.object({
              start: time,
              end: time,
              text: z.string().min(1).max(200),
              subtitle: z.string().max(200).optional(),
              style: z.enum(["title", "lower-third", "caption", "badge"]).optional(),
            }),
          )
          .min(1),
      },
    },
    async ({ project_id, texts }) => {
      const ids: string[] = [];
      const p = edit(project_id, `Claude added ${plural(texts.length, "text overlay")}`, (e, proj) => {
        for (const t of texts) checkRange(proj, t.start, t.end, "Text");
        for (const t of texts) {
          const id = uid("t_");
          ids.push(id);
          e.texts.push({ id, start: t.start, end: t.end, text: t.text, subtitle: t.subtitle, style: t.style ?? "caption" });
        }
      });
      const added = pick(p.edit.texts, ids);
      return ok(`Added ${plural(added.length, "text overlay")}: ${added.map((t) => t.id).join(", ")}.`, added);
    },
  );

  server.registerTool(
    "set_style",
    {
      description: `Change the frame: aspect ratio, background, padding, corner radius, shadow. Background presets: ${presetNames.join(", ")}; or pass custom colors (1 = solid, 2-3 = gradient). Returns the resulting style.`,
      inputSchema: {
        project_id: projectArg,
        aspect: z.enum(["16:9", "9:16", "1:1", "4:3"]).optional(),
        background_preset: z.enum(presetNames).optional(),
        background_colors: z.array(hexColor).min(1).max(3).optional().describe("1-3 CSS hex colors: 1 = solid, 2-3 = gradient"),
        background_angle: z.number().optional().describe("Gradient angle in degrees"),
        padding: z.number().min(0).max(0.25).optional().describe("Fraction of output height, e.g. 0.07"),
        radius: z.number().min(0).max(80).optional().describe("Corner radius px at 1080p"),
        shadow: unit.optional(),
        background_image: z
          .string()
          .nullable()
          .optional()
          .describe("Wallpaper: a /uploads/... URL from list_background_images, OR an absolute path to a local .jpg/.png/.webp file (it gets imported). null removes the image."),
        background_blur: z.number().min(0).max(40).optional().describe("Wallpaper blur px at 1080p"),
        background_dim: z.number().min(0).max(0.8).optional().describe("Darken wallpaper 0-0.8"),
      },
    },
    async ({ project_id, aspect, background_preset, background_colors, background_angle, padding, radius, shadow, background_image, background_blur, background_dim }) => {
      // Validate everything before importing a local image, so a bad call never leaves an orphan file in the library.
      const proj = findProject(project_id);
      let imageUrl: string | null | undefined = background_image;
      let imported: string | undefined;
      if (typeof background_image === "string") {
        if (background_image.startsWith("/uploads/")) {
          if (!isUploadUrl(background_image)) throw new Error(`No uploaded image ${background_image}. Use list_background_images to see what exists.`);
        } else imageUrl = imported = importLocalImage(background_image);
      }
      try {
        const p = edit(proj.id, "Claude restyled the frame", (e) => {
          if (aspect) e.style.aspect = aspect;
          if (background_preset) e.style.background = { preset: background_preset, ...BACKGROUND_PRESETS[background_preset] };
          if (background_colors) e.style.background = { preset: "custom", colors: background_colors, angle: background_angle ?? e.style.background.angle };
          else if (background_angle != null) e.style.background.angle = background_angle;
          if (padding != null) e.style.padding = padding;
          if (radius != null) e.style.radius = radius;
          if (shadow != null) e.style.shadow = shadow;
          const bg = e.style.background;
          if (imageUrl === null || ((background_preset || background_colors) && imageUrl === undefined)) delete bg.image;
          if (imageUrl) {
            bg.image = imageUrl;
            bg.preset = "image";
            bg.blur ??= 0;
            bg.dim ??= 0;
          }
          if (background_blur != null) bg.blur = background_blur;
          if (background_dim != null) bg.dim = background_dim;
        });
        return ok("Style updated.", p.edit.style);
      } catch (err) {
        if (imported) fs.rmSync(path.join(ASSETS_DIR, path.basename(imported)), { force: true });
        throw err;
      }
    },
  );

  server.registerTool(
    "set_crop",
    {
      description:
        "Crop the screen recording for the whole video (e.g. to cut away a browser bar, a second monitor, or empty space). x, y (top-left corner), w, h are normalized 0-1 over the raw screen frame, like zoom focus points; x + w and y + h must be at most 1, and w, h at least 0.05. Zoom focus points stay in raw-frame coordinates. Pass clear=true to remove the crop.",
      inputSchema: {
        project_id: projectArg,
        x: unit.optional(),
        y: unit.optional(),
        w: z.number().min(0.05).max(1).optional(),
        h: z.number().min(0.05).max(1).optional(),
        clear: z.boolean().optional(),
      },
    },
    async ({ project_id, x, y, w, h, clear }) => {
      const p = edit(project_id, clear ? "Claude removed the crop" : "Claude cropped the screen", (e) => {
        if (clear) {
          delete e.crop;
          return;
        }
        if (x == null || y == null || w == null || h == null) throw new Error("Crop is missing x, y, w or h: pass all four, or clear=true to remove the crop.");
        if (x + w > 1.0001 || y + h > 1.0001) throw new Error(`Crop goes outside the frame: x + w (${x + w}) and y + h (${y + h}) must each be at most 1. Shrink w/h or move x/y.`);
        e.crop = { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
      });
      return ok(p.edit.crop ? "Crop set." : "Crop removed.", p.edit.crop ?? null);
    },
  );

  server.registerTool(
    "list_background_images",
    { description: "List wallpaper images the user has uploaded (newest first). Pass one's url to set_style background_image.", inputSchema: {} },
    async () => ok("Uploaded background images:", listUploads().map((u) => ({ url: u.url, added: new Date(u.addedAt).toISOString() }))),
  );

  server.registerTool(
    "add_notes",
    {
      description:
        "Add private timestamped notes (never shown in the video). Use them to leave the user review comments, questions, or suggestions tied to a moment. Returns the new notes.",
      inputSchema: {
        project_id: projectArg,
        notes: z.array(z.object({ time: time.describe("Source seconds, within the recording"), text: noteText })).min(1),
      },
    },
    async ({ project_id, notes }) => {
      const ids: string[] = [];
      const p = edit(project_id, `Claude left ${plural(notes.length, "note")}`, (e, proj) => {
        for (const n of notes) checkNoteTime(proj, n.time);
        for (const n of notes) {
          const id = uid("n_");
          ids.push(id);
          e.notes.push({ id, time: n.time, text: n.text, author: "claude" });
        }
      });
      const added = pick(p.edit.notes, ids);
      return ok(`Added ${plural(added.length, "note")}: ${added.map((n) => n.id).join(", ")}.`, added);
    },
  );

  server.registerTool(
    "update_note",
    {
      description: "Edit a private note, or mark it done after you've handled what it asks. Only the fields you pass change. Returns the updated note.",
      inputSchema: {
        project_id: projectArg,
        note_id: z.string(),
        text: noteText.optional(),
        time: time.optional(),
        done: z.boolean().optional(),
      },
    },
    async ({ project_id, note_id, ...rest }) => {
      const p = edit(project_id, rest.done ? "Claude resolved a note" : "Claude updated a note", (e, proj) => {
        const n = e.notes.find((x) => x.id === note_id);
        if (!n) throw new Error(`No note ${note_id}. Use get_project to see note ids (edit.notes).`);
        if (rest.time !== undefined) checkNoteTime(proj, rest.time);
        assignDefined(n, rest);
      });
      return ok(`Updated note ${note_id}.`, p.edit.notes.find((n) => n.id === note_id));
    },
  );

  server.registerTool(
    "set_camera",
    {
      description: "Change the webcam bubble: visibility, shape, size, corner position, mirroring, border.",
      inputSchema: {
        project_id: projectArg,
        visible: z.boolean().optional(),
        shape: z.enum(["circle", "rounded", "square"]).optional(),
        size: z.number().min(0.08).max(0.6).optional().describe("Fraction of output height"),
        position: z.enum(["bottom-right", "bottom-left", "top-right", "top-left"]).optional(),
        mirror: z.boolean().optional(),
        border: z.number().min(0).max(20).optional(),
        border_color: z.string().optional(),
      },
    },
    async ({ project_id, border_color, ...rest }) => {
      const p = edit(project_id, "Claude adjusted the camera", (e) => {
        assignDefined(e.camera, rest);
        if (border_color) e.camera.borderColor = border_color;
      });
      return ok("Camera updated.", p.edit.camera);
    },
  );

  server.registerTool(
    "set_audio",
    {
      description:
        "Audio settings applied on export. enhance = denoise + compressor + loudness normalization to -16 LUFS. music = a soft generated ambient bed mixed under the voice (ducked while speaking), on or off; music_level is its loudness in dBFS (default -26; -32 is subtle, -20 is prominent). Setting music_level alone does not turn music on or off.",
      inputSchema: {
        project_id: projectArg,
        enhance: z.boolean().optional(),
        volume: z.number().min(0).max(2).optional(),
        music: z.boolean().optional(),
        music_level: z.number().min(-40).max(-10).optional(),
      },
    },
    async ({ project_id, enhance, volume, music, music_level }) => {
      const p = edit(project_id, "Claude changed audio settings", (e) => {
        if (enhance != null) e.audio.enhance = enhance;
        if (volume != null) e.audio.volume = volume;
        if (music != null || music_level != null) {
          // Only `music` switches the bed on; a level on its own is just remembered for when it is.
          e.audio.music = { enabled: music ?? e.audio.music?.enabled ?? false, level: music_level ?? e.audio.music?.level ?? -26 };
        }
      });
      return ok("Audio updated.", p.edit.audio);
    },
  );

  server.registerTool(
    "undo",
    { description: "Undo the last edit (yours or the user's).", inputSchema: { project_id: projectArg } },
    async ({ project_id }) => {
      const id = findProject(project_id).id;
      if (!historyInfo(id).canUndo) throw new Error("Nothing to undo: there are no edits in this session's history (it resets when the app restarts).");
      undo(id, "claude");
      return ok("Undone.");
    },
  );

  server.registerTool(
    "redo",
    { description: "Redo the last undone edit.", inputSchema: { project_id: projectArg } },
    async ({ project_id }) => {
      const id = findProject(project_id).id;
      if (!historyInfo(id).canRedo) throw new Error("Nothing to redo: redo only works right after undo, before any new edit.");
      redo(id, "claude");
      return ok("Redone.");
    },
  );

  server.registerTool(
    "export_video",
    {
      description:
        "Render the final MP4 (H.264/AAC, using the project's set_audio settings). Rendering happens in the user's open editor tab in real time, so it takes about as long as the video, and fails right away if no editor tab is open. Poll get_project to see export status and the file path.",
      inputSchema: {
        project_id: projectArg,
        height: z.union([z.literal(720), z.literal(1080), z.literal(1440)]).optional().describe("Output height (default 1080)"),
        fps: z.union([z.literal(30), z.literal(60)]).optional().describe("Default 30"),
      },
    },
    async ({ project_id, height, fps }) => {
      const p = findProject(project_id);
      const r = await ctx.requestExport(p.id, { height: height ?? 1080, fps: fps ?? 30 });
      if (!r.ok) return { content: [{ type: "text" as const, text: r.message }], isError: true };
      return ok(r.message);
    },
  );

  return server;
}
