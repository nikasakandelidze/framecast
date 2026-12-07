import { useState } from "react";
import { fmtTime, LIMITS, type EditState, type Project, type TextStyle } from "../../shared/types";
import type { Selection } from "./Timeline";
import { CameraControls, Field, FrameControls, LAYOUT_OPTIONS, Segmented, Slider, Tabs } from "./StyleControls";
import { IconArrowLeft, IconLayout, IconMic, IconPlay, IconRestore, IconScissors, IconSparkle, IconTrash, IconType, IconZoom } from "./Icons";
import { Avatar } from "./NotesPanel";
import { FocusPicker } from "./FocusPicker";
import { CropPicker } from "./CropPicker";
import { ConnectClaude } from "./ConnectClaude";
import { NotesPanel } from "./NotesPanel";

interface Props {
  project: Project;
  edit: EditState;
  selection: Selection;
  onSelect: (s: Selection) => void;
  onLocal: (e: EditState) => void;
  onCommit: (e: EditState, msg: string) => void;
  screenVideo: HTMLVideoElement | null;
  tab: string;
  setTab: (t: string) => void;
  onSeek: (t: number) => void;
  focusNoteId: string | null;
  onCompose: () => void;
  onRecordVoice: () => void;
  onImportVoice: () => void;
  onPreview: (t: number) => void;
  voiceBusy: boolean;
}

function TimeInputs({ start, end, onChange }: { start: number; end: number; onChange: (s: number, e: number) => void }) {
  return (
    <div className="row">
      <Field label="Start">
        <input type="number" step={0.1} value={+start.toFixed(2)} onChange={(e) => onChange(parseFloat(e.target.value) || 0, end)} />
      </Field>
      <Field label="End">
        <input type="number" step={0.1} value={+end.toFixed(2)} onChange={(e) => onChange(start, parseFloat(e.target.value) || 0)} />
      </Field>
    </div>
  );
}

export function Inspector({ project, edit, selection, onSelect, onLocal, onCommit, screenVideo, tab, setTab, onSeek, focusNoteId, onCompose, onRecordVoice, onImportVoice, onPreview, voiceBusy }: Props) {
  const [textDraft, setTextDraft] = useState<string | null>(null);

  const patchItem = (listKey: "zooms" | "cuts" | "layouts" | "texts" | "voices", id: string, patch: Record<string, unknown>, msg?: string) => {
    const list = (edit[listKey] as any[]).map((it) => (it.id === id ? { ...it, ...patch } : it));
    const next = { ...edit, [listKey]: list };
    if (msg) onCommit(next, msg);
    else onLocal(next);
  };
  const removeItem = (listKey: "zooms" | "cuts" | "layouts" | "texts" | "voices", id: string, what: string) => {
    onCommit({ ...edit, [listKey]: (edit[listKey] as any[]).filter((it) => it.id !== id) }, `Deleted ${what}`);
    onSelect(null);
  };

  if (selection) {
    const close = (
      <button className="icon-btn" onClick={() => onSelect(null)} data-tip="Back · esc" aria-label="Back">
        <IconArrowLeft size={15} />
      </button>
    );
    if (selection.kind === "zoom") {
      const z = edit.zooms.find((x) => x.id === selection.id);
      if (!z) return null;
      return (
        <div className="inspector slide-in" key={selection.id}>
          <div className="insp-head">
            {close}
            <span className="insp-icon zoom"><IconZoom size={14} /></span>
            <h3>Zoom</h3>
            <button className="danger small" onClick={() => removeItem("zooms", z.id, "zoom")}>
              <IconTrash size={13} /> Delete
            </button>
          </div>
          {project.hasScreen && <FocusPicker video={screenVideo} zoom={z} onChange={(p, msg) => patchItem("zooms", z.id, p, msg)} />}
          <Field label="Zoom amount">
            <Slider value={z.scale} min={LIMITS.zoomScale.min} max={LIMITS.zoomScale.max} step={0.05} fmt={(v) => `${v.toFixed(2)}×`} onChange={(scale) => patchItem("zooms", z.id, { scale })} onCommit={() => onCommit(edit, "Zoom amount")} />
          </Field>
          <Field label="Motion">
            <Segmented
              value={z.easing}
              options={[
                { value: "smooth", label: "Cinematic" },
                { value: "snappy", label: "Snappy" },
                { value: "linear", label: "Linear" },
              ]}
              onChange={(easing) => patchItem("zooms", z.id, { easing }, `Zoom motion ${easing}`)}
            />
          </Field>
          <TimeInputs start={z.start} end={z.end} onChange={(start, end) => patchItem("zooms", z.id, { start, end }, "Zoom timing")} />
        </div>
      );
    }
    if (selection.kind === "cut") {
      const c = edit.cuts.find((x) => x.id === selection.id);
      if (!c) return null;
      return (
        <div className="inspector slide-in" key={selection.id}>
          <div className="insp-head">
            {close}
            <span className="insp-icon cut"><IconScissors size={14} /></span>
            <h3>Cut</h3>
            <button className="danger small" onClick={() => removeItem("cuts", c.id, "cut")}>
              <IconRestore size={13} /> Restore
            </button>
          </div>
          <p className="muted small">This section ({(c.end - c.start).toFixed(1)}s) is removed from the final video. Drag its edges on the timeline to adjust.</p>
          <TimeInputs start={c.start} end={c.end} onChange={(start, end) => patchItem("cuts", c.id, { start, end }, "Cut timing")} />
        </div>
      );
    }
    if (selection.kind === "layout") {
      const l = edit.layouts.find((x) => x.id === selection.id);
      if (!l) return null;
      return (
        <div className="inspector slide-in" key={selection.id}>
          <div className="insp-head">
            {close}
            <span className="insp-icon layout"><IconLayout size={14} /></span>
            <h3>Layout segment</h3>
            <button className="danger small" onClick={() => removeItem("layouts", l.id, "layout")}>
              <IconTrash size={13} /> Delete
            </button>
          </div>
          <Field label="Layout">
            <Segmented value={l.mode} options={LAYOUT_OPTIONS} onChange={(mode) => patchItem("layouts", l.id, { mode }, `Layout ${mode}`)} />
          </Field>
          <TimeInputs start={l.start} end={l.end} onChange={(start, end) => patchItem("layouts", l.id, { start, end }, "Layout timing")} />
          <p className="muted small">Transitions between layouts animate automatically.</p>
        </div>
      );
    }
    if (selection.kind === "text") {
      const t = edit.texts.find((x) => x.id === selection.id);
      if (!t) return null;
      return (
        <div className="inspector slide-in" key={selection.id}>
          <div className="insp-head">
            {close}
            <span className="insp-icon text"><IconType size={14} /></span>
            <h3>Text</h3>
            <button className="danger small" onClick={() => removeItem("texts", t.id, "text")}>
              <IconTrash size={13} /> Delete
            </button>
          </div>
          <Field label="Style">
            <Segmented<TextStyle>
              value={t.style}
              options={[
                { value: "title", label: "Title" },
                { value: "lower-third", label: "Lower third" },
                { value: "caption", label: "Caption" },
                { value: "badge", label: "Badge" },
              ]}
              onChange={(style) => patchItem("texts", t.id, { style }, `Text style ${style}`)}
            />
          </Field>
          <Field label="Text">
            <textarea
              rows={2}
              value={textDraft ?? t.text}
              onChange={(e) => {
                setTextDraft(e.target.value);
                patchItem("texts", t.id, { text: e.target.value });
              }}
              onBlur={() => {
                setTextDraft(null);
                onCommit(edit, "Edited text");
              }}
            />
          </Field>
          {(t.style === "title" || t.style === "lower-third") && (
            <Field label="Subtitle">
              <input value={t.subtitle ?? ""} onChange={(e) => patchItem("texts", t.id, { subtitle: e.target.value })} onBlur={() => onCommit(edit, "Edited subtitle")} />
            </Field>
          )}
          <TimeInputs start={t.start} end={t.end} onChange={(start, end) => patchItem("texts", t.id, { start, end }, "Text timing")} />
        </div>
      );
    }
    if (selection.kind === "voice") {
      const v = edit.voices.find((x) => x.id === selection.id);
      if (!v) return null;
      const nudge = (d: number) => {
        const start = Math.max(0, +(v.start + d).toFixed(3));
        patchItem("voices", v.id, { start, end: +(v.end + (start - v.start)).toFixed(3) }, d < 0 ? "Voice clip earlier" : "Voice clip later");
      };
      return (
        <div className="inspector slide-in" key={selection.id}>
          <div className="insp-head">
            {close}
            <span className="insp-icon voice"><IconMic size={14} /></span>
            <h3>Voice clip</h3>
            <button className="danger small" onClick={() => removeItem("voices", v.id, "voice clip")}>
              <IconTrash size={13} /> Delete
            </button>
          </div>
          <button onClick={() => onPreview(Math.max(edit.trim.start, v.start - 1.5))}>
            <IconPlay size={13} /> Play from just before it
          </button>
          <Field label="Sync" hint="move it to match your lips">
            <div className="row nudge">
              <button onClick={() => nudge(-0.1)}>−0.1s</button>
              <button onClick={() => nudge(-1 / 30)}>−1 frame</button>
              <button onClick={() => nudge(1 / 30)}>+1 frame</button>
              <button onClick={() => nudge(0.1)}>+0.1s</button>
            </div>
          </Field>
          <Field label="Original sound">
            <Segmented
              value={v.mode}
              options={[
                { value: "replace", label: "Muted" },
                { value: "mix", label: "Mixed in" },
              ]}
              onChange={(mode) => patchItem("voices", v.id, { mode }, mode === "replace" ? "Voice clip replaces the sound" : "Voice clip mixed in")}
            />
          </Field>
          <p className="muted small">{v.mode === "replace" ? "The recording's own sound is muted while this clip plays." : "The clip plays on top of the recording's own sound."}</p>
          <Field label="Volume">
            <Slider value={v.gain} min={0} max={2} step={0.05} fmt={(g) => `${Math.round(g * 100)}%`} onChange={(gain) => patchItem("voices", v.id, { gain })} onCommit={() => onCommit(edit, "Voice clip volume")} />
          </Field>
          <TimeInputs
            start={v.start}
            end={v.end}
            onChange={(start, end) => patchItem("voices", v.id, start !== v.start ? { start, end: +(v.end + (start - v.start)).toFixed(3) } : { end }, "Voice clip timing")}
          />
          <p className="muted small">Drag the clip on the timeline to move it; drag its edges to trim it.</p>
        </div>
      );
    }
  }

  const set = <K extends keyof EditState>(k: K, v: EditState[K], msg?: string) => {
    const next = { ...edit, [k]: v };
    if (msg) onCommit(next, msg);
    else onLocal(next);
  };

  const openNotes = edit.notes.filter((n) => !n.done).length;
  return (
    <div className="inspector">
      <Tabs
        value={tab}
        onChange={setTab}
        options={[
          { value: "frame", label: "Frame" },
          { value: "camera", label: "Camera" },
          { value: "audio", label: "Audio" },
          { value: "notes", label: <>Comments{openNotes > 0 && <span className="badge">{openNotes}</span>}</> },
          { value: "claude", label: <><IconSparkle size={12} className="claude-mark" /> Claude</> },
        ]}
      />
      <div className="tab-panel" key={tab}>
      {tab === "frame" && (
        <>
          <Field label="Default layout">
            <Segmented value={edit.defaultLayout} options={LAYOUT_OPTIONS} onChange={(v) => set("defaultLayout", v, `Default layout ${v}`)} />
          </Field>
          {project.hasScreen && (
            <Field label="Crop screen">
              <CropPicker video={screenVideo} crop={edit.crop} onChange={(c, msg) => set("crop", c, msg)} />
            </Field>
          )}
          <FrameControls style={edit.style} onChange={(s, msg) => set("style", s, msg)} onCommit={(msg) => onCommit(edit, msg)} />
        </>
      )}
      {tab === "camera" &&
        (project.hasCamera ? (
          <CameraControls camera={edit.camera} onChange={(c, msg) => set("camera", c, msg)} onCommit={(msg) => onCommit(edit, msg)} />
        ) : (
          <p className="muted">This recording has no camera track.</p>
        ))}
      {tab === "audio" && (
        <>
          <Field label="Studio sound" hint="applied on export">
            <Segmented
              value={edit.audio.enhance ? "on" : "off"}
              options={[
                { value: "on", label: "Enhanced" },
                { value: "off", label: "Original" },
              ]}
              onChange={(v) => set("audio", { ...edit.audio, enhance: v === "on" }, v === "on" ? "Audio enhance on" : "Audio enhance off")}
            />
          </Field>
          <p className="muted small">Removes rumble and background hiss, evens out levels and normalizes loudness to −16 LUFS (podcast / YouTube standard).</p>
          <Field label="Volume">
            <Slider value={edit.audio.volume} min={0} max={2} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(volume) => set("audio", { ...edit.audio, volume })} onCommit={() => onCommit(edit, "Volume")} />
          </Field>
          <Field label="Voice clips" hint="re-record a line or add a voiceover">
            <div className="row">
              <button onClick={onRecordVoice} disabled={voiceBusy}>
                <IconMic size={13} /> Record at playhead
              </button>
              <button onClick={onImportVoice} disabled={voiceBusy}>
                Import audio…
              </button>
            </div>
          </Field>
          <p className="muted small">Recording plays two seconds before the playhead, then mutes the video and records your mic while the picture keeps playing, so you can speak in sync with your lips. Clips appear on the Voice lane.</p>
          {edit.voices.length > 0 && (
            <ul className="voice-list">
              {edit.voices.map((v) => (
                <li key={v.id}>
                  <button className="ghost" onClick={() => onSelect({ kind: "voice", id: v.id })}>
                    <IconMic size={12} /> {fmtTime(v.start)}–{fmtTime(v.end)}
                  </button>
                  <span className="muted small">{v.mode === "replace" ? "replaces sound" : "mixed in"}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {tab === "notes" && <NotesPanel project={project} edit={edit} onLocal={onLocal} onCommit={onCommit} onSeek={onSeek} focusId={focusNoteId} onCompose={onCompose} />}
      {tab === "claude" && (
        <>
          <section className="activity">
            <h3>Activity</h3>
            {project.activity.length === 0 && <p className="muted small">No edits yet.</p>}
            <ul>
              {project.activity.slice(0, 30).map((a, i) => (
                <li key={a.at + ":" + i} className={a.source} style={{ ["--i" as string]: Math.min(i, 12) }}>
                  <Avatar author={a.source === "claude" ? "claude" : "user"} size={20} />
                  <span>{a.message}</span>
                  <span className="muted small">{new Date(a.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                </li>
              ))}
            </ul>
          </section>
          <ConnectClaude compact />
          <p className="muted small">
            Project id: <code>{project.id}</code> · trimmed {fmtTime(edit.trim.start)}–{fmtTime(edit.trim.end)}
          </p>
        </>
      )}
      </div>
    </div>
  );
}
