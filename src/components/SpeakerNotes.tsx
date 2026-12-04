import { useEffect, useRef, useState } from "react";
import { IconLock } from "./Icons";
import { createPortal } from "react-dom";
import { fmtTime } from "../../shared/types";

interface Props {
  script: string;
  setScript: (s: string) => void;
  recording: boolean;
  paused: boolean;
  elapsed: number;
  markers: number[];
  onMarker: () => void;
}

function copyStyles(target: Window) {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const style = target.document.createElement("style");
      style.textContent = Array.from(sheet.cssRules)
        .map((r) => r.cssText)
        .join("\n");
      target.document.head.appendChild(style);
    } catch {
      if (sheet.href) {
        const link = target.document.createElement("link");
        link.rel = "stylesheet";
        link.href = sheet.href;
        target.document.head.appendChild(link);
      }
    }
  }
}

function Teleprompter({ script, recording, paused, elapsed, markers, onMarker, popped }: Omit<Props, "setScript"> & { popped?: boolean }) {
  const [size, setSize] = useState(popped ? 26 : 20);
  return (
    <div className={"teleprompter" + (popped ? " popped" : "")}>
      <div className="tp-bar">
        <span className="tp-private"><IconLock size={11} /> Private · not recorded into the video</span>
        <div className="spacer" />
        <button className="small ghost" onClick={() => setSize((s) => Math.max(12, s - 2))} title="Smaller text">
          A−
        </button>
        <button className="small ghost" onClick={() => setSize((s) => Math.min(48, s + 2))} title="Bigger text">
          A+
        </button>
      </div>
      <div className="tp-text" style={{ fontSize: size }}>
        {script.trim() ? script : <span className="muted">No speaker notes. Write some before you record.</span>}
      </div>
      {recording && (
        <div className="tp-foot">
          <span className={"rec-timer" + (paused ? " paused" : "")}>
            <span className="rec-dot" /> {fmtTime(elapsed)}
          </span>
          <div className="spacer" />
          <span className="muted small">{markers.length} marker{markers.length === 1 ? "" : "s"}</span>
          <button className="small" onClick={onMarker} title="Drop a private marker at this moment (M)">
            ⚑ Marker
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Speaker notes for the recorder. They live only in this page (or a floating pop-out window),
 * never in the composited video. Tip: share a window or tab rather than the entire screen
 * so the notes window itself isn't captured.
 */
export function SpeakerNotes(props: Props) {
  const [pip, setPip] = useState<Window | null>(null);
  const markerRef = useRef(props.onMarker);
  markerRef.current = props.onMarker;
  const recordingRef = useRef(props.recording);
  recordingRef.current = props.recording;

  const popOut = async () => {
    const dpip = (window as any).documentPictureInPicture;
    let w: Window | null = null;
    try {
      w = dpip ? await dpip.requestWindow({ width: 440, height: 560 }) : window.open("", "demo-studio-notes", "width=440,height=600");
    } catch {
      w = window.open("", "demo-studio-notes", "width=440,height=600");
    }
    if (!w) return;
    w.document.title = "Speaker notes";
    copyStyles(w);
    w.document.body.className = "pip-body";
    w.addEventListener("pagehide", () => setPip(null));
    w.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "m" && recordingRef.current) markerRef.current();
    });
    setPip(w);
  };

  useEffect(() => () => pip?.close(), [pip]);

  return (
    <section className="speaker-notes">
      <h3>
        Speaker notes <span className="private-tag"><IconLock size={10} /> private</span>
      </h3>
      {!props.recording ? (
        <textarea
          rows={6}
          value={props.script}
          onChange={(e) => props.setScript(e.target.value)}
          placeholder={"Talking points, script, things to show…\nOnly you see these — they never appear in the video."}
        />
      ) : (
        <Teleprompter {...props} />
      )}
      <div className="row small notes-actions">
        <button className="small" onClick={pip ? () => pip.close() : popOut}>
          {pip ? "Close pop-out" : "⧉ Pop out notes"}
        </button>
        <span className="muted">Press M while recording to drop a marker.</span>
      </div>
      <p className="muted small">To keep notes out of the recording, share a window or tab instead of the entire screen.</p>
      {pip && createPortal(<Teleprompter {...props} popped />, pip.document.body)}
    </section>
  );
}
