import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import type { Activity, EditState, Project } from "../shared/types.js";
import { defaultEdit } from "../shared/types.js";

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
  if (!/^[a-z0-9_-]+$/i.test(id)) throw new Error("bad project id");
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
  cache.set(id, p);
  return p;
}

export function findProject(idOrName: string): Project {
  try {
    return getProject(idOrName);
  } catch {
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
  bus.emit("event", { type: "deleted", id } satisfies BusEvent);
}

function pushActivity(p: Project, a: Activity) {
  p.activity = [a, ...(p.activity ?? [])].slice(0, 60);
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
  const undo = undoStacks.get(id) ?? [];
  undo.push(before);
  if (undo.length > 200) undo.shift();
  undoStacks.set(id, undo);
  redoStacks.set(id, []);
  if (meta.message) pushActivity(p, { at: Date.now(), source: meta.source, message: meta.message });
  return saveProject(p, meta.clientId);
}

export function undo(id: string, source: "user" | "claude", clientId?: string): Project {
  const stack = undoStacks.get(id) ?? [];
  const prev = stack.pop();
  if (!prev) throw new HttpError(400, "Nothing to undo");
  const p = structuredClone(getProject(id));
  const redo = redoStacks.get(id) ?? [];
  redo.push(p.edit);
  redoStacks.set(id, redo);
  p.edit = prev;
  pushActivity(p, { at: Date.now(), source, message: "Undo" });
  return saveProject(p, clientId);
}

export function redo(id: string, source: "user" | "claude", clientId?: string): Project {
  const stack = redoStacks.get(id) ?? [];
  const next = stack.pop();
  if (!next) throw new HttpError(400, "Nothing to redo");
  const p = structuredClone(getProject(id));
  (undoStacks.get(id) ?? undoStacks.set(id, []).get(id)!).push(p.edit);
  p.edit = next;
  pushActivity(p, { at: Date.now(), source, message: "Redo" });
  return saveProject(p, clientId);
}

export function historyInfo(id: string) {
  return { canUndo: (undoStacks.get(id)?.length ?? 0) > 0, canRedo: (redoStacks.get(id)?.length ?? 0) > 0 };
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Keep edits valid no matter who wrote them. */
function sanitize(e: EditState, duration: number) {
  const D = duration > 0 ? duration : Number.MAX_SAFE_INTEGER;
  e.trim.start = clamp(e.trim.start, 0, D);
  e.trim.end = clamp(e.trim.end || D, e.trim.start + 0.1, D);
  const fixRange = <T extends { start: number; end: number }>(arr: T[]) =>
    arr
      .map((r) => ({ ...r, start: clamp(r.start, 0, D), end: clamp(r.end, 0, D) }))
      .filter((r) => r.end - r.start >= 0.05)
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
  e.zooms = fixRange(e.zooms).map((z) => ({
    ...z,
    scale: clamp(z.scale, 1.05, 5),
    x: clamp(z.x, 0, 1),
    y: clamp(z.y, 0, 1),
    toX: z.toX == null ? undefined : clamp(z.toX, 0, 1),
    toY: z.toY == null ? undefined : clamp(z.toY, 0, 1),
    easing: z.easing ?? "smooth",
  }));
  e.style.padding = clamp(e.style.padding, 0, 0.25);
  e.style.radius = clamp(e.style.radius, 0, 80);
  e.style.shadow = clamp(e.style.shadow, 0, 1);
  e.camera.size = clamp(e.camera.size, 0.08, 0.6);
  e.audio.volume = clamp(e.audio.volume, 0, 2);
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
