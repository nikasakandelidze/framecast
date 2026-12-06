// Shared data model for Framecast. All times are in SOURCE seconds
// (seconds into the raw recording), never output seconds.

export type Aspect = "16:9" | "9:16" | "1:1" | "4:3";
export type LayoutMode = "pip" | "screen" | "camera" | "split";
export type CameraShape = "circle" | "rounded" | "square";
export type CameraPosition = "bottom-right" | "bottom-left" | "top-right" | "top-left";
export type Easing = "smooth" | "snappy" | "linear";
export type TextStyle = "title" | "lower-third" | "caption" | "badge";

export interface Background {
  /** Preset name or "custom" */
  preset: string;
  colors: string[]; // 1 color = solid, 2+ = gradient
  angle: number; // gradient angle in degrees
  /** Optional wallpaper URL (served by the app, e.g. /uploads/abc.jpg). Colors are the fallback. */
  image?: string;
  /** Wallpaper blur in px at 1080p (0 - 40). */
  blur?: number;
  /** Darken the wallpaper 0 - 0.8. */
  dim?: number;
}

export interface FrameStyle {
  aspect: Aspect;
  background: Background;
  /** Padding around the screen as a fraction of output height (0 - 0.2). */
  padding: number;
  /** Corner radius in px at 1080p output. */
  radius: number;
  /** Drop shadow strength 0 - 1. */
  shadow: number;
}

export interface CameraStyle {
  visible: boolean;
  shape: CameraShape;
  /** Bubble size as fraction of output height (0.1 - 0.5). */
  size: number;
  position: CameraPosition;
  mirror: boolean;
  /** Border width in px at 1080p. */
  border: number;
  borderColor: string;
}

export interface Zoom {
  id: string;
  start: number;
  end: number;
  /** Magnification, 1.1 - 4. */
  scale: number;
  /** Focus point, normalized 0-1 over the raw screen recording. */
  x: number;
  y: number;
  /** Optional end focus point: the camera pans from (x,y) to (toX,toY) while zoomed. */
  toX?: number;
  toY?: number;
  easing: Easing;
}

export interface Cut {
  id: string;
  start: number;
  end: number;
  /** Dissolve length (s) for the join this cut creates; overrides edit.transition.duration. 0 = hard cut. */
  fade?: number;
}

export interface LayoutSegment {
  id: string;
  start: number;
  end: number;
  mode: LayoutMode;
}

export interface TextOverlay {
  id: string;
  start: number;
  end: number;
  text: string;
  subtitle?: string;
  style: TextStyle;
}

/** Private, timestamped note. Never rendered into the video. */
export interface Note {
  id: string;
  time: number;
  text: string;
  author: "user" | "claude";
  done?: boolean;
}

export interface AudioSettings {
  /** Apply denoise + compression + loudness normalization on export. */
  enhance: boolean;
  /** Linear gain 0 - 2. */
  volume: number;
  /** Optional background music, mixed under the voice and ducked while speaking. */
  music?: { enabled: boolean; /** dB relative to full scale for the bed, e.g. -26 */ level: number };
}

/** How kept segments join. "dissolve" blends picture and sound across the join. */
export interface TransitionSettings {
  style: "cut" | "dissolve";
  /** Dissolve length in seconds (0.1 - 1). */
  duration: number;
}

/** A crop of the raw screen recording, normalized 0-1 over the full frame. Applies to the whole video. */
export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface EditState {
  trim: { start: number; end: number };
  cuts: Cut[];
  zooms: Zoom[];
  layouts: LayoutSegment[];
  texts: TextOverlay[];
  /** Private notes / markers — never rendered. */
  notes: Note[];
  defaultLayout: LayoutMode;
  style: FrameStyle;
  camera: CameraStyle;
  audio: AudioSettings;
  transition?: TransitionSettings;
  /** Crop of the screen recording; absent = the full frame. */
  crop?: Crop;
}

export interface ExportInfo {
  id: string;
  file: string;
  url: string;
  createdAt: number;
  status: "rendering" | "encoding" | "done" | "error";
  error?: string;
  resolution?: string;
}

export interface Activity {
  at: number;
  source: "user" | "claude";
  message: string;
}

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  version: number;
  duration: number;
  hasScreen: boolean;
  hasCamera: boolean;
  /** Which recording holds the mic audio track. */
  audioIn: "screen" | "camera" | "none";
  screenSize: { w: number; h: number };
  cameraSize: { w: number; h: number };
  ready: boolean;
  /** Private speaker notes / script written before recording. */
  script?: string;
  edit: EditState;
  exports: ExportInfo[];
  activity: Activity[];
}

export const BACKGROUND_PRESETS: Record<string, { colors: string[]; angle: number }> = {
  aurora: { colors: ["#6a5cff", "#22c1c3"], angle: 135 },
  sunset: { colors: ["#ff7e5f", "#feb47b"], angle: 135 },
  ocean: { colors: ["#1e3c72", "#2a5298", "#38bdf8"], angle: 160 },
  midnight: { colors: ["#0f0c29", "#302b63", "#24243e"], angle: 135 },
  peach: { colors: ["#ffecd2", "#fcb69f"], angle: 120 },
  forest: { colors: ["#134e5e", "#71b280"], angle: 135 },
  candy: { colors: ["#f857a6", "#ff5858", "#ffb199"], angle: 135 },
  graphite: { colors: ["#232526", "#414345"], angle: 135 },
  snow: { colors: ["#f5f7fa", "#c3cfe2"], angle: 135 },
  lime: { colors: ["#d4fc79", "#96e6a1"], angle: 135 },
};

export const ASPECT_SIZES: Record<Aspect, { w: number; h: number }> = {
  "16:9": { w: 1920, h: 1080 },
  "9:16": { w: 1080, h: 1920 },
  "1:1": { w: 1080, h: 1080 },
  "4:3": { w: 1440, h: 1080 },
};

export function defaultStyle(): FrameStyle {
  return {
    aspect: "16:9",
    background: { preset: "aurora", ...BACKGROUND_PRESETS.aurora },
    padding: 0.07,
    radius: 18,
    shadow: 0.6,
  };
}

export function defaultCamera(): CameraStyle {
  return {
    visible: true,
    shape: "circle",
    size: 0.26,
    position: "bottom-right",
    mirror: true,
    border: 4,
    borderColor: "#ffffff",
  };
}

export function defaultEdit(duration: number, style?: FrameStyle, camera?: CameraStyle, layout?: LayoutMode): EditState {
  return {
    trim: { start: 0, end: duration },
    cuts: [],
    zooms: [],
    layouts: [],
    texts: [],
    notes: [],
    defaultLayout: layout ?? "pip",
    style: style ?? defaultStyle(),
    camera: camera ?? defaultCamera(),
    audio: { enhance: true, volume: 1 },
  };
}

export function uid(prefix = ""): string {
  return prefix + Math.random().toString(36).slice(2, 9);
}

/** Add a cut, merging it with any cuts it overlaps or touches. Returns the new cut list. */
export function addCut(cuts: Cut[], start: number, end: number, id = uid("c_")): Cut[] {
  let s = Math.min(start, end);
  let e = Math.max(start, end);
  const keep: Cut[] = [];
  let mergedId = id;
  for (const c of cuts) {
    if (c.end >= s - 0.01 && c.start <= e + 0.01) {
      s = Math.min(s, c.start);
      e = Math.max(e, c.end);
      mergedId = c.id;
    } else keep.push(c);
  }
  return [...keep, { id: mergedId, start: +s.toFixed(3), end: +e.toFixed(3) }].sort((a, b) => a.start - b.start);
}

/** Source ranges that survive trimming and cuts, sorted. */
export function keptSegments(edit: EditState): [number, number][] {
  const cuts = [...edit.cuts].sort((a, b) => a.start - b.start);
  const out: [number, number][] = [];
  let cursor = edit.trim.start;
  for (const c of cuts) {
    const s = Math.max(c.start, edit.trim.start);
    const e = Math.min(c.end, edit.trim.end);
    if (e <= s) continue;
    if (s > cursor) out.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  if (edit.trim.end > cursor) out.push([cursor, edit.trim.end]);
  return out.filter(([s, e]) => e - s > 0.01);
}

export function outputDuration(edit: EditState): number {
  return keptSegments(edit).reduce((a, [s, e]) => a + (e - s), 0);
}

/** If t falls in a removed region, the next playable source time (or null at the end). */
export function nextPlayable(edit: EditState, t: number): number | null {
  for (const [s, e] of keptSegments(edit)) {
    if (t < s) return s;
    if (t >= s && t < e) return t;
  }
  return null;
}

export function fmtTime(t: number): string {
  if (!isFinite(t)) return "0:00";
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

/** One paste-ready prompt for Claude containing every open comment (note) on a project. */
export function feedbackPrompt(p: { id: string; name: string; edit: EditState }): string {
  const open = p.edit.notes.filter((n) => !n.done && n.author === "user" && n.text.trim()).sort((a, b) => a.time - b.time);
  const lines = open.map((n, i) => `${i + 1}. [${fmtTime(n.time)} · ${n.time.toFixed(2)}s] ${n.text.trim().replace(/\s*\n\s*/g, " / ")}`);
  return [
    `Please revise my Framecast video "${p.name}" (project id: ${p.id}) using the framecast MCP tools.`,
    `I left ${open.length} timestamped comment${open.length === 1 ? "" : "s"} while previewing it. Times are source seconds on the timeline, so use them directly with the tools.`,
    ``,
    ...lines,
    ``,
    `For each comment: make the change (cuts, zooms, layout, text, etc.), then mark it done with update_note (done=true). Keep the result one continuous, smooth video: cut on pauses, never mid-word. When everything is addressed, summarize what you changed per comment.`,
  ].join("\n");
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}
