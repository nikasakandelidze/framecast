import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import type { Activity, EditState, Project } from "../shared/types.js";
import { defaultEdit, LIMITS } from "../shared/types.js";

/** Repository root. Paths default to it (not the cwd) so the server and the stdio bridge agree wherever they're launched from. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(ROOT, "data", "projects"));
fs.mkdirSync(DATA_DIR, { recursive: true });

export const ASSETS_DIR = path.resolve(process.env.ASSETS_DIR ?? path.join(DATA_DIR, "..", "uploads"));
fs.mkdirSync(ASSETS_DIR, { recursive: true });

export const bus = new EventEmitter();
bus.setMaxListeners(100);

export type BusEvent =
  | { type: "project"; project: Project; clientId?: string }
  | { type: "deleted"; id: string }
  | { type: "export-request"; projectId: string; options: ExportOptions; requestId: string };

export interface ExportOptions {
  height: number;
  fps: number;
}

const cache = new Map<string, Project>();
const undoStacks = new Map<string, EditState[]>();
const redoStacks = new Map<string, EditState[]>();

export function projectDir(id: string): string {
  if (!/^[a-z0-9_-]+$/i.test(id)) throw new HttpError(400, `Bad project id "${id}"`);
  return path.join(DATA_DIR, id);
}

export function listProjects(): Project[] {
  const out: Project[] = [];
  for (const id of fs.readdirSync(DATA_DIR)) {
    try {
      out.push(getProject(id));
    } catch {
      /* skip broken */
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

export function getProject(id: string): Project {
  const cached = cache.get(id);
  if (cached) return cached;
  const file = path.join(projectDir(id), "project.json");
  if (!fs.existsSync(file)) throw new HttpError(404, `Project ${id} not found`);
  const p = JSON.parse(fs.readFileSync(file, "utf8")) as Project;
  p.edit.notes ??= [];
  p.edit.voices ??= [];
  cache.set(id, p);
  return p;
}

export function findProject(idOrName: string): Project {
  try {
    return getProject(idOrName);
  } catch (e) {
    // Only a missing or malformed id falls back to a name lookup; a corrupt project.json must surface as itself.
    if (!(e instanceof HttpError)) throw e;
    const match = listProjects().find((p) => p.name.toLowerCase() === idOrName.toLowerCase());
    if (match) return match;
    throw new HttpError(404, `Project "${idOrName}" not found. Use list_projects to see available ids.`);
  }
}

export function saveProject(p: Project, clientId?: string): Project {
  p.updatedAt = Date.now();
  p.version = (p.version ?? 0) + 1;
  fs.mkdirSync(projectDir(p.id), { recursive: true });
  const file = path.join(projectDir(p.id), "project.json");
  fs.writeFileSync(file + ".tmp", JSON.stringify(p, null, 2));
  fs.renameSync(file + ".tmp", file);
  cache.set(p.id, p);
  bus.emit("event", { type: "project", project: p, clientId } satisfies BusEvent);
  return p;
}

export function createProject(init: Partial<Project> & { name: string }): Project {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const p: Project = {
    id,
    name: init.name,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    version: 0,
    duration: 0,
    hasScreen: init.hasScreen ?? true,
    hasCamera: init.hasCamera ?? false,
    audioIn: init.audioIn ?? "screen",
    script: init.script,
    screenSize: { w: 1920, h: 1080 },
    cameraSize: { w: 1280, h: 720 },
    ready: false,
    edit: init.edit ?? defaultEdit(0),
    exports: [],
    activity: [],
  };
  return saveProject(p);
}

export function deleteProject(id: string) {
  fs.rmSync(projectDir(id), { recursive: true, force: true });
  cache.delete(id);
  undoStacks.delete(id);
  redoStacks.delete(id);
  bus.emit("event", { type: "deleted", id } satisfies BusEvent);
}

const MAX_HISTORY = 200;

function pushActivity(p: Project, a: Activity) {
  p.activity = [a, ...(p.activity ?? [])].slice(0, 60);
}

function pushHistory(stacks: Map<string, EditState[]>, id: string, e: EditState) {
  const stack = stacks.get(id) ?? [];
  stack.push(e);
  if (stack.length > MAX_HISTORY) stack.shift();
  stacks.set(id, stack);
}

/**
 * Apply a change to the edit state with undo history and an activity entry.
 * `mutate` receives a deep copy and may modify it in place or return a new object.
 */
export function updateEdit(
  id: string,
  mutate: (e: EditState, p: Project) => EditState | void,
  meta: { source: "user" | "claude"; message: string; clientId?: string },
): Project {
  const p = structuredClone(getProject(id));
  const before = structuredClone(p.edit);
  const draft = structuredClone(p.edit);
  const result = mutate(draft, p) ?? draft;
  sanitize(result, p.duration);
  p.edit = result;
  pushHistory(undoStacks, id, before);
  redoStacks.set(id, []);
  if (meta.message) pushActivity(p, { at: Date.now(), source: meta.source, message: meta.message });
  return saveProject(p, meta.clientId);
}

export function undo(id: string, source: "user" | "claude", clientId?: string): Project {
  // Load first, so a missing project doesn't cost an undo entry.
  const p = structuredClone(getProject(id));
  const prev = undoStacks.get(id)?.pop();
  if (!prev) throw new HttpError(400, "Nothing to undo");
  pushHistory(redoStacks, id, p.edit);
  p.edit = prev;
  pushActivity(p, { at: Date.now(), source, message: "Undo" });
  return saveProject(p, clientId);
}

export function redo(id: string, source: "user" | "claude", clientId?: string): Project {
  const p = structuredClone(getProject(id));
  const next = redoStacks.get(id)?.pop();
  if (!next) throw new HttpError(400, "Nothing to redo");
  pushHistory(undoStacks, id, p.edit);
  p.edit = next;
  pushActivity(p, { at: Date.now(), source, message: "Redo" });
  return saveProject(p, clientId);
}

export function historyInfo(id: string) {
  return { canUndo: (undoStacks.get(id)?.length ?? 0) > 0, canRedo: (redoStacks.get(id)?.length ?? 0) > 0 };
}

/** Clamp to [a, b]; anything that isn't a finite number (NaN, null, a string from a hand-written PUT) becomes `fallback`. */
function clamp(v: unknown, a: number, b: number, fallback = a): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return Math.min(b, Math.max(a, n));
}

/** Voice clip files the server wrote (see the voices upload in index.ts). */
export const VOICE_FILE = /^voices\/v_[a-z0-9]+\.webm$/;

const { zoomScale: ZOOM_SCALE, minTrim: MIN_TRIM, minItem: MIN_ITEM } = LIMITS;

/**
 * Keep edits valid no matter who wrote them (the editor, an agent, or a hand-written REST call).
 * Mutates `e` in place. `duration` 0 means the recording hasn't been probed yet, so times aren't capped.
 */
export function sanitize(e: EditState, duration: number) {
  const known = duration > 0;
  const D = known ? duration : Number.MAX_SAFE_INTEGER;
  e.trim.start = clamp(e.trim.start, 0, known ? Math.max(0, D - MIN_TRIM) : D);
  // An unset end means "to the end"; before probing there is no end to point at yet.
  const end = e.trim.end || (known ? D : 0);
  e.trim.end = known || end ? clamp(end, Math.min(e.trim.start + MIN_TRIM, D), D, D) : 0;
  const fixRange = <T extends { start: number; end: number }>(arr: T[]) =>
    (arr ?? [])
      .filter((r) => r != null)
      .map((r) => ({ ...r, start: clamp(r.start, 0, D), end: clamp(r.end, 0, D) }))
      .filter((r) => r.end - r.start >= MIN_ITEM)
      .sort((a, b) => a.start - b.start);
  e.notes = (e.notes ?? [])
    .filter((n) => n && typeof n.text === "string")
    .map((n) => ({ ...n, time: clamp(n.time, 0, D), author: n.author ?? "user" }))
    .sort((a, b) => a.time - b.time);
  const bg = e.style.background;
  if (bg.blur != null) bg.blur = clamp(bg.blur, 0, 40);
  if (bg.dim != null) bg.dim = clamp(bg.dim, 0, 0.8);
  if (bg.image && !/^\/uploads\/[\w.-]+$/.test(bg.image)) delete bg.image;
  e.cuts = fixRange(e.cuts);
  e.layouts = fixRange(e.layouts);
  e.texts = fixRange(e.texts);
  // A voice clip may only point at an uploaded voice file, and can't play past the end of it.
  e.voices = fixRange(
    (e.voices ?? [])
      .filter((v) => v && typeof v.file === "string" && VOICE_FILE.test(v.file))
      .map((v) => {
        const fileDuration = clamp(v.fileDuration, 0, 24 * 3600, 0);
        const offset = clamp(v.offset, 0, fileDuration, 0);
        const start = clamp(v.start, 0, D);
        return { ...v, fileDuration, offset, start, end: Math.min(clamp(v.end, 0, D), start + fileDuration - offset), gain: clamp(v.gain, 0, 2, 1), mode: v.mode === "mix" ? ("mix" as const) : ("replace" as const) };
      }),
  );
  e.zooms = fixRange(e.zooms).map((z) => ({
    ...z,
    scale: clamp(z.scale, ZOOM_SCALE.min, ZOOM_SCALE.max, 1.8),
    x: clamp(z.x, 0, 1, 0.5),
    y: clamp(z.y, 0, 1, 0.5),
    toX: z.toX == null ? undefined : clamp(z.toX, 0, 1, 0.5),
    toY: z.toY == null ? undefined : clamp(z.toY, 0, 1, 0.5),
    easing: z.easing ?? "smooth",
  }));
  e.style.padding = clamp(e.style.padding, 0, 0.25, 0.07);
  e.style.radius = clamp(e.style.radius, 0, 80, 18);
  e.style.shadow = clamp(e.style.shadow, 0, 1, 0.6);
  e.camera.size = clamp(e.camera.size, 0.08, 0.6, 0.26);
  e.audio.volume = clamp(e.audio.volume, 0, 2, 1);
  if (e.audio.music) e.audio.music.level = clamp(e.audio.music.level, -40, -10, -26);
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
