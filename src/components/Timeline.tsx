import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { fmtTime, type EditState } from "../../shared/types";
import { timeStore, useTime } from "../timeStore";
import { IconComment, IconLayout, IconMic, IconMinus, IconPlus, IconRestore, IconScissors, IconSparkle, IconType, IconVideo, IconZoom } from "./Icons";

export type Kind = "zoom" | "cut" | "layout" | "text" | "voice";
export type Selection = { kind: Kind; id: string } | null;
export type Range = { start: number; end: number } | null;

const LIST: Record<Kind, keyof EditState> = { zoom: "zooms", cut: "cuts", layout: "layouts", text: "texts", voice: "voices" };
const LABEL_W = 96;
const SNAP_PX = 7;

interface Props {
  edit: EditState;
  duration: number;
  selection: Selection;
  onSelect: (s: Selection) => void;
  onLocal: (e: EditState) => void;
  onCommit: (e: EditState, msg: string) => void;
  onSeek: (t: number) => void;
  flashIds: Set<string>;
  onNoteClick: (id: string) => void;
  range: Range;
  onRange: (r: Range) => void;
  onCutRange: () => void;
  onKeepRange: () => void;
  onRestoreCut: (id: string) => void;
  onAddNoteAt: (t: number) => void;
  waveUrl?: string | null;
  focusNoteId?: string | null;
}

type Drag =
  | { type: "item"; kind: Kind; id: string; mode: "move" | "l" | "r"; x0: number; s0: number; e0: number; o0?: number; moved: boolean; snaps: number[] }
  | { type: "trim"; side: "l" | "r"; x0: number; v0: number; snaps: number[] }
  | { type: "scrub" }
  | { type: "range"; x0: number; t0: number; moved: boolean; snaps: number[] }
  | { type: "rangeEdge"; side: "l" | "r"; fixed: number; snaps: number[] }
  | { type: "note"; id: string; x0: number; t0: number; moved: boolean; snaps: number[] };

// ---------- waveform ----------
const waveCache = new Map<string, Promise<Float32Array | null>>();
function loadPeaks(url: string): Promise<Float32Array | null> {
  if (!waveCache.has(url)) {
    waveCache.set(
      url,
      (async () => {
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error(res.statusText);
          const buf = await res.arrayBuffer();
          // Browsers cap live AudioContexts, so close it even when decoding fails.
          const ctx = new AudioContext();
          const audio = await ctx.decodeAudioData(buf).finally(() => ctx.close());
          const data = audio.getChannelData(0);
          const N = 4000;
          const per = Math.max(1, Math.floor(data.length / N));
          const stride = Math.max(1, Math.floor(per / 64));
          const peaks = new Float32Array(N);
          let max = 0;
          for (let i = 0; i < N; i++) {
            let m = 0;
            const s = i * per;
            for (let j = 0; j < per && s + j < data.length; j += stride) m = Math.max(m, Math.abs(data[s + j]));
            peaks[i] = m;
            max = Math.max(max, m);
          }
          if (max > 0) for (let i = 0; i < N; i++) peaks[i] = Math.pow(peaks[i] / max, 0.7);
          return peaks;
        } catch {
          return null;
        }
      })(),
    );
  }
  return waveCache.get(url)!;
}

function Waveform({ url, width }: { url: string; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<Float32Array | null>(null);
  useEffect(() => {
    let alive = true;
    loadPeaks(url).then((p) => alive && setPeaks(p));
    return () => {
      alive = false;
    };
  }, [url]);
  useEffect(() => {
    const c = ref.current;
    if (!c || !peaks) return;
    const w = Math.min(16000, Math.max(1, Math.round(width)));
    const dpr = w > 6000 ? 1 : Math.min(2, devicePixelRatio);
    const h = 34;
    c.width = w * dpr;
    c.height = h * dpr;
    c.style.width = `${w}px`;
    const ctx = c.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "rgba(170,160,255,0.85)");
    grad.addColorStop(0.5, "rgba(140,128,255,0.65)");
    grad.addColorStop(1, "rgba(170,160,255,0.85)");
    ctx.fillStyle = grad;
    const bar = 2;
    const gap = 1;
    const mid = h / 2;
    for (let x = 0; x < w; x += bar + gap) {
      const i0 = Math.floor((x / w) * peaks.length);
      const i1 = Math.max(i0 + 1, Math.floor(((x + bar) / w) * peaks.length));
      let m = 0;
      for (let i = i0; i < i1 && i < peaks.length; i++) m = Math.max(m, peaks[i]);
      const bh = Math.max(1, m * (h - 6));
      ctx.beginPath();
      ctx.roundRect(x, mid - bh / 2, bar, bh, 1);
      ctx.fill();
    }
  }, [peaks, width]);
  return <canvas ref={ref} className={"wave" + (peaks ? " ready" : "")} />;
}

// ---------- playhead ----------
function Playhead({ pps, scrollRef }: { pps: number; scrollRef: React.RefObject<HTMLDivElement> }) {
  const t = useTime();
  const x = t * pps;
  // Keep the playhead in view while it moves (playback or keyboard nudges).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || document.body.dataset.dragging) return;
    const view = el.clientWidth - LABEL_W;
    if (x < el.scrollLeft || x > el.scrollLeft + view - 24) el.scrollLeft = Math.max(0, x - view * 0.15);
  }, [x, scrollRef]);
  return (
    <div className="playhead" style={{ transform: `translateX(${x}px)` }}>
      <div className="playhead-head" />
    </div>
  );
}

export const Timeline = memo(function Timeline({ edit, duration, selection, onSelect, onLocal, onCommit, onSeek, flashIds, onNoteClick, range, onRange, onCutRange, onKeepRange, onRestoreCut, onAddNoteAt, waveUrl, focusNoteId }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef<HTMLDivElement>(null);
  const guideRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);
  const pendingScroll = useRef<{ t: number; px: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const editRef = useRef(edit);
  editRef.current = edit;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth - LABEL_W - 16));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const D = Math.max(duration, 0.1);
  const pps = (Math.max(200, width) / D) * zoom;
  const inner = D * pps;
  const ppsRef = useRef(pps);
  ppsRef.current = pps;

  // Keep the time under the cursor fixed while zooming.
  useLayoutEffect(() => {
    const p = pendingScroll.current;
    const el = scrollRef.current;
    if (!p || !el) return;
    pendingScroll.current = null;
    el.scrollLeft = Math.max(0, p.t * pps - p.px);
  }, [pps]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left - LABEL_W;
      const t = (px + el.scrollLeft) / ppsRef.current;
      pendingScroll.current = { t, px };
      setZoom((z) => Math.max(1, Math.min(24, z * Math.exp(-e.deltaY * 0.01))));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const timeFromEvent = (clientX: number) => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(D, (clientX - r.left - LABEL_W + el.scrollLeft) / ppsRef.current));
  };

  const snapPoints = (excludeId?: string) => {
    const e = editRef.current;
    const pts = [timeStore.get(), e.trim.start, e.trim.end, 0, D];
    for (const k of ["zooms", "cuts", "layouts", "texts", "voices"] as const) for (const it of e[k] as { id: string; start: number; end: number }[]) if (it.id !== excludeId) pts.push(it.start, it.end);
    for (const n of e.notes) if (n.id !== excludeId) pts.push(n.time);
    return pts;
  };

  const showGuide = (t: number | null) => {
    const g = guideRef.current;
    if (!g) return;
    if (t == null) g.classList.remove("on");
    else {
      g.style.transform = `translateX(${t * ppsRef.current}px)`;
      g.classList.add("on");
    }
  };

  /** Snap a time (or several candidate edges, offset from it) to nearby points. */
  const snap = (t: number, snaps: number[], edges: number[] = [0]) => {
    const thr = SNAP_PX / ppsRef.current;
    let best: { d: number; to: number; at: number } | null = null;
    for (const off of edges)
      for (const p of snaps) {
        const d = Math.abs(t + off - p);
        if (d < thr && (!best || d < best.d)) best = { d, to: p - off, at: p };
      }
    showGuide(best ? best.at : null);
    return best ? best.to : t;
  };

  const beginDrag = (d: Drag) => {
    drag.current = d;
    document.body.dataset.dragging = "1";
    if (d.type !== "scrub") setDragging(true);
  };

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const cur = editRef.current;
      const pps = ppsRef.current;
      if (d.type === "scrub") return onSeek(timeFromEvent(e.clientX));
      if (d.type === "range") {
        if (Math.abs(e.clientX - d.x0) > 3) d.moved = true;
        if (!d.moved) return;
        const t = snap(timeFromEvent(e.clientX), d.snaps);
        onRange({ start: Math.min(d.t0, t), end: Math.max(d.t0, t) });
        onSeek(t);
        return;
      }
      if (d.type === "rangeEdge") {
        const t = snap(timeFromEvent(e.clientX), d.snaps);
        onRange({ start: Math.min(d.fixed, t), end: Math.max(d.fixed, t) });
        onSeek(t);
        return;
      }
      const dt = (e.clientX - d.x0) / pps;
      if (d.type === "note") {
        if (Math.abs(e.clientX - d.x0) > 2) d.moved = true;
        if (!d.moved) return;
        const time = +snap(Math.max(0, Math.min(D, d.t0 + dt)), d.snaps).toFixed(2);
        onLocal({ ...cur, notes: cur.notes.map((n) => (n.id === d.id ? { ...n, time } : n)) });
        return;
      }
      if (d.type === "trim") {
        const v = snap(Math.max(0, Math.min(D, d.v0 + dt)), d.snaps);
        const trim = { ...cur.trim };
        if (d.side === "l") trim.start = Math.min(v, trim.end - 0.5);
        else trim.end = Math.max(v, trim.start + 0.5);
        onLocal({ ...cur, trim });
        onSeek(d.side === "l" ? trim.start : trim.end);
        return;
      }
      if (Math.abs(e.clientX - d.x0) > 2) d.moved = true;
      if (!d.moved) return;
      const key = LIST[d.kind];
      const list = (cur[key] as { id: string; start: number; end: number }[]).map((it) => {
        if (it.id !== d.id) return it;
        let s = d.s0;
        let en = d.e0;
        if (d.mode === "move") {
          const len = d.e0 - d.s0;
          s = snap(Math.max(0, Math.min(D - len, d.s0 + dt)), d.snaps, [0, len]);
          s = Math.max(0, Math.min(D - len, s));
          en = s + len;
        } else if (d.mode === "l") s = Math.max(0, Math.min(d.e0 - 0.2, snap(d.s0 + dt, d.snaps)));
        else en = Math.min(D, Math.max(d.s0 + 0.2, snap(d.e0 + dt, d.snaps)));
        if (d.kind === "voice") {
          // A voice clip can't start before its audio does or run past its end: trimming its head moves
          // the point in the file it starts from.
          const v = it as unknown as { offset: number; fileDuration: number };
          const o0 = d.o0 ?? 0;
          if (d.mode === "l") s = Math.max(s, d.s0 - o0);
          const offset = d.mode === "l" ? o0 + (s - d.s0) : o0;
          en = Math.min(en, s + v.fileDuration - offset);
          return { ...it, start: +s.toFixed(3), end: +en.toFixed(3), offset: +offset.toFixed(3) };
        }
        return { ...it, start: +s.toFixed(3), end: +en.toFixed(3) };
      });
      onLocal({ ...cur, [key]: list });
    };
    const up = () => {
      const d = drag.current;
      drag.current = null;
      delete document.body.dataset.dragging;
      showGuide(null);
      setDragging(false);
      if (!d) return;
      if (d.type === "trim") onCommit(editRef.current, "Trimmed video");
      if (d.type === "range" && !d.moved) onRange(null);
      if (d.type === "note") {
        if (d.moved) onCommit({ ...editRef.current, notes: [...editRef.current.notes].sort((a, b) => a.time - b.time) }, "Moved comment");
        else onNoteClick(d.id);
      }
      if (d.type === "item" && d.moved) onCommit(editRef.current, `${d.mode === "move" ? "Moved" : "Trimmed"} ${d.kind === "voice" ? "voice clip" : d.kind}`);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  });

  const startItemDrag = (e: React.PointerEvent, kind: Kind, id: string, start: number, end: number, mode: "move" | "l" | "r") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    onSelect({ kind, id });
    const o0 = kind === "voice" ? editRef.current.voices.find((v) => v.id === id)?.offset : undefined;
    beginDrag({ type: "item", kind, id, mode, x0: e.clientX, s0: start, e0: end, o0, moved: false, snaps: snapPoints(id) });
  };

  const ICON: Record<Kind, JSX.Element> = {
    zoom: <IconZoom size={12} />,
    cut: <IconScissors size={12} />,
    layout: <IconLayout size={12} />,
    text: <IconType size={12} />,
    voice: <IconMic size={12} />,
  };

  const block = (kind: Kind, it: { id: string; start: number; end: number }, label: string, cls = "") => {
    const w = Math.max(6, (it.end - it.start) * pps);
    return (
      <div
        key={it.id}
        className={`block ${kind} ${cls} ${selection?.id === it.id ? "sel" : ""} ${flashIds.has(it.id) ? "flash" : ""}`}
        style={{ left: it.start * pps, width: w }}
        onPointerDown={(e) => startItemDrag(e, kind, it.id, it.start, it.end, "move")}
        onDoubleClick={kind === "cut" ? () => onRestoreCut(it.id) : undefined}
        title={kind === "cut" ? `Removed ${fmtTime(it.start)}–${fmtTime(it.end)} · drag edges to adjust` : `${label} · ${fmtTime(it.start)}–${fmtTime(it.end)}`}
      >
        <span className="h l" onPointerDown={(e) => startItemDrag(e, kind, it.id, it.start, it.end, "l")} />
        {w > 26 && (
          <span className="blabel">
            {ICON[kind]}
            {w > 54 && <span>{label}</span>}
          </span>
        )}
        {kind === "cut" && w > 24 && (
          <button
            className="restore-btn"
            title="Restore this part"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onRestoreCut(it.id);
            }}
          >
            <IconRestore size={11} />
          </button>
        )}
        <span className="h r" onPointerDown={(e) => startItemDrag(e, kind, it.id, it.start, it.end, "r")} />
      </div>
    );
  };

  const ticks: number[] = [];
  const step = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * pps > 80) ?? 300;
  for (let t = 0; t <= D + 1e-6; t += step) ticks.push(+t.toFixed(3));
  const minor = step / 4;

  const bg = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    onSelect(null);
    onRange(null);
    onSeek(timeFromEvent(e.clientX));
    beginDrag({ type: "scrub" });
  };

  // Video track: click to seek, drag to select a range to cut.
  const videoDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    onSelect(null);
    const t = timeFromEvent(e.clientX);
    onSeek(t);
    beginDrag({ type: "range", x0: e.clientX, t0: t, moved: false, snaps: snapPoints() });
  };

  const hover = (e: React.PointerEvent) => {
    const h = hoverRef.current;
    if (!h) return;
    const t = timeFromEvent(e.clientX);
    h.style.transform = `translateX(${t * pps}px)`;
    h.dataset.time = fmtTime(t);
    h.classList.add("on");
  };

  const lane = (icon: JSX.Element, name: string, cls: string) => (
    <div className={"tl-label " + cls}>
      <span className="lane-icon">{icon}</span>
      {name}
    </div>
  );

  const rangeLen = range ? range.end - range.start : 0;

  return (
    <div className={"timeline" + (dragging ? " is-dragging" : "")}>
      <div className="tl-scroll" ref={scrollRef} onPointerMove={hover} onPointerLeave={() => hoverRef.current?.classList.remove("on")}>
        <div className="tl-inner" style={{ width: inner + LABEL_W + 16 }}>
          <div className="tl-row ruler" onPointerDown={bg}>
            <div className="tl-label" />
            <div className="tl-track" style={{ width: inner }}>
              {ticks.map((t) => (
                <span key={t} className="tick" style={{ left: t * pps }}>
                  {fmtTime(t).replace(/\.0$/, "")}
                </span>
              ))}
              {minor * pps > 12 &&
                ticks.flatMap((t) => [1, 2, 3].map((k) => t + k * minor).filter((m) => m < D).map((m) => <span key={"m" + m} className="tick minor" style={{ left: m * pps }} />))}
            </div>
          </div>
          <div className="tl-row clip-row" onPointerDown={videoDown}>
            {lane(<IconVideo size={13} />, "Video", "video")}
            <div className="tl-track" style={{ width: inner }}>
              <div className="clip">{waveUrl && <Waveform url={waveUrl} width={inner} />}</div>
              <div className="trimmed" style={{ left: 0, width: edit.trim.start * pps }} />
              <div className="trimmed" style={{ left: edit.trim.end * pps, width: (D - edit.trim.end) * pps }} />
              <div
                className="trim-h l"
                style={{ left: edit.trim.start * pps }}
                title="Drag to trim the start ( [ )"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  beginDrag({ type: "trim", side: "l", x0: e.clientX, v0: edit.trim.start, snaps: snapPoints() });
                }}
              />
              <div
                className="trim-h r"
                style={{ left: edit.trim.end * pps - 12 }}
                title="Drag to trim the end ( ] )"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  beginDrag({ type: "trim", side: "r", x0: e.clientX, v0: edit.trim.end, snaps: snapPoints() });
                }}
              />
              {edit.cuts.map((c) => block("cut", c, `${(c.end - c.start).toFixed(1)}s`, "cut"))}
              {range && rangeLen > 0.01 && (
                <div className="range-sel" style={{ left: range.start * pps, width: rangeLen * pps }}>
                  <span
                    className="range-handle l"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      beginDrag({ type: "rangeEdge", side: "l", fixed: range.end, snaps: snapPoints() });
                    }}
                  />
                  <span
                    className="range-handle r"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      beginDrag({ type: "rangeEdge", side: "r", fixed: range.start, snaps: snapPoints() });
                    }}
                  />
                </div>
              )}
            </div>
          </div>
          {(edit.voices ?? []).length > 0 && (
            <div className="tl-row" onPointerDown={bg}>
              {lane(<IconMic size={13} />, "Voice", "voice")}
              <div className="tl-track" style={{ width: inner }}>
                {edit.voices.map((v) => block("voice", v, `${v.mode === "mix" ? "Mix" : "Voice"} ${(v.end - v.start).toFixed(1)}s`))}
              </div>
            </div>
          )}
          <div className="tl-row" onPointerDown={bg}>
            {lane(<IconZoom size={13} />, "Zooms", "zoom")}
            <div className="tl-track" style={{ width: inner }}>
              {edit.zooms.map((z) => block("zoom", z, `${z.scale.toFixed(1)}×${z.toX != null ? " pan" : ""}`))}
            </div>
          </div>
          <div className="tl-row" onPointerDown={bg}>
            {lane(<IconLayout size={13} />, "Layout", "layout")}
            <div className="tl-track" style={{ width: inner }}>
              {edit.layouts.map((l) => block("layout", l, l.mode, `mode-${l.mode}`))}
            </div>
          </div>
          <div className="tl-row" onPointerDown={bg}>
            {lane(<IconType size={13} />, "Text", "text")}
            <div className="tl-track" style={{ width: inner }}>
              {edit.texts.map((t) => block("text", t, t.text))}
            </div>
          </div>
          <div className="tl-row notes-row" onPointerDown={bg} onDoubleClick={(e) => onAddNoteAt(timeFromEvent(e.clientX))}>
            {lane(<IconComment size={13} />, "Comments", "notes")}
            <div className="tl-track" style={{ width: inner }}>
              {edit.notes.map((n) => (
                <div
                  key={n.id}
                  className={`note-pin ${n.done ? "done" : ""} ${n.author} ${flashIds.has(n.id) ? "flash" : ""} ${focusNoteId === n.id ? "focus" : ""}`}
                  style={{ left: n.time * pps }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    e.preventDefault();
                    beginDrag({ type: "note", id: n.id, x0: e.clientX, t0: n.time, moved: false, snaps: snapPoints(n.id) });
                  }}
                >
                  <span className="pin-avatar">{n.author === "claude" ? <IconSparkle size={10} /> : "Y"}</span>
                  <div className="pin-card">
                    <div className="pin-card-head">
                      <b>{n.author === "claude" ? "Claude" : "You"}</b>
                      <span className="ts">{fmtTime(n.time)}</span>
                      {n.done && <span className="pill">Resolved</span>}
                    </div>
                    <div className="pin-card-text">{n.text || <i className="muted">Empty comment</i>}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="tl-playhead-layer" style={{ left: LABEL_W }}>
            <div ref={guideRef} className="snap-guide" />
            <div ref={hoverRef} className="hover-line" />
            <Playhead pps={pps} scrollRef={scrollRef} />
          </div>
          {range && rangeLen > 0.01 && (
            <div className="range-bar-layer" style={{ left: LABEL_W + range.start * pps, width: rangeLen * pps }}>
              <div className="range-bar" onPointerDown={(e) => e.stopPropagation()}>
                <span className="range-len">{rangeLen.toFixed(1)}s</span>
                <button className="danger-solid" onClick={onCutRange} title="Remove this part (⌫ or C)">
                  <IconScissors size={13} /> Cut
                </button>
                <button onClick={onKeepRange} title="Trim everything outside this part">
                  Keep only this
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="tl-footer">
        <span className="tl-hint">
          Drag on <b>Video</b> to select <kbd>⌫</kbd> cut · <kbd>I</kbd> <kbd>O</kbd> in/out · <kbd>[</kbd> <kbd>]</kbd> trim · <kbd>N</kbd> comment · <kbd>⌘</kbd> scroll to zoom
        </span>
        <div className="spacer" />
        <div className="tl-zoom">
          <button className="icon-btn" onClick={() => setZoom((z) => Math.max(1, z / 1.5))} aria-label="Zoom out">
            <IconMinus size={13} />
          </button>
          <input type="range" min={1} max={24} step={0.1} value={zoom} onChange={(e) => setZoom(parseFloat(e.target.value))} style={{ ["--fill" as string]: `${((zoom - 1) / 23) * 100}%` }} />
          <button className="icon-btn" onClick={() => setZoom((z) => Math.min(24, z * 1.5))} aria-label="Zoom in">
            <IconPlus size={13} />
          </button>
        </div>
      </div>
    </div>
  );
});
