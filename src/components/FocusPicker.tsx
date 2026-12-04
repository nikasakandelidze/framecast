import { useEffect, useRef, useState } from "react";
import type { Zoom } from "../../shared/types";

/** Click on the raw screen frame to choose where a zoom focuses (and where it pans to). */
export function FocusPicker({ video, zoom, onChange }: { video: HTMLVideoElement | null; zoom: Zoom; onChange: (z: Partial<Zoom>, msg: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [target, setTarget] = useState<"start" | "end">("start");
  const zr = useRef(zoom);
  zr.current = zoom;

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
        ctx.drawImage(video, 0, 0, c.width, c.height);
        ctx.fillStyle = "rgba(0,0,0,0.35)";
        ctx.fillRect(0, 0, c.width, c.height);
        const z = zr.current;
        const vw = c.width / z.scale;
        const vh = c.height / z.scale;
        const box = (x: number, y: number, color: string, dash: boolean) => {
          const bx = Math.min(Math.max(x * c.width - vw / 2, 0), c.width - vw);
          const by = Math.min(Math.max(y * c.height - vh / 2, 0), c.height - vh);
          ctx.save();
          ctx.drawImage(video, (bx / c.width) * video.videoWidth, (by / c.height) * video.videoHeight, (vw / c.width) * video.videoWidth, (vh / c.height) * video.videoHeight, bx, by, vw, vh);
          ctx.strokeStyle = color;
          ctx.lineWidth = 2 * devicePixelRatio;
          if (dash) ctx.setLineDash([6 * devicePixelRatio, 4 * devicePixelRatio]);
          ctx.strokeRect(bx, by, vw, vh);
          ctx.beginPath();
          ctx.arc(x * c.width, y * c.height, 5 * devicePixelRatio, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
          ctx.restore();
        };
        if (z.toX != null && z.toY != null) {
          box(z.toX, z.toY, "#f5a524", true);
          ctx.save();
          ctx.strokeStyle = "#f5a524";
          ctx.lineWidth = 1.5 * devicePixelRatio;
          ctx.beginPath();
          ctx.moveTo(z.x * c.width, z.y * c.height);
          ctx.lineTo(z.toX * c.width, z.toY * c.height);
          ctx.stroke();
          ctx.restore();
        }
        box(z.x, z.y, "#7c6cff", false);
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [video]);

  const click = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const x = +((e.clientX - r.left) / r.width).toFixed(3);
    const y = +((e.clientY - r.top) / r.height).toFixed(3);
    if (target === "end" || e.shiftKey) onChange({ toX: x, toY: y }, "Set zoom pan target");
    else onChange({ x, y }, "Set zoom focus");
  };

  const hasPan = zoom.toX != null;

  return (
    <div className="focus-picker">
      <canvas ref={ref} onClick={click} />
      <div className="row small">
        <div className="segmented">
          <button className={target === "start" ? "on" : ""} onClick={() => setTarget("start")}>
            ● Focus
          </button>
          <button className={target === "end" ? "on" : ""} onClick={() => setTarget("end")}>
            ◌ Pan to
          </button>
        </div>
        {hasPan && (
          <button className="ghost small" onClick={() => onChange({ toX: undefined, toY: undefined }, "Removed zoom pan")}>
            Remove pan
          </button>
        )}
      </div>
      <p className="muted small">Click the frame to aim the zoom. Choose “Pan to” (or shift-click) to glide the camera while zoomed.</p>
    </div>
  );
}
