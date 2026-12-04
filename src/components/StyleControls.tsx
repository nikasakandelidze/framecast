import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { IconPlus, IconSpinner } from "./Icons";
import { BACKGROUND_PRESETS, type Aspect, type CameraStyle, type FrameStyle, type LayoutMode } from "../../shared/types";

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">
        {label}
        {hint && <em>{hint}</em>}
      </span>
      {children}
    </label>
  );
}

/** Measures the active child (`.on`) and positions a sliding indicator behind it. */
export function useIndicator(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({ opacity: 0 });
  const first = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const on = el.querySelector<HTMLElement>(":scope > .on");
      if (!on) return setStyle({ opacity: 0 });
      setStyle({
        opacity: 1,
        width: on.offsetWidth,
        height: on.offsetHeight,
        transform: `translate(${on.offsetLeft}px, ${on.offsetTop}px)`,
        transition: first.current ? "none" : undefined,
      });
      first.current = false;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [dep]);
  return { ref, style };
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void }) {
  const { ref, style } = useIndicator(value);
  return (
    <div className="segmented has-ind" ref={ref}>
      <span className="seg-ind" style={style} />
      {options.map((o) => (
        <button type="button" key={o.value} title={o.title} className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Tabs<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  const { ref, style } = useIndicator(value);
  return (
    <div className="tabs" ref={ref} role="tablist">
      <span className="tab-ind" style={{ ...style, height: undefined }} />
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={o.value === value} className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Slider({ value, min, max, step, onChange, onCommit, fmt }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; onCommit?: () => void; fmt?: (v: number) => string }) {
  return (
    <div className="slider">
      <input
        style={{ ["--fill" as string]: `${((value - min) / (max - min || 1)) * 100}%` }}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
      />
      <span>{fmt ? fmt(value) : value}</span>
    </div>
  );
}

const ASPECTS: { value: Aspect; label: string }[] = [
  { value: "16:9", label: "16:9" },
  { value: "9:16", label: "9:16" },
  { value: "1:1", label: "1:1" },
  { value: "4:3", label: "4:3" },
];

export function FrameControls({ style, onChange, onCommit }: { style: FrameStyle; onChange: (s: FrameStyle, commit?: string) => void; onCommit?: (msg: string) => void }) {
  const bg = style.background;
  return (
    <>
      <Field label="Aspect ratio" hint="how the video is framed">
        <Segmented value={style.aspect} options={ASPECTS} onChange={(aspect) => onChange({ ...style, aspect }, `Aspect ${aspect}`)} />
      </Field>
      <Field label="Background">
        <div className="swatches">
          {Object.entries(BACKGROUND_PRESETS).map(([name, p]) => (
            <button
              type="button"
              key={name}
              title={name}
              className={"swatch" + (bg.preset === name ? " on" : "")}
              style={{ background: `linear-gradient(${p.angle}deg, ${p.colors.join(",")})` }}
              onClick={() => onChange({ ...style, background: { preset: name, ...p } }, `Background ${name}`)}
            />
          ))}
          <span className="custom-colors" title="Custom gradient">
            {[0, 1].map((i) => (
              <input
                key={i}
                type="color"
                value={bg.colors[i] ?? bg.colors[0]}
                onChange={(e) => {
                  const colors = [...bg.colors];
                  if (colors.length < 2) colors.push(colors[0]);
                  colors[i] = e.target.value;
                  onChange({ ...style, background: { preset: "custom", colors: colors.slice(0, 2), angle: bg.angle } });
                }}
                onBlur={() => onCommit?.("Custom background")}
              />
            ))}
          </span>
        </div>
      </Field>
      <BackgroundImagePicker style={style} onChange={onChange} onCommit={onCommit} />
      <Field label="Padding">
        <Slider value={style.padding} min={0} max={0.2} step={0.005} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(padding) => onChange({ ...style, padding })} onCommit={() => onCommit?.("Padding")} />
      </Field>
      <Field label="Corner radius">
        <Slider value={style.radius} min={0} max={60} step={1} fmt={(v) => `${v}px`} onChange={(radius) => onChange({ ...style, radius })} onCommit={() => onCommit?.("Corner radius")} />
      </Field>
      <Field label="Shadow">
        <Slider value={style.shadow} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(shadow) => onChange({ ...style, shadow })} onCommit={() => onCommit?.("Shadow")} />
      </Field>
    </>
  );
}

function BackgroundImagePicker({ style, onChange, onCommit }: { style: FrameStyle; onChange: (s: FrameStyle, commit?: string) => void; onCommit?: (msg: string) => void }) {
  const bg = style.background;
  const [library, setLibrary] = useState<{ url: string; file: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.uploads().then(setLibrary).catch(() => {});
  }, []);

  const useImage = (url: string) => onChange({ ...style, background: { ...bg, preset: "image", image: url, blur: bg.blur ?? 0, dim: bg.dim ?? 0 } }, "Background image");

  const onFile = async (f?: File) => {
    if (!f) return;
    setErr(null);
    setBusy(true);
    try {
      const { url } = await api.uploadImage(f);
      setLibrary((l) => [{ url, file: url.split("/").pop()! }, ...l]);
      useImage(url);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <>
      <Field label="Background image" hint="your own wallpaper">
        <div
          className="bg-images"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            onFile(e.dataTransfer.files[0]);
          }}
        >
          <button type="button" className="bg-upload" onClick={() => fileRef.current?.click()} disabled={busy} title="Upload an image (or drop one here)">
            {busy ? <IconSpinner size={14} /> : <IconPlus size={15} />}
          </button>
          {library.slice(0, 11).map((img) => (
            <button
              type="button"
              key={img.url}
              className={"bg-thumb" + (bg.image === img.url ? " on" : "")}
              style={{ backgroundImage: `url(${img.url})` }}
              onClick={() => useImage(img.url)}
              title="Use this image"
            />
          ))}
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" hidden onChange={(e) => onFile(e.target.files?.[0])} />
        </div>
        {err && <span className="error-text small">{err}</span>}
      </Field>
      {bg.image && (
        <>
          <Field label="Image blur">
            <Slider value={bg.blur ?? 0} min={0} max={40} step={1} fmt={(v) => `${v}px`} onChange={(blur) => onChange({ ...style, background: { ...bg, blur } })} onCommit={() => onCommit?.("Background blur")} />
          </Field>
          <Field label="Image dim">
            <Slider value={bg.dim ?? 0} min={0} max={0.8} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(dim) => onChange({ ...style, background: { ...bg, dim } })} onCommit={() => onCommit?.("Background dim")} />
          </Field>
          <button
            type="button"
            className="ghost small remove-bg"
            onClick={() => {
              const { image: _i, ...rest } = bg;
              onChange({ ...style, background: { ...rest, preset: "custom" } }, "Removed background image");
            }}
          >
            Remove image (use gradient)
          </button>
        </>
      )}
    </>
  );
}

export const LAYOUT_OPTIONS: { value: LayoutMode; label: string; title: string }[] = [
  { value: "pip", label: "Bubble", title: "Screen with camera bubble" },
  { value: "screen", label: "Screen", title: "Screen only" },
  { value: "camera", label: "Camera", title: "Camera full frame" },
  { value: "split", label: "Split", title: "Side by side" },
];

export function CameraControls({ camera, onChange, onCommit }: { camera: CameraStyle; onChange: (c: CameraStyle, commit?: string) => void; onCommit?: (msg: string) => void }) {
  return (
    <>
      <Field label="Show camera">
        <Segmented
          value={camera.visible ? "on" : "off"}
          options={[
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          onChange={(v) => onChange({ ...camera, visible: v === "on" }, v === "on" ? "Camera on" : "Camera off")}
        />
      </Field>
      <Field label="Shape">
        <Segmented
          value={camera.shape}
          options={[
            { value: "circle", label: "Circle" },
            { value: "rounded", label: "Rounded" },
            { value: "square", label: "Square" },
          ]}
          onChange={(shape) => onChange({ ...camera, shape }, `Camera ${shape}`)}
        />
      </Field>
      <Field label="Position">
        <div className="corner-grid">
          {(["top-left", "top-right", "bottom-left", "bottom-right"] as const).map((p) => (
            <button type="button" key={p} className={camera.position === p ? "on" : ""} onClick={() => onChange({ ...camera, position: p }, `Camera ${p}`)} title={p}>
              <span className={"dot " + p} />
            </button>
          ))}
        </div>
      </Field>
      <Field label="Size">
        <Slider value={camera.size} min={0.1} max={0.5} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(size) => onChange({ ...camera, size })} onCommit={() => onCommit?.("Camera size")} />
      </Field>
      <Field label="Border">
        <div className="row">
          <Slider value={camera.border} min={0} max={12} step={1} fmt={(v) => `${v}px`} onChange={(border) => onChange({ ...camera, border })} onCommit={() => onCommit?.("Camera border")} />
          <input type="color" value={camera.borderColor} onChange={(e) => onChange({ ...camera, borderColor: e.target.value })} onBlur={() => onCommit?.("Border color")} />
        </div>
      </Field>
      <Field label="Mirror">
        <Segmented
          value={camera.mirror ? "on" : "off"}
          options={[
            { value: "on", label: "Mirrored" },
            { value: "off", label: "Normal" },
          ]}
          onChange={(v) => onChange({ ...camera, mirror: v === "on" }, "Mirror")}
        />
      </Field>
    </>
  );
}
