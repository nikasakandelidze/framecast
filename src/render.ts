import { ASPECT_SIZES, type Aspect, type EditState, type LayoutMode, type TextOverlay, type Zoom } from "../shared/types";

export interface RenderSources {
  screen?: HTMLVideoElement | null;
  camera?: HTMLVideoElement | null;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LayoutState {
  screen: Rect;
  screenAlpha: number;
  cam: Rect;
  camAlpha: number;
  camRadius: number;
  screenRadius: number;
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpRect = (a: Rect, b: Rect, t: number): Rect => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) });

// Cinematic easing curves
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeInOutQuint = (t: number) => (t < 0.5 ? 16 * t ** 5 : 1 - Math.pow(-2 * t + 2, 5) / 2);
const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
const EASE = {
  smooth: { fn: easeInOutCubic, ramp: 0.9 },
  snappy: { fn: (t: number) => easeOutExpo(easeInOutQuint(t) * 0.6 + t * 0.4), ramp: 0.45 },
  linear: { fn: (t: number) => t, ramp: 0.6 },
};

export function outputSize(aspect: Aspect, shortSide = 1080) {
  const b = ASPECT_SIZES[aspect];
  const k = shortSide / Math.min(b.w, b.h);
  return { w: Math.round((b.w * k) / 2) * 2, h: Math.round((b.h * k) / 2) * 2 };
}

function fit(area: Rect, aspect: number): Rect {
  let w = area.w;
  let h = w / aspect;
  if (h > area.h) {
    h = area.h;
    w = h * aspect;
  }
  return { x: area.x + (area.w - w) / 2, y: area.y + (area.h - h) / 2, w, h };
}

function roundRect(ctx: CanvasRenderingContext2D, r: Rect, rad: number) {
  const radius = Math.max(0, Math.min(rad, r.w / 2, r.h / 2));
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, radius);
}

// ---------- zoom ----------
export interface ZoomState {
  scale: number;
  cx: number;
  cy: number;
}
const BASE: ZoomState = { scale: 1, cx: 0.5, cy: 0.5 };
const LINK_GAP = 0.6; // zooms closer than this glide into each other instead of zooming out

function holdState(z: Zoom, t: number): ZoomState {
  const ramp = Math.max(1e-3, Math.min(EASE[z.easing ?? "smooth"].ramp, (z.end - z.start) * 0.4));
  if (z.toX == null && z.toY == null) return { scale: z.scale, cx: z.x, cy: z.y };
  const span = Math.max(0.01, z.end - z.start - 2 * ramp);
  const q = easeInOutCubic(clamp((t - z.start - ramp) / span));
  return { scale: z.scale, cx: lerp(z.x, z.toX ?? z.x, q), cy: lerp(z.y, z.toY ?? z.y, q) };
}

function mixZoom(a: ZoomState, b: ZoomState, k: number): ZoomState {
  return { scale: lerp(a.scale, b.scale, k), cx: lerp(a.cx, b.cx, k), cy: lerp(a.cy, b.cy, k) };
}

/** A stretch of time during which one zoom is in charge of the camera. */
interface ZoomSpan {
  z: Zoom;
  a: number;
  b: number;
}

/**
 * Split the timeline into spans, each owned by one zoom. Where zooms overlap, the one that started last
 * owns the overlap (ties: the shorter one, then id, so array order never matters); when a nested zoom ends,
 * the zoom around it takes back over for the rest of its own range. Zero-length zooms own nothing.
 */
function zoomSpans(zooms: Zoom[]): ZoomSpan[] {
  const owner = (x: Zoom, y: Zoom) => x.start - y.start || y.end - x.end || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
  const real = zooms.filter((z) => z.end > z.start);
  const cuts = [...new Set(real.flatMap((z) => [z.start, z.end]))].sort((x, y) => x - y);
  const spans: ZoomSpan[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!;
    const b = cuts[i + 1]!;
    let best: Zoom | undefined;
    for (const z of real) if (z.start <= a && z.end >= b && (!best || owner(z, best) > 0)) best = z;
    if (!best) continue;
    const last = spans[spans.length - 1];
    if (last && last.z === best && last.b === a) last.b = b;
    else spans.push({ z: best, a, b });
  }
  return spans;
}

export function zoomAt(zooms: Zoom[], t: number): ZoomState {
  const spans = zoomSpans(zooms);
  // The state reached at the end of each span; a linked span glides on from it. Usually the zoom's hold state,
  // but a short or interrupted span may still be mid-ramp, and starting from anything else would jump.
  let fromPrev: ZoomState = BASE;
  for (let i = 0; i < spans.length; i++) {
    const { z, a, b } = spans[i]!;
    const prev = spans[i - 1];
    const next = spans[i + 1];
    const linkedPrev = !!prev && a - prev.b < LINK_GAP;
    const linkedNext = !!next && next.a - b < LINK_GAP;
    const e = EASE[z.easing ?? "smooth"];
    const ramp = Math.max(1e-3, Math.min(e.ramp, (b - a) * 0.4)); // > 0: a zero-length span must not divide by zero
    const from = linkedPrev ? fromPrev : BASE;
    // Pans are timed over the zoom's own range, not the span, so a nested zoom doesn't speed up the outer pan.
    const glide = (u: number) => mixZoom(from, holdState(z, u), e.fn(clamp((u - a) / ramp)));
    if (t >= a && t <= b) {
      let s = glide(t);
      if (!linkedNext) s = mixZoom(BASE, s, e.fn(clamp((b - t) / ramp)));
      return s;
    }
    fromPrev = glide(b);
    if (linkedNext && t > b && t < next.a) return fromPrev;
  }
  return BASE;
}

// ---------- layout ----------
/** Overlapping segments: the one that started last wins, so the array order never matters. */
export function modeAt(edit: EditState, t: number): LayoutMode {
  let seg: EditState["layouts"][number] | undefined;
  for (const s of edit.layouts) {
    if (!(t >= s.start && t < s.end)) continue;
    if (!seg || s.start > seg.start || (s.start === seg.start && (s.end > seg.end || (s.end === seg.end && s.id > seg.id)))) seg = s;
  }
  return seg ? seg.mode : edit.defaultLayout;
}

function layoutFor(mode: LayoutMode, W: number, H: number, edit: EditState, screenAspect: number, hasScreen: boolean, hasCam: boolean, zoomAmt: number): LayoutState {
  const m = Math.min(W, H);
  const k = m / 1080;
  const pad = edit.style.padding * m * (1 - 0.65 * zoomAmt);
  const area: Rect = { x: pad, y: pad, w: W - 2 * pad, h: H - 2 * pad };
  const sr = edit.style.radius * k * (1 - 0.5 * zoomAmt);
  const cam = edit.camera;
  const camOn = hasCam && cam.visible;
  if (!hasScreen) mode = "camera";
  if (mode === "camera" && !hasCam) mode = "screen";

  const screenFit = fit(area, screenAspect);
  const bubble = cam.size * m;
  const margin = Math.max(24 * k, pad * 0.5);
  const bx = cam.position.endsWith("right") ? W - margin - bubble : margin;
  const by = cam.position.startsWith("bottom") ? H - margin - bubble : margin;
  const bubbleRect: Rect = { x: bx, y: by, w: bubble, h: bubble };
  const bubbleRadius = cam.shape === "circle" ? bubble / 2 : cam.shape === "rounded" ? bubble * 0.22 : 6 * k;
  const hidden: Rect = { x: bx + bubble / 2, y: by + bubble / 2, w: 0, h: 0 };

  switch (mode) {
    case "screen":
      return { screen: screenFit, screenAlpha: 1, cam: hidden, camAlpha: 0, camRadius: bubbleRadius, screenRadius: sr };
    case "camera": {
      const shrink: Rect = { x: area.x + area.w * 0.1, y: area.y + area.h * 0.1, w: area.w * 0.8, h: area.h * 0.8 };
      return { screen: fit(shrink, screenAspect), screenAlpha: 0, cam: area, camAlpha: 1, camRadius: edit.style.radius * k, screenRadius: sr };
    }
    case "split": {
      const gap = 24 * k;
      const landscape = W >= H;
      if (landscape) {
        const sw = area.w * 0.66 - gap / 2;
        const s = fit({ x: area.x, y: area.y, w: sw, h: area.h }, screenAspect);
        const cw = area.w - sw - gap;
        const ch = Math.min(area.h, s.h);
        return {
          screen: s,
          screenAlpha: 1,
          cam: camOn ? { x: area.x + sw + gap, y: area.y + (area.h - ch) / 2, w: cw, h: ch } : hidden,
          camAlpha: camOn ? 1 : 0,
          camRadius: edit.style.radius * k,
          screenRadius: sr,
        };
      }
      const sh = area.h * 0.55 - gap / 2;
      const s = fit({ x: area.x, y: area.y, w: area.w, h: sh }, screenAspect);
      return {
        screen: s,
        screenAlpha: 1,
        cam: camOn ? { x: area.x, y: area.y + sh + gap, w: area.w, h: area.h - sh - gap } : hidden,
        camAlpha: camOn ? 1 : 0,
        camRadius: edit.style.radius * k,
        screenRadius: sr,
      };
    }
    default:
      return { screen: screenFit, screenAlpha: 1, cam: camOn ? bubbleRect : hidden, camAlpha: camOn ? 1 : 0, camRadius: bubbleRadius, screenRadius: sr };
  }
}

const LAYOUT_T = 0.55;

export function layoutAt(edit: EditState, t: number, W: number, H: number, screenAspect: number, hasScreen: boolean, hasCam: boolean, zoomAmt: number): LayoutState {
  const cur = modeAt(edit, t);
  const to = layoutFor(cur, W, H, edit, screenAspect, hasScreen, hasCam, zoomAmt);
  // Only the latest mode change within LAYOUT_T animates; it starts from whatever was on screen just before it
  // (possibly mid-way through an earlier transition), so quick successive changes chain instead of snapping.
  let b = -Infinity;
  for (const s of edit.layouts) {
    for (const x of [s.start, s.end]) {
      if (x > b && x > edit.trim.start + 0.01 && t >= x && t < x + LAYOUT_T && modeAt(edit, x - 0.001) !== modeAt(edit, x)) b = x;
    }
  }
  if (b === -Infinity) return to;
  const a = layoutAt(edit, b - 0.001, W, H, screenAspect, hasScreen, hasCam, zoomAmt);
  const p = easeInOutCubic((t - b) / LAYOUT_T);
  return {
    screen: lerpRect(a.screen, to.screen, p),
    screenAlpha: lerp(a.screenAlpha, to.screenAlpha, p),
    cam: lerpRect(a.cam, to.cam, p),
    camAlpha: lerp(a.camAlpha, to.camAlpha, p),
    camRadius: lerp(a.camRadius, to.camRadius, p),
    screenRadius: lerp(a.screenRadius, to.screenRadius, p),
  };
}

// ---------- drawing ----------
const images = new Map<string, HTMLImageElement>();

/** Get a cached wallpaper image; starts loading on first request. */
function getImage(url: string): HTMLImageElement {
  let img = images.get(url);
  if (!img) {
    img = new Image();
    img.decoding = "async";
    img.src = url;
    images.set(url, img);
  }
  return img;
}

/** Resolve once an image is ready to draw (used before export so frame 1 has the wallpaper). */
export function preloadImage(url?: string): Promise<void> {
  if (!url) return Promise.resolve();
  const img = getImage(url);
  if (img.complete && img.naturalWidth) return Promise.resolve();
  return img.decode().catch(() => {});
}

function drawWallpaper(ctx: CanvasRenderingContext2D, W: number, H: number, img: HTMLImageElement, blur: number, dim: number) {
  const k = Math.min(W, H) / 1080;
  const blurPx = blur * k;
  // Overscan when blurred so soft edges don't reveal transparent borders.
  const over = blurPx * 2.5;
  const ia = img.naturalWidth / img.naturalHeight;
  let w = W + over * 2;
  let h = w / ia;
  if (h < H + over * 2) {
    h = H + over * 2;
    w = h * ia;
  }
  ctx.save();
  if (blurPx > 0) ctx.filter = `blur(${blurPx}px)`;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  ctx.restore();
  if (dim > 0) {
    ctx.fillStyle = `rgba(0,0,0,${dim})`;
    ctx.fillRect(0, 0, W, H);
  }
}

function drawBackground(ctx: CanvasRenderingContext2D, W: number, H: number, edit: EditState) {
  const { colors, angle, image, blur = 0, dim = 0 } = edit.style.background;
  if (image) {
    const img = getImage(image);
    if (img.complete && img.naturalWidth) {
      drawWallpaper(ctx, W, H, img, blur, dim);
      return;
    }
  }
  if (colors.length <= 1) {
    ctx.fillStyle = colors[0] ?? "#111";
    ctx.fillRect(0, 0, W, H);
    return;
  }
  const a = ((angle - 90) * Math.PI) / 180;
  const r = Math.sqrt(W * W + H * H) / 2;
  const cx = W / 2;
  const cy = H / 2;
  const g = ctx.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  colors.forEach((c, i) => g.addColorStop(i / (colors.length - 1), c));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // soft vignette for depth
  const v = ctx.createRadialGradient(cx, cy, Math.min(W, H) * 0.3, cx, cy, r * 1.1);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.25)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
}

function videoReady(v?: HTMLVideoElement | null): v is HTMLVideoElement {
  // readyState drops to 1 while seeking; the element still holds its last decoded frame, so keep drawing it.
  return !!v && v.readyState >= 1 && v.videoWidth > 0;
}

function drawCover(ctx: CanvasRenderingContext2D, v: HTMLVideoElement, r: Rect, mirror: boolean) {
  const va = v.videoWidth / v.videoHeight;
  const ra = r.w / r.h;
  let sw = v.videoWidth;
  let sh = v.videoHeight;
  if (va > ra) sw = sh * ra;
  else sh = sw / ra;
  const sx = (v.videoWidth - sw) / 2;
  const sy = (v.videoHeight - sh) / 2;
  if (mirror) {
    ctx.save();
    ctx.translate(r.x + r.w, r.y);
    ctx.scale(-1, 1);
    ctx.drawImage(v, sx, sy, sw, sh, 0, 0, r.w, r.h);
    ctx.restore();
  } else ctx.drawImage(v, sx, sy, sw, sh, r.x, r.y, r.w, r.h);
}

/** The crop clipped to the frame on every edge; a missing or degenerate one (zero/negative size, NaN) means the full frame. */
export function safeCrop(c: EditState["crop"]): Rect {
  if (!c || ![c.x, c.y, c.w, c.h].every(Number.isFinite)) return { x: 0, y: 0, w: 1, h: 1 };
  const x = clamp(c.x);
  const y = clamp(c.y);
  const w = clamp(c.x + c.w) - x;
  const h = clamp(c.y + c.h) - y;
  return w > 0.001 && h > 0.001 ? { x, y, w, h } : { x: 0, y: 0, w: 1, h: 1 };
}

function shadowed(ctx: CanvasRenderingContext2D, r: Rect, radius: number, strength: number, k: number, alpha: number) {
  if (strength <= 0) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.shadowColor = `rgba(0,0,0,${0.55 * strength})`;
  ctx.shadowBlur = 70 * k * strength;
  ctx.shadowOffsetY = 24 * k * strength;
  roundRect(ctx, r, radius);
  ctx.fillStyle = "#000";
  ctx.fill();
  ctx.restore();
}

export function drawFrame(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  t: number,
  edit: EditState,
  src: RenderSources,
  opts: { screenAspect?: number; placeholder?: boolean } = {},
) {
  const k = Math.min(W, H) / 1080;
  const hasScreen = !!src.screen;
  const hasCam = !!src.camera;
  const crop = safeCrop(edit.crop);
  const rawAspect = videoReady(src.screen) ? src.screen.videoWidth / src.screen.videoHeight : (opts.screenAspect ?? 16 / 9);
  const screenAspect = (rawAspect * crop.w) / crop.h;
  const zs = zoomAt(edit.zooms, t);
  const zoomAmt = clamp((zs.scale - 1) / 0.8);
  const L = layoutAt(edit, t, W, H, screenAspect, hasScreen, hasCam, zoomAmt);

  ctx.clearRect(0, 0, W, H);
  drawBackground(ctx, W, H, edit);

  // screen
  if (L.screenAlpha > 0.01 && hasScreen) {
    shadowed(ctx, L.screen, L.screenRadius, edit.style.shadow, k, L.screenAlpha);
    ctx.save();
    ctx.globalAlpha = L.screenAlpha;
    roundRect(ctx, L.screen, L.screenRadius);
    ctx.clip();
    const v = src.screen;
    if (videoReady(v)) {
      // Zoom focus stays in raw-frame coordinates; the zoomed view is kept inside the crop.
      const cx0 = crop.x * v.videoWidth;
      const cy0 = crop.y * v.videoHeight;
      const sw = crop.w * v.videoWidth;
      const sh = crop.h * v.videoHeight;
      const vw = sw / zs.scale;
      const vh = sh / zs.scale;
      const sx = clamp(zs.cx * v.videoWidth - vw / 2, cx0, cx0 + sw - vw);
      const sy = clamp(zs.cy * v.videoHeight - vh / 2, cy0, cy0 + sh - vh);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(v, sx, sy, vw, vh, L.screen.x, L.screen.y, L.screen.w, L.screen.h);
    } else {
      ctx.fillStyle = "#1b1d24";
      ctx.fillRect(L.screen.x, L.screen.y, L.screen.w, L.screen.h);
      if (opts.placeholder) {
        ctx.fillStyle = "rgba(255,255,255,0.5)";
        ctx.font = `600 ${32 * k}px Inter, system-ui`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("Your screen", L.screen.x + L.screen.w / 2, L.screen.y + L.screen.h / 2);
      }
    }
    ctx.restore();
  }

  // camera
  if (L.camAlpha > 0.01 && L.cam.w > 2 && hasCam) {
    const cam = edit.camera;
    shadowed(ctx, L.cam, L.camRadius, Math.max(0.4, edit.style.shadow), k, L.camAlpha);
    ctx.save();
    ctx.globalAlpha = L.camAlpha;
    roundRect(ctx, L.cam, L.camRadius);
    ctx.clip();
    if (videoReady(src.camera)) drawCover(ctx, src.camera, L.cam, cam.mirror);
    else {
      ctx.fillStyle = "#2a2d38";
      ctx.fillRect(L.cam.x, L.cam.y, L.cam.w, L.cam.h);
    }
    ctx.restore();
    if (cam.border > 0) {
      ctx.save();
      ctx.globalAlpha = L.camAlpha;
      ctx.lineWidth = cam.border * k;
      ctx.strokeStyle = cam.borderColor;
      roundRect(ctx, L.cam, L.camRadius);
      ctx.stroke();
      ctx.restore();
    }
  }

  for (const tx of edit.texts) if (t >= tx.start && t <= tx.end) drawText(ctx, W, H, k, tx, t, edit);
}

function drawText(ctx: CanvasRenderingContext2D, W: number, H: number, k: number, tx: TextOverlay, t: number, edit: EditState) {
  const fade = 0.35;
  const a = easeInOutCubic(clamp(Math.min((t - tx.start) / fade, (tx.end - t) / fade)));
  const rise = (1 - a) * 18 * k;
  const pad = Math.max(edit.style.padding * Math.min(W, H), 40 * k);
  ctx.save();
  ctx.globalAlpha = a;
  ctx.textBaseline = "alphabetic";
  const accent = edit.style.background.colors[0] ?? "#6a5cff";

  if (tx.style === "title") {
    ctx.fillStyle = "rgba(8,10,18,0.55)";
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center";
    ctx.fillStyle = "#fff";
    const size = 92 * k;
    ctx.font = `800 ${size}px Inter, system-ui`;
    const lines = wrap(ctx, tx.text, W * 0.8);
    const total = lines.length * size * 1.1 + (tx.subtitle ? 60 * k : 0);
    let y = H / 2 - total / 2 + size * 0.85 + rise;
    for (const l of lines) {
      ctx.fillText(l, W / 2, y);
      y += size * 1.1;
    }
    if (tx.subtitle) {
      ctx.font = `500 ${38 * k}px Inter, system-ui`;
      ctx.fillStyle = "rgba(255,255,255,0.8)";
      ctx.fillText(tx.subtitle, W / 2, y + 10 * k);
    }
  } else if (tx.style === "lower-third") {
    ctx.font = `700 ${44 * k}px Inter, system-ui`;
    const tw = ctx.measureText(tx.text).width;
    ctx.font = `500 ${28 * k}px Inter, system-ui`;
    const sw = tx.subtitle ? ctx.measureText(tx.subtitle).width : 0;
    const w = Math.max(tw, sw) + 64 * k;
    const h = (tx.subtitle ? 128 : 88) * k;
    const x = pad - (1 - a) * 40 * k;
    const y = H - pad - h;
    ctx.shadowColor = "rgba(0,0,0,0.3)";
    ctx.shadowBlur = 30 * k;
    ctx.fillStyle = "rgba(255,255,255,0.96)";
    roundRect(ctx, { x, y, w, h }, 16 * k);
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.fillStyle = accent;
    ctx.fillRect(x, y + 16 * k, 6 * k, h - 32 * k);
    ctx.textAlign = "left";
    ctx.fillStyle = "#111";
    ctx.font = `700 ${44 * k}px Inter, system-ui`;
    ctx.fillText(tx.text, x + 32 * k, y + 60 * k);
    if (tx.subtitle) {
      ctx.fillStyle = "#555";
      ctx.font = `500 ${28 * k}px Inter, system-ui`;
      ctx.fillText(tx.subtitle, x + 32 * k, y + 102 * k);
    }
  } else if (tx.style === "badge") {
    ctx.font = `700 ${30 * k}px Inter, system-ui`;
    const w = ctx.measureText(tx.text).width + 48 * k;
    const h = 60 * k;
    const x = pad;
    const y = pad * 0.5 + rise;
    ctx.fillStyle = accent;
    roundRect(ctx, { x, y, w, h }, h / 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "left";
    ctx.fillText(tx.text, x + 24 * k, y + 41 * k);
  } else {
    // caption
    ctx.font = `600 ${40 * k}px Inter, system-ui`;
    const lines = wrap(ctx, tx.text, W * 0.7);
    const lh = 54 * k;
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 56 * k;
    const h = lines.length * lh + 28 * k;
    const x = (W - w) / 2;
    const y = H - pad * 0.6 - h + rise;
    ctx.fillStyle = "rgba(10,10,14,0.78)";
    roundRect(ctx, { x, y, w, h }, 18 * k);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    lines.forEach((l, i) => ctx.fillText(l, W / 2, y + 14 * k + lh * (i + 0.75)));
  }
  ctx.restore();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? cur + " " + w : w;
    if (ctx.measureText(test).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = test;
  }
  if (cur) lines.push(cur);
  return lines;
}
