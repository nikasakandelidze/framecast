import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePresence } from "./Toaster";
import { IconCheck, IconDownload, IconExport, IconSparkle, IconX } from "./Icons";
import { fmtTime, outputDuration, type EditState, type Project } from "../../shared/types";
import { exportVideo, type ExportOpts } from "../exporter";
import { outputSize } from "../render";

interface Props {
  project: Project;
  edit: EditState;
  onClose: () => void;
  initial?: ExportOpts & { byClaude?: boolean };
}

/** Animated modal shell. `onExited` fires after the close animation. */
export function Modal({ open, onClose, onExited, children, className = "", locked }: { open: boolean; onClose: () => void; onExited?: () => void; children: ReactNode; className?: string; locked?: boolean }) {
  const { mounted, leaving } = usePresence(open, 200);
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !mounted) onExited?.();
    was.current = mounted;
  }, [mounted, onExited]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && !locked && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, locked, onClose]);
  if (!mounted) return null;
  return (
    <div className={"modal-bg" + (leaving ? " leaving" : "")} onClick={() => !locked && onClose()}>
      <div className={"modal " + className + (leaving ? " leaving" : "")} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({ open, title, body, confirmLabel, onConfirm, onCancel }: { open: boolean; title: string; body: ReactNode; confirmLabel: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Modal open={open} onClose={onCancel} className="confirm">
      <h2>{title}</h2>
      <p className="muted">{body}</p>
      <div className="modal-actions">
        <button className="ghost" onClick={onCancel} autoFocus>
          Cancel
        </button>
        <button className="danger-solid" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function ExportModal({ project, edit, onClose: onClosed, initial }: Props) {
  const [open, setOpen] = useState(true);
  const onClose = () => setOpen(false);
  const [height, setHeight] = useState(initial?.height ?? 1080);
  const [fps, setFps] = useState(initial?.fps ?? 30);
  const [state, setState] = useState<"idle" | "running" | "error">("idle");
  const [phase, setPhase] = useState("");
  const [frac, setFrac] = useState(0);
  const [err, setErr] = useState("");
  const [xid, setXid] = useState<string | null>(null);
  const signal = useRef({ cancelled: false });
  const started = useRef(false);

  const run = async () => {
    signal.current = { cancelled: false };
    setState("running");
    setErr("");
    try {
      const id = await exportVideo(project, edit, { height, fps }, (p, f) => {
        setPhase(p);
        setFrac(f);
      }, signal.current);
      setXid(id);
      setState("idle");
    } catch (e: any) {
      setErr(e.name === "NotAllowedError" ? "The browser blocked playback. Click Export to start." : e.message);
      setState("error");
    }
  };

  useEffect(() => {
    if (initial?.byClaude && !started.current) {
      started.current = true;
      run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const x = xid ? project.exports.find((e) => e.id === xid) : null;
  const size = outputSize(edit.style.aspect, height);
  const dur = outputDuration(edit);
  const recent = project.exports.filter((e) => e.status === "done").slice(0, 5);

  return (
    <Modal open={open} onClose={onClose} onExited={onClosed} locked={state === "running"} className="export">
        <div className="modal-head">
          <span className="modal-icon">
            <IconExport size={18} />
          </span>
          <h2>Export video</h2>
          <div className="spacer" />
          {state !== "running" && (
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <IconX size={16} />
            </button>
          )}
        </div>
        {initial?.byClaude && (
          <p className="claude-note">
            <IconSparkle size={13} /> Claude requested this export.
          </p>
        )}
        {state !== "running" && !x && (
          <>
            <div className="field">
              <span className="field-label">Resolution</span>
              <div className="choice-grid">
                {[
                  { v: 720, l: "720p", d: "Smaller file" },
                  { v: 1080, l: "1080p", d: "Recommended" },
                  { v: 1440, l: "1440p", d: "Extra sharp" },
                ].map((o) => (
                  <button key={o.v} className={"choice" + (height === o.v ? " on" : "")} onClick={() => setHeight(o.v)}>
                    <b>{o.l}</b>
                    <span>{o.d}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span className="field-label">Frame rate</span>
              <div className="choice-grid two">
                {[
                  { v: 30, l: "30 fps", d: "Standard" },
                  { v: 60, l: "60 fps", d: "Silky motion" },
                ].map((o) => (
                  <button key={o.v} className={"choice" + (fps === o.v ? " on" : "")} onClick={() => setFps(o.v)}>
                    <b>{o.l}</b>
                    <span>{o.d}</span>
                  </button>
                ))}
              </div>
            </div>
            <p className="muted small">
              {size.w}×{size.h} · {fmtTime(dur)} · MP4 (H.264 + AAC){edit.audio.enhance ? " · studio sound" : ""}. Rendering runs in real time — keep this tab visible.
            </p>
            {err && <p className="error-text">{err}</p>}
            <div className="modal-actions">
              <button className="ghost" onClick={onClose}>
                Close
              </button>
              <button className="primary" onClick={run}>
                <IconExport size={14} /> Export MP4
              </button>
            </div>
          </>
        )}
        {state === "running" && (
          <>
            <div className="progress-head">
              <span>{phase}…</span>
              <b className="progress-pct">{Math.round(frac * 100)}%</b>
            </div>
            <div className="progress">
              <div style={{ width: `${frac * 100}%` }} />
            </div>
            <p className="muted small">Keep this tab in the foreground while rendering.</p>
            <div className="modal-actions">
              <button className="ghost" onClick={() => (signal.current.cancelled = true)}>
                Cancel
              </button>
            </div>
          </>
        )}
        {x && state !== "running" && (
          <>
            {x.status === "encoding" || x.status === "rendering" ? (
              <>
                <p>Encoding final MP4 with studio sound…</p>
                <div className="progress indeterminate">
                  <div />
                </div>
              </>
            ) : x.status === "done" ? (
              <>
                <p className="ok-text">
                  <span className="ok-badge">
                    <IconCheck size={13} />
                  </span>{" "}
                  Your video is ready.
                </p>
                <video className="export-preview" src={x.url} controls />
                <div className="modal-actions">
                  <button className="ghost" onClick={onClose}>
                    Close
                  </button>
                  <a className="button primary" href={x.url} download={x.file}>
                    <IconDownload size={14} /> Download MP4
                  </a>
                </div>
              </>
            ) : (
              <>
                <p className="error-text">Encoding failed: {x.error}</p>
                <div className="modal-actions">
                  <button onClick={() => setXid(null)}>Try again</button>
                </div>
              </>
            )}
          </>
        )}
        {!x && state !== "running" && recent.length > 0 && (
          <div className="recent-exports">
            <h4>Previous exports</h4>
            {recent.map((e) => (
              <a key={e.id} href={e.url} download={e.file}>
                <IconDownload size={13} /> <span className="file">{e.file}</span> <span className="muted small">{e.resolution}</span>
              </a>
            ))}
          </div>
        )}
    </Modal>
  );
}
