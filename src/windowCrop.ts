// "Crop to a window": record the entire screen (so overlays from other apps, like a
// pointer, are included) and cut each frame down to one window, following it as it moves.
//
// Frames are cropped with WebCodecs (`new VideoFrame(frame, { visibleRect })`) through
// insertable streams, so nothing is redrawn and it keeps running while the tab is in the
// background (a canvas + requestAnimationFrame would stall when the browser window is hidden).

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface DisplayInfo {
  id: number;
  bounds: Rect;
  pixelWidth: number;
  pixelHeight: number;
  main: boolean;
}
export interface WindowInfo {
  id: number;
  app: string;
  title: string;
  bounds: Rect;
}

export async function listWindows(): Promise<{ displays: DisplayInfo[]; windows: WindowInfo[]; screenAccess?: boolean }> {
  const r = await fetch("/api/windows");
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText);
  return r.json();
}

export function windowLabel(w: WindowInfo) {
  return `${w.app}${w.title ? ` — ${w.title}` : ""} (${Math.round(w.bounds.w)}×${Math.round(w.bounds.h)})`;
}

export function cropSupported() {
  const g = globalThis as any;
  return typeof g.MediaStreamTrackProcessor === "function" && typeof g.MediaStreamTrackGenerator === "function";
}

/** The display a window is mostly on (by its centre). */
function displayFor(b: Rect, displays: DisplayInfo[]): DisplayInfo | undefined {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  return displays.find((d) => cx >= d.bounds.x && cx < d.bounds.x + d.bounds.w && cy >= d.bounds.y && cy < d.bounds.y + d.bounds.h) ?? displays.find((d) => d.main) ?? displays[0];
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Returns a stream whose video is `screen`'s video cropped to the window (plus `screen`'s audio).
 * The crop keeps the window's size from the first frame and follows its position; a window that
 * is resized keeps that size, anchored at its top-left corner. `stop()` ends the crop but leaves
 * `screen` running.
 */
export function cropToWindow(screen: MediaStream, win: WindowInfo, displays: DisplayInfo[], onProblem: (msg: string | null) => void) {
  const g = globalThis as any;
  // A copy of the screen track, so ending the crop never ends the shared screen itself.
  const raw = screen.getVideoTracks()[0].clone();
  const processor = new g.MediaStreamTrackProcessor({ track: raw });
  const generator: MediaStreamTrack & { writable: WritableStream } = new g.MediaStreamTrackGenerator({ kind: "video" });
  const reader: ReadableStreamDefaultReader<VideoFrame> = processor.readable.getReader();
  const writer = generator.writable.getWriter();

  let bounds = win.bounds;
  const display = displayFor(bounds, displays);
  let size: { w: number; h: number } | null = null;
  let stopped = false;
  let warned: string | null = "";

  const es = new EventSource(`/api/windows/${win.id}/bounds`);
  es.onmessage = (e) => {
    let d: any;
    try {
      d = JSON.parse(e.data);
    } catch {
      return;
    }
    if (d.gone) {
      onProblem("The window you're cropping to was closed; the crop stays where it last was.");
      es.close();
    } else bounds = d;
  };

  const warn = (msg: string | null) => {
    if (msg !== warned) onProblem((warned = msg));
  };

  (async () => {
    while (!stopped) {
      const { value: frame, done } = await reader.read();
      if (done || !frame) break;
      if (stopped) {
        frame.close();
        break;
      }
      const vr = frame.visibleRect ?? { x: 0, y: 0, width: frame.codedWidth, height: frame.codedHeight };
      if (!display) {
        try {
          await writer.write(frame);
        } catch {
          frame.close();
          break;
        }
        continue;
      }
      // The shared screen should be the display the window is on: same aspect ratio.
      const db = display.bounds;
      if (Math.abs(vr.width / vr.height - db.w / db.h) > 0.02) {
        warn("Share the entire screen the window is on — the shared screen doesn't match it.");
      } else warn(null);
      const scale = vr.width / db.w;
      size ??= { w: Math.min(even(bounds.w * scale), vr.width - (vr.width % 2)), h: Math.min(even(bounds.h * scale), vr.height - (vr.height % 2)) };
      // Even offsets, kept inside the frame (a window partly off-screen pins the crop to the edge).
      const pos = (v: number, max: number) => Math.min(max - (max % 2), Math.max(0, Math.floor(v / 2) * 2));
      const x = vr.x + pos((bounds.x - db.x) * scale, vr.width - size.w);
      const y = vr.y + pos((bounds.y - db.y) * scale, vr.height - size.h);
      let out: VideoFrame;
      try {
        out = new VideoFrame(frame, { visibleRect: { x, y, width: size.w, height: size.h }, displayWidth: size.w, displayHeight: size.h } as any);
      } catch {
        out = frame.clone();
      }
      frame.close();
      try {
        await writer.write(out);
      } catch {
        out.close();
        break;
      }
    }
  })().catch(() => {
    // The source track ended or the crop was stopped mid-read; nothing to clean up beyond stop().
  });

  const stream = new MediaStream([generator, ...screen.getAudioTracks()]);
  return {
    stream,
    size: () => size,
    stop() {
      stopped = true;
      es.close();
      reader.cancel().catch(() => {});
      raw.stop();
      generator.stop();
    },
  };
}
