import path from "node:path";
import fs from "node:fs";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  BACKGROUND_PRESETS,
  fmtTime,
  keptSegments,
  outputDuration,
  uid,
  type EditState,
  type Project,
} from "../shared/types.js";
import { findProject, listProjects, projectDir, undo, redo, updateEdit, type ExportOptions } from "./store.js";
import { detectScenes, detectSilences, frameAt, storyboard } from "./ffmpeg.js";
import { importLocalImage, isUploadUrl, listUploads } from "./uploads.js";

export interface ToolContext {
  requestExport: (projectId: string, options: ExportOptions) => Promise<{ ok: boolean; message: string }>;
}

const INSTRUCTIONS = `Demo Studio is a local screen-recording editor (a Loom / Screen Studio alternative).
The user's app is open in a browser and updates LIVE as you edit — every change you make appears instantly in their editor and can be undone there.

How to edit a recording well:
1. list_projects -> pick the project (default: most recent).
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
  if (!fs.existsSync(file)) throw new Error("Recording media is not uploaded yet.");
  return file;
}

function audioFile(p: Project): string {
  if (p.audioIn === "none") throw new Error("This recording has no audio track.");
  return path.join(projectDir(p.id), `${p.audioIn}.webm`);
}

const projectArg = z.string().describe("Project id (or exact name). Use list_projects to find it.");
const time = z.number().min(0);
const easing = z.enum(["smooth", "snappy", "linear"]).optional();

export function buildMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "demo-studio", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  const edit = (projectId: string, message: string, fn: (e: EditState, p: Project) => EditState | void) => {
    const p = findProject(projectId);
    return updateEdit(p.id, fn, { source: "claude", message });
  };

  server.registerTool(
    "list_projects",
    { description: "List recordings in Demo Studio, newest first.", inputSchema: {} },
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
    "get_project",
    { description: "Full edit state of a project: trim, cuts, zooms, layouts, text overlays, style, camera, audio, exports.", inputSchema: { project_id: projectArg } },
    async ({ project_id }) => ok("Project:", summarize(findProject(project_id))),
  );

  server.registerTool(
    "get_frames",
    {
      description: "Grab still frames from the raw screen recording at given source times, to see what is on screen. Use these to choose zoom targets.",
      inputSchema: {
        project_id: projectArg,
        times: z.array(time).min(1).max(8).describe("Source times in seconds"),
        width: z.number().int().min(320).max(1920).optional().describe("Frame width px (default 1280)"),
      },
    },
    async ({ project_id, times, width }) => {
      const p = findProject(project_id);
      const file = screenFile(p);
      const content: any[] = [];
      for (const t of times) {
        const img = await frameAt(file, Math.min(t, Math.max(0, p.duration - 0.05)), width ?? 1280);
        content.push({ type: "text", text: `Frame at ${t.toFixed(2)}s (${fmtTime(t)}). Source size ${p.screenSize.w}x${p.screenSize.h}.` });
        content.push({ type: "image", data: img.toString("base64"), mimeType: "image/jpeg" });
      }
      return { content };
    },
  );

  server.registerTool(
    "get_storyboard",
    {
      description: "One contact-sheet image of evenly spaced frames across the recording (left-to-right, top-to-bottom). Good first look at a video.",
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
      const s = await detectSilences(audioFile(p), noise_db ?? -35, min_duration ?? 0.7);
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
        "Add one or more cinematic zooms. Each zooms into (x,y) at `scale` from start to end with eased in/out motion; optional to_x/to_y pans the camera while zoomed.",
      inputSchema: {
        project_id: projectArg,
        zooms: z
          .array(
            z.object({
              start: time,
              end: time,
              scale: z.number().min(1.1).max(4).optional().describe("Default 1.8"),
              x: z.number().min(0).max(1),
              y: z.number().min(0).max(1),
              to_x: z.number().min(0).max(1).optional(),
              to_y: z.number().min(0).max(1).optional(),
              easing,
            }),
          )
          .min(1),
      },
    },
    async ({ project_id, zooms }) => {
      const ids: string[] = [];
      const p = edit(project_id, `Claude added ${zooms.length} zoom${zooms.length > 1 ? "s" : ""}`, (e) => {
        for (const z of zooms) {
          const id = uid("z_");
          ids.push(id);
          e.zooms.push({ id, start: z.start, end: z.end, scale: z.scale ?? 1.8, x: z.x, y: z.y, toX: z.to_x, toY: z.to_y, easing: z.easing ?? "smooth" });
        }
      });
      return ok(`Added zooms ${ids.join(", ")}.`, p.edit.zooms);
    },
  );

  server.registerTool(
    "update_zoom",
    {
      description: "Change an existing zoom (timing, scale, focus point, pan, easing).",
      inputSchema: {
        project_id: projectArg,
        zoom_id: z.string(),
        start: time.optional(),
        end: time.optional(),
        scale: z.number().min(1.1).max(4).optional(),
        x: z.number().min(0).max(1).optional(),
        y: z.number().min(0).max(1).optional(),
        to_x: z.number().min(0).max(1).nullable().optional().describe("null removes the pan"),
        to_y: z.number().min(0).max(1).nullable().optional(),
        easing,
      },
    },
    async ({ project_id, zoom_id, to_x, to_y, ...rest }) => {
      const p = edit(project_id, `Claude adjusted zoom ${zoom_id}`, (e) => {
        const z = e.zooms.find((x) => x.id === zoom_id);
        if (!z) throw new Error(`No zoom ${zoom_id}`);
        for (const [k, v] of Object.entries(rest)) if (v !== undefined) (z as any)[k] = v;
        if (to_x !== undefined) z.toX = to_x ?? undefined;
        if (to_y !== undefined) z.toY = to_y ?? undefined;
      });
      return ok("Updated.", p.edit.zooms.find((z) => z.id === zoom_id));
    },
  );

  server.registerTool(
    "remove_items",
    {
      description: "Remove zooms, cuts, layout segments, text overlays or private notes by id.",
      inputSchema: { project_id: projectArg, ids: z.array(z.string()).min(1) },
    },
    async ({ project_id, ids }) => {
      const set = new Set(ids);
      edit(project_id, `Claude removed ${ids.length} item${ids.length > 1 ? "s" : ""}`, (e) => {
        e.zooms = e.zooms.filter((x) => !set.has(x.id));
        e.cuts = e.cuts.filter((x) => !set.has(x.id));
        e.layouts = e.layouts.filter((x) => !set.has(x.id));
        e.texts = e.texts.filter((x) => !set.has(x.id));
        e.notes = e.notes.filter((x) => !set.has(x.id));
      });
      return ok("Removed.");
    },
  );

  server.registerTool(
    "clear",
    {
      description: "Remove all items of the given kinds.",
      inputSchema: { project_id: projectArg, kinds: z.array(z.enum(["zooms", "cuts", "layouts", "texts", "notes"])).min(1) },
    },
    async ({ project_id, kinds }) => {
      edit(project_id, `Claude cleared ${kinds.join(", ")}`, (e) => {
        for (const k of kinds) (e as any)[k] = [];
      });
      return ok("Cleared.");
    },
  );

  server.registerTool(
    "set_trim",
    { description: "Set the in/out points of the video (source seconds).", inputSchema: { project_id: projectArg, start: time, end: time } },
    async ({ project_id, start, end }) => {
      const p = edit(project_id, `Claude trimmed to ${fmtTime(start)}–${fmtTime(end)}`, (e) => {
        e.trim = { start, end };
      });
      return ok(`Trim set. Output duration ${outputDuration(p.edit).toFixed(1)}s.`);
    },
  );

  server.registerTool(
    "add_cuts",
    {
      description: "Remove ranges from the video (dead air, mistakes, loading spinners). Source seconds.",
      inputSchema: { project_id: projectArg, cuts: z.array(z.object({ start: time, end: time })).min(1) },
    },
    async ({ project_id, cuts }) => {
      const p = edit(project_id, `Claude cut ${cuts.length} section${cuts.length > 1 ? "s" : ""}`, (e) => {
        for (const c of cuts) e.cuts.push({ id: uid("c_"), start: c.start, end: c.end });
      });
      return ok(`Cuts added. Output duration now ${outputDuration(p.edit).toFixed(1)}s.`, p.edit.cuts);
    },
  );

  server.registerTool(
    "set_layout_segments",
    {
      description:
        "Add layout segments that change how screen and camera are framed over a time range. Modes: pip (screen + camera bubble), screen (screen only), camera (camera full frame, great for intros/outros), split (screen and camera side by side). Transitions animate automatically.",
      inputSchema: {
        project_id: projectArg,
        segments: z.array(z.object({ start: time, end: time, mode: z.enum(["pip", "screen", "camera", "split"]) })).min(1),
        default_mode: z.enum(["pip", "screen", "camera", "split"]).optional().describe("Layout used outside any segment"),
      },
    },
    async ({ project_id, segments, default_mode }) => {
      const p = edit(project_id, `Claude set ${segments.length} layout segment${segments.length > 1 ? "s" : ""}`, (e) => {
        for (const s of segments) e.layouts.push({ id: uid("l_"), ...s });
        if (default_mode) e.defaultLayout = default_mode;
      });
      return ok("Layouts set.", p.edit.layouts);
    },
  );

  server.registerTool(
    "add_texts",
    {
      description: "Add text overlays. Styles: title (big centered title card), lower-third (name/label bottom-left), caption (subtitle pill bottom-center), badge (small label top-left).",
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
      const p = edit(project_id, `Claude added ${texts.length} text overlay${texts.length > 1 ? "s" : ""}`, (e) => {
        for (const t of texts) e.texts.push({ id: uid("t_"), start: t.start, end: t.end, text: t.text, subtitle: t.subtitle, style: t.style ?? "caption" });
      });
      return ok("Texts added.", p.edit.texts);
    },
  );

  server.registerTool(
    "set_style",
    {
      description: `Change the frame: aspect ratio, background, padding, corner radius, shadow. Background presets: ${Object.keys(BACKGROUND_PRESETS).join(", ")}; or pass custom colors (1 = solid, 2-3 = gradient).`,
      inputSchema: {
        project_id: projectArg,
        aspect: z.enum(["16:9", "9:16", "1:1", "4:3"]).optional(),
        background_preset: z.string().optional(),
        background_colors: z.array(z.string()).min(1).max(4).optional().describe("CSS hex colors"),
        background_angle: z.number().optional(),
        padding: z.number().min(0).max(0.25).optional().describe("Fraction of output height, e.g. 0.07"),
        radius: z.number().min(0).max(80).optional().describe("Corner radius px at 1080p"),
        shadow: z.number().min(0).max(1).optional(),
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
      let imageUrl: string | null | undefined = background_image;
      if (typeof background_image === "string") {
        if (background_image.startsWith("/uploads/")) {
          if (!isUploadUrl(background_image)) throw new Error(`No uploaded image ${background_image}. Use list_background_images.`);
        } else imageUrl = importLocalImage(background_image);
      }
      const p = edit(project_id, "Claude restyled the frame", (e) => {
        if (aspect) e.style.aspect = aspect;
        if (background_preset) {
          const pr = BACKGROUND_PRESETS[background_preset];
          if (!pr) throw new Error(`Unknown preset ${background_preset}`);
          e.style.background = { preset: background_preset, ...pr };
        }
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
        "Add private timestamped notes (never shown in the video). Use them to leave the user review comments, questions, or suggestions tied to a moment.",
      inputSchema: {
        project_id: projectArg,
        notes: z.array(z.object({ time, text: z.string().min(1).max(2000) })).min(1),
      },
    },
    async ({ project_id, notes }) => {
      const p = edit(project_id, `Claude left ${notes.length} note${notes.length > 1 ? "s" : ""}`, (e) => {
        for (const n of notes) e.notes.push({ id: uid("n_"), time: n.time, text: n.text, author: "claude" });
      });
      return ok("Notes added.", p.edit.notes);
    },
  );

  server.registerTool(
    "update_note",
    {
      description: "Edit a private note, or mark it done after you've handled what it asks.",
      inputSchema: {
        project_id: projectArg,
        note_id: z.string(),
        text: z.string().max(2000).optional(),
        time: time.optional(),
        done: z.boolean().optional(),
      },
    },
    async ({ project_id, note_id, ...rest }) => {
      const p = edit(project_id, rest.done ? "Claude resolved a note" : "Claude updated a note", (e) => {
        const n = e.notes.find((x) => x.id === note_id);
        if (!n) throw new Error(`No note ${note_id}`);
        for (const [k, v] of Object.entries(rest)) if (v !== undefined) (n as any)[k] = v;
      });
      return ok("Updated.", p.edit.notes.find((n) => n.id === note_id));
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
        for (const [k, v] of Object.entries(rest)) if (v !== undefined) (e.camera as any)[k] = v;
        if (border_color) e.camera.borderColor = border_color;
      });
      return ok("Camera updated.", p.edit.camera);
    },
  );

  server.registerTool(
    "set_audio",
    {
      description: "Audio settings applied on export. enhance = denoise + compressor + loudness normalization to -16 LUFS.",
      inputSchema: { project_id: projectArg, enhance: z.boolean().optional(), volume: z.number().min(0).max(2).optional() },
    },
    async ({ project_id, enhance, volume }) => {
      const p = edit(project_id, "Claude changed audio settings", (e) => {
        if (enhance != null) e.audio.enhance = enhance;
        if (volume != null) e.audio.volume = volume;
      });
      return ok("Audio updated.", p.edit.audio);
    },
  );

  server.registerTool(
    "undo",
    { description: "Undo the last edit (yours or the user's).", inputSchema: { project_id: projectArg } },
    async ({ project_id }) => {
      undo(findProject(project_id).id, "claude");
      return ok("Undone.");
    },
  );

  server.registerTool(
    "redo",
    { description: "Redo the last undone edit.", inputSchema: { project_id: projectArg } },
    async ({ project_id }) => {
      redo(findProject(project_id).id, "claude");
      return ok("Redone.");
    },
  );

  server.registerTool(
    "export_video",
    {
      description: "Render the final MP4 (H.264/AAC, enhanced audio). Rendering happens in the user's open editor tab in real time, so it takes about as long as the video. Poll get_project to see export status and the file path.",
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
