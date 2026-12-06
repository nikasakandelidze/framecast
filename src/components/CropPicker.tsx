import { useEffect, useRef, useState } from "react";
import type { Crop } from "../../shared/types";

const FULL: Crop = { x: 0, y: 0, w: 1, h: 1 };
const MIN = 0.05;
const RATIOS = [
  { value: "free", label: "Free", r: 0 },
  { value: "16:9", label: "16:9", r: 16 / 9 },
  { value: "4:3", label: "4:3", r: 4 / 3 },
  { value: "1:1", label: "1:1", r: 1 },
  { value: "9:16", label: "9:16", r: 9 / 16 },
];

type Handle = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "w" | "e" | "new";

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const round = (c: Crop): Crop => ({ x: +c.x.toFixed(4), y: +c.y.toFixed(4), w: +c.w.toFixed(4), h: +c.h.toFixed(4) });
const isFull = (c: Crop) => c.x <= 0.0005 && c.y <= 0.0005 && c.w >= 0.999 && c.h >= 0.999;

/**
 * Drag a rectangle over the raw screen frame to crop the screen recording. Drag inside to move it,
 * drag a corner or edge to resize, drag outside it to draw a new one.
 */
export function CropPicker({ video, crop, onChange }: { video: HTMLVideoElement | null; crop: Crop | undefined; onChange: (c: Crop | undefined, msg?: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const cur = crop ?? FULL;
  const cr = useRef(cur);
  cr.current = cur;
  const [ratio, setRatio] = useState("free");
  // `last` is the crop the drag has reached so far (the rendered one can lag a frame behind).
  const drag = useRef<{ h: Handle; px: number; py: number; start: Crop; last: Crop | null } | null>(null);

  const videoAspect = video && video.videoWidth ? video.videoWidth / video.videoHeight : 16 / 9;
  // A pixel aspect ratio as a ratio of normalized width to normalized height.
  const lockN = () => {
    const r = RATIOS.find((x) => x.value === ratio)?.r ?? 0;
    return r ? r / videoAspect : 0;
  };

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const c = ref.current;
      if (c && video && video.videoWidth) {
        const W = c.clientWidth * devicePixelRatio;
        const H = (W * video.videoHeight) / video.videoWidth;
        if (c.width !== Math.round(W) || c.height !== Math.round(H)) {
          c.width = Math.round(W);
          c.height = Math.round(H);
        }
        const ctx = c.getContext("2d")!;
        const k = cr.current;
        const r = { x: k.x * c.width, y: k.y * c.height, w: k.w * c.width, h: k.h * c.height };
        ctx.drawImage(video, 0, 0, c.width, c.height);
        ctx.fillStyle = "rgba(0,0,0,0.6)";
        ctx.beginPath();
        ctx.rect(0, 0, c.width, c.height);
        ctx.rect(r.x, r.y, r.w, r.h);
        ctx.fill("evenodd");
        const d = devicePixelRatio;
        ctx.strokeStyle = "#7c6cff";
        ctx.lineWidth = 2 * d;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        // rule of thirds
        ctx.strokeStyle = "rgba(255,255,255,0.25)";
        ctx.lineWidth = 1 * d;
        ctx.beginPath();
        for (const f of [1 / 3, 2 / 3]) {
          ctx.moveTo(r.x + r.w * f, r.y);
          ctx.lineTo(r.x + r.w * f, r.y + r.h);
          ctx.moveTo(r.x, r.y + r.h * f);
          ctx.lineTo(r.x + r.w, r.y + r.h * f);
        }
        ctx.stroke();
        ctx.fillStyle = "#fff";
        const s = 8 * d;
        for (const [hx, hy] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) ctx.fillRect(hx - s / 2, hy - s / 2, s, s);
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [video]);

  const toNorm = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1), rw: r.width, rh: r.height };
  };

  const hit = (x: number, y: number, rw: number, rh: number): Handle => {
    const k = cr.current;
    const tx = 10 / rw;
    const ty = 10 / rh;
    const L = Math.abs(x - k.x) < tx;
    const R = Math.abs(x - (k.x + k.w)) < tx;
    const T = Math.abs(y - k.y) < ty;
    const B = Math.abs(y - (k.y + k.h)) < ty;
    const inX = x > k.x - tx && x < k.x + k.w + tx;
    const inY = y > k.y - ty && y < k.y + k.h + ty;
    if (T && L) return "nw";
    if (T && R) return "ne";
    if (B && L) return "sw";
    if (B && R) return "se";
    if (!lockN()) {
      if (T && inX) return "n";
      if (B && inX) return "s";
      if (L && inY) return "w";
      if (R && inY) return "e";
    }
    if (x > k.x && x < k.x + k.w && y > k.y && y < k.y + k.h) return "move";
    return "new";
  };

  const CURSORS: Record<Handle, string> = { move: "move", nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", w: "ew-resize", e: "ew-resize", new: "crosshair" };

  const down = (e: React.PointerEvent) => {
    const p = toNorm(e);
    let h = hit(p.x, p.y, p.rw, p.rh);
    let start = cr.current;
    // With no crop yet the box is the whole frame, so there's no "outside" to draw from: dragging inside draws.
    if (h === "move" && isFull(start)) h = "new";
    if (h === "new") {
      start = { x: p.x, y: p.y, w: 0, h: 0 };
      h = "se";
    }
    try {
      ref.current!.setPointerCapture(e.pointerId);
    } catch {
      /* not an active pointer (synthetic event); dragging still works inside the frame */
    }
    drag.current = { h, px: p.x, py: p.y, start, last: null };
  };

  const move = (e: React.PointerEvent) => {
    const p = toNorm(e);
    const d = drag.current;
    if (!d) {
      ref.current!.style.cursor = CURSORS[hit(p.x, p.y, p.rw, p.rh)];
      return;
    }
    const s = d.start;
    const dx = p.x - d.px;
    const dy = p.y - d.py;
    let next: Crop;
    if (d.h === "move") {
      next = { ...s, x: clamp(s.x + dx, 0, 1 - s.w), y: clamp(s.y + dy, 0, 1 - s.h) };
    } else {
      // The edges that move with the pointer; the opposite ones stay put.
      let x1 = s.x, y1 = s.y, x2 = s.x + s.w, y2 = s.y + s.h;
      if (d.h.includes("w")) x1 = clamp(p.x, 0, x2 - MIN);
      if (d.h.includes("e")) x2 = clamp(p.x, x1 + MIN, 1);
      if (d.h.includes("n")) y1 = clamp(p.y, 0, y2 - MIN);
      if (d.h.includes("s")) y2 = clamp(p.y, y1 + MIN, 1);
      const lock = lockN();
      if (lock) {
        // Height follows width, anchored at the opposite corner, shrunk to stay in the frame.
        let w = x2 - x1;
        let h = w / lock;
        const maxH = d.h.includes("n") ? y2 : 1 - y1;
        if (h > maxH) {
          h = maxH;
          w = h * lock;
        }
        if (d.h.includes("w")) x1 = x2 - w;
        else x2 = x1 + w;
        if (d.h.includes("n")) y1 = y2 - h;
        else y2 = y1 + h;
      }
      next = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    d.last = round(next);
    cr.current = d.last;
    onChange(d.last);
  };

  const up = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const k = d.last;
    if (!k) return; // a click without a drag changes nothing
    if (isFull(k)) onChange(undefined, "Removed crop");
    else onChange(round(k), "Cropped screen");
  };

  const pickRatio = (v: string) => {
    setRatio(v);
    const r = RATIOS.find((x) => x.value === v)?.r ?? 0;
    if (!r) return;
    // Largest box of that shape inside the current crop, centred on it.
    const n = r / videoAspect;
    const k = cr.current;
    let w = k.w;
    let h = w / n;
    if (h > k.h) {
      h = k.h;
      w = h * n;
    }
    onChange(round({ x: k.x + (k.w - w) / 2, y: k.y + (k.h - h) / 2, w, h }), `Crop ${v}`);
  };

  const px = video && video.videoWidth ? `${Math.round(cur.w * video.videoWidth)}×${Math.round(cur.h * video.videoHeight)}` : "";

  return (
    <div className="focus-picker crop-picker">
      <canvas ref={ref} aria-label="Crop area: drag to draw or adjust the crop" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} style={{ touchAction: "none" }} />
      <div className="row small">
        <div className="segmented">
          {RATIOS.map((r) => (
            <button key={r.value} className={ratio === r.value ? "on" : ""} onClick={() => pickRatio(r.value)}>
              {r.label}
            </button>
          ))}
        </div>
        {crop && (
          <button className="ghost small" onClick={() => onChange(undefined, "Removed crop")}>
            Reset
          </button>
        )}
      </div>
      <p className="muted small">{crop ? `Showing ${px} of the recording. ` : ""}Drag on the frame to crop the screen recording. It applies to the whole video, including exports.</p>
    </div>
  );
}
