import { useCallback, useEffect, useRef, useState } from "react";
import { IconLock, IconMinus, IconPause, IconPlay, IconPlus, IconSkipBack, IconSpinner, IconX } from "./Icons";
import { Field, Segmented, Slider } from "./StyleControls";

/**
 * Teleprompter. The prompter itself is a native macOS panel (Notch Prompter's, see
 * server/prompter/) that sits under the camera notch or floats over any app, and is hidden from
 * all screen capture, so it never shows up in the recording. Everything else lives here: the
 * script, showing and hiding it, playback and all of its settings.
 */

interface PrompterSettings {
  mode: "notch" | "floating";
  speedLevel: number;
  fontSize: number;
  lineSpacing: number;
  textColor: string;
  accentColor: string;
  centerText: boolean;
  mirror: boolean;
  notchWidth: number;
  notchHeight: number;
  floatingOpacity: number;
  countdown: number;
  pauseOnHover: boolean;
  /** Show and start scrolling when recording starts, pause with it, hide when it ends. */
  followRecording: boolean;
}

const DEFAULTS: PrompterSettings = {
  mode: "notch",
  speedLevel: 6,
  fontSize: 22,
  lineSpacing: 6,
  textColor: "#FFFFFF",
  accentColor: "#5AC8FA",
  centerText: false,
  mirror: false,
  notchWidth: 460,
  notchHeight: 150,
  floatingOpacity: 0.88,
  countdown: 3,
  pauseOnHover: true,
  followRecording: true,
};

interface PrompterStatus {
  active: boolean;
  paused: boolean;
  countdown: number | null;
  ended: boolean;
  speedLevel: number;
  progress: number;
  cue: number;
  cues: string[];
  remaining: number;
  mode: "notch" | "floating";
  hasNotch: boolean;
  shortcutsInUse: string[];
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const SETTINGS_KEY = "framecast.prompter";
function loadSettings(): PrompterSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

const SHORTCUTS: [string, string][] = [
  ["⌃⌥Space", "Start / pause"],
  ["⌃⌥↑ / ⌃⌥↓", "Faster / slower"],
  ["⌃⌥→ / ⌃⌥←", "Next / previous section"],
  ["⌃⌥R", "Back to start"],
  ["⌃⌥Esc", "Hide"],
];

/** Words read aloud (section headings and --- dividers don't count), ~140 wpm like Notch Prompter. */
function readTime(script: string) {
  const words = script
    .split("\n")
    .filter((l) => !/^\s*#+(\s|$)/.test(l) && !/^\s*([-*=_])\1{2,}\s*$/.test(l))
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
  return { words, secs: Math.round((words / 140) * 60) };
}

function usePrompter() {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<PrompterStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/prompter")
      .then((r) => r.json())
      .then((d) => setSupported(!!d.supported))
      .catch(() => setSupported(false));
    const es = new EventSource("/api/prompter/events");
    es.onmessage = (e) => {
      const d = JSON.parse(e.data);
      setRunning(d.running);
      setStatus(d.status);
    };
    return () => es.close();
  }, []);

  const send = useCallback(async (cmd: string, extra: Record<string, unknown> = {}) => {
    setError(null);
    const slow = cmd === "start" || cmd === "toggle";
    if (slow) setBusy(true); // the first start compiles the helper
    try {
      const r = await fetch("/api/prompter", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cmd, ...extra }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText);
    } catch (e: any) {
      setError(e.message);
    } finally {
      if (slow) setBusy(false);
    }
  }, []);

  return { supported, running, status, error, busy, send };
}

interface Props {
  script: string;
  setScript: (s: string) => void;
  recording: boolean;
  paused: boolean;
}

export function SpeakerNotes({ script, setScript, recording, paused }: Props) {
  const { supported, running, status, error, busy, send } = usePrompter();
  const [settings, setSettings] = useState(loadSettings);
  const [showSettings, setShowSettings] = useState(false);
  const active = !!status?.active;
  const set = (p: Partial<PrompterSettings>) => setSettings((s) => ({ ...s, ...p }));

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }, [settings]);

  // Live-apply settings and script edits to the prompter while it's running.
  const sentAt = useRef(0);
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => {
      sentAt.current = performance.now();
      send("update", { settings });
    }, 120);
    return () => clearTimeout(t);
  }, [settings, running, send]);
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => send("update", { text: script }), 300);
    return () => clearTimeout(t);
  }, [script, running, send]);

  // Speed changed on the panel or with ⌃⌥↑/↓: keep the web setting in step.
  useEffect(() => {
    if (!status || status.speedLevel === settings.speedLevel) return;
    if (performance.now() - sentAt.current < 600) return; // our own change hasn't landed yet
    setSettings((s) => ({ ...s, speedLevel: status.speedLevel }));
  }, [status?.speedLevel]); // eslint-disable-line react-hooks/exhaustive-deps

  const show = () => send("start", { text: script, settings });

  // Follow the recording: start from the top when it starts, pause with it, hide when it ends.
  const prev = useRef({ recording, paused });
  useEffect(() => {
    const was = prev.current;
    prev.current = { recording, paused };
    if (!settings.followRecording || !script.trim() || supported === false) return;
    if (recording && !was.recording) send("start", { text: script, settings, countdown: 0 });
    else if (!recording && was.recording) send("stop");
    else if (recording && paused !== was.paused) send(paused ? "pause" : "resume");
  }, [recording, paused]); // eslint-disable-line react-hooks/exhaustive-deps

  const { words, secs } = readTime(script);
  const hasScript = words > 0;

  return (
    <section className="speaker-notes prompter">
      <h3>
        Teleprompter <span className="private-tag"><IconLock size={10} /> hidden from recording</span>
      </h3>
      <textarea
        rows={7}
        value={script}
        onChange={(e) => setScript(e.target.value)}
        placeholder={"Paste or write your script…\n\n# Intro\nStart a section with a # heading or a --- line.\n\nOnly you see it. It never appears in the video."}
      />
      <div className="row small prompter-meta">
        <span className="muted">{hasScript ? `${words} words · ≈ ${mmss(secs)} to read` : "No script yet"}</span>
        <div className="spacer" />
        {status && status.cues.length > 1 && <span className="muted">{status.cues.length} sections</span>}
      </div>

      {supported === false ? (
        <p className="muted small">The teleprompter needs macOS (it runs as a small native window next to your camera).</p>
      ) : (
        <>
          <div className="prompter-main">
            {active ? (
              <button className="small" onClick={() => send("stop")}>
                <IconX size={12} /> Hide prompter
              </button>
            ) : (
              <button className="small primary" onClick={show} disabled={!hasScript || busy || supported === null}>
                {busy ? <IconSpinner size={12} /> : <IconPlay size={11} />} Show prompter
              </button>
            )}
            <Segmented
              value={settings.mode}
              options={[
                { value: "notch", label: "Notch", title: "Grows out of the camera notch (top of the screen on Macs without one)" },
                { value: "floating", label: "Floating", title: "A window you can drag and resize anywhere" },
              ]}
              onChange={(mode) => set({ mode })}
            />
          </div>
          {busy && !running && <p className="muted small">Starting the teleprompter… the first time takes a few seconds to build.</p>}
          {error && <p className="tp-error small">{error}</p>}

          {active && status && (
            <div className="prompter-live">
              <div className="prompter-progress">
                <div style={{ width: `${Math.round(status.progress * 100)}%` }} />
              </div>
              <div className="prompter-transport">
                <button className="icon-btn" onClick={() => send("restart")} data-tip="Back to start (⌃⌥R)" aria-label="Back to start">
                  <IconSkipBack size={14} />
                </button>
                <button className="icon-btn" onClick={() => send("slower")} data-tip="Slower (⌃⌥↓)" aria-label="Slower">
                  <IconMinus size={14} />
                </button>
                <button className="icon-btn big" onClick={() => send("toggle")} data-tip="Pause / resume (⌃⌥Space)" aria-label={status.paused ? "Resume" : "Pause"}>
                  {status.paused || status.countdown != null ? <IconPlay size={14} /> : <IconPause size={14} />}
                </button>
                <button className="icon-btn" onClick={() => send("faster")} data-tip="Faster (⌃⌥↑)" aria-label="Faster">
                  <IconPlus size={14} />
                </button>
                <span className="prompter-speed" title="Speed level (1–15) and time left">
                  <b>{status.speedLevel}</b>
                  <small>{mmss(status.remaining)}</small>
                </span>
                <div className="spacer" />
                <span className="prompter-state small">
                  {status.countdown != null ? `Starting in ${status.countdown}` : status.ended ? "End" : status.paused ? "Paused" : "Scrolling"}
                </span>
              </div>
              {status.cues.length > 1 && (
                <div className="prompter-cues">
                  {status.cues.map((c, i) => (
                    <button key={i} className={"chip" + (i === status.cue ? " on" : "")} onClick={() => send("jump", { index: i })} title="Jump to this section">
                      {c}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <button className="small ghost prompter-toggle" onClick={() => setShowSettings((v) => !v)}>
            {showSettings ? "▾" : "▸"} Prompter settings
          </button>
          {showSettings && (
            <div className="prompter-settings">
              <Field label="Speed">
                <Slider value={settings.speedLevel} min={1} max={15} step={1} onChange={(speedLevel) => set({ speedLevel })} />
              </Field>
              <Field label="Text size">
                <Slider value={settings.fontSize} min={12} max={56} step={1} onChange={(fontSize) => set({ fontSize })} fmt={(v) => `${v} pt`} />
              </Field>
              <Field label="Line spacing">
                <Slider value={settings.lineSpacing} min={0} max={24} step={1} onChange={(lineSpacing) => set({ lineSpacing })} />
              </Field>
              <div className="prompter-colors">
                <label>
                  <input type="color" value={settings.textColor} onChange={(e) => set({ textColor: e.target.value })} /> Text
                </label>
                <label>
                  <input type="color" value={settings.accentColor} onChange={(e) => set({ accentColor: e.target.value })} /> Accent
                </label>
              </div>
              {settings.mode === "notch" ? (
                <>
                  <Field label="Width">
                    <Slider value={settings.notchWidth} min={300} max={900} step={10} onChange={(notchWidth) => set({ notchWidth })} />
                  </Field>
                  <Field label="Height">
                    <Slider value={settings.notchHeight} min={80} max={420} step={5} onChange={(notchHeight) => set({ notchHeight })} />
                  </Field>
                </>
              ) : (
                <Field label="Background">
                  <Slider value={settings.floatingOpacity} min={0.4} max={1} step={0.02} onChange={(floatingOpacity) => set({ floatingOpacity })} fmt={(v) => `${Math.round(v * 100)}%`} />
                </Field>
              )}
              <Field label="Countdown" hint="Before it starts scrolling when you click Show. A recording uses its own countdown.">
                <Slider value={settings.countdown} min={0} max={10} step={1} onChange={(countdown) => set({ countdown })} fmt={(v) => (v ? `${v} s` : "Off")} />
              </Field>
              <div className="checks">
              <label>
                <input type="checkbox" checked={settings.followRecording} onChange={(e) => set({ followRecording: e.target.checked })} /> Follow the recording (start, pause and hide with it)
              </label>
              <label>
                <input type="checkbox" checked={settings.pauseOnHover} onChange={(e) => set({ pauseOnHover: e.target.checked })} /> Pause while the pointer is over it
              </label>
              <label>
                <input type="checkbox" checked={settings.centerText} onChange={(e) => set({ centerText: e.target.checked })} /> Center the text
              </label>
              <label>
                <input type="checkbox" checked={settings.mirror} onChange={(e) => set({ mirror: e.target.checked })} /> Mirror (for teleprompter glass)
              </label>
              </div>
              <button className="small ghost" onClick={() => setSettings(DEFAULTS)}>
                Reset settings
              </button>
            </div>
          )}

          <details className="prompter-keys small">
            <summary>Shortcuts (work in any app)</summary>
            <table>
              <tbody>
                {SHORTCUTS.map(([k, d]) => (
                  <tr key={k}>
                    <td>
                      <kbd>{k}</kbd>
                    </td>
                    <td className="muted">{d}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!!status?.shortcutsInUse.length && <p className="muted">Taken by another app: {status.shortcutsInUse.join(", ")}</p>}
          </details>
        </>
      )}
      <p className="muted small">Press M while recording to drop a marker.</p>
    </section>
  );
}
