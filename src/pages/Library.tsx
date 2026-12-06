import { useEffect, useRef, useState } from "react";
import { fmtTime, outputDuration, type Project } from "../../shared/types";
import { api, setFocus, useEvents } from "../api";
import { navigate } from "../App";
import { ConnectClaude } from "../components/ConnectClaude";
import { IconComment, IconFilm, IconPlay, IconSpinner, IconTrash, IconZoom } from "../components/Icons";
import { ConfirmDialog } from "../components/ExportModal";
import { toast } from "../components/Toaster";

function timeAgo(ms: number) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString();
}

function Card({ p, i, onDelete }: { p: Project; i: number; onDelete: () => void }) {
  const vid = useRef<HTMLVideoElement>(null);
  const openNotes = p.edit.notes.filter((n) => !n.done).length;
  return (
    <div
      className={"card" + (p.ready ? "" : " processing")}
      style={{ ["--i" as string]: Math.min(i, 12) }}
      onClick={() => p.ready && navigate(`#/edit/${p.id}`)}
      role="link"
      tabIndex={p.ready ? 0 : -1}
      aria-label={`Open ${p.name}`}
      onKeyDown={(e) => e.target === e.currentTarget && e.key === "Enter" && p.ready && navigate(`#/edit/${p.id}`)}
      onMouseEnter={() => {
        const v = vid.current;
        if (v) {
          v.currentTime = 1;
          v.play().catch(() => {});
        }
      }}
      onMouseLeave={() => vid.current?.pause()}
    >
      <div className="thumb">
        {p.ready ? (
          <video ref={vid} src={`/media/${p.id}/${p.hasScreen ? "screen" : "camera"}.webm#t=1`} preload="metadata" muted loop playsInline />
        ) : (
          <div className="muted processing-label">
            <IconSpinner size={16} /> Processing…
          </div>
        )}
        <div className="thumb-play">
          <IconPlay size={18} />
        </div>
        <span className="dur">{fmtTime(outputDuration(p.edit))}</span>
      </div>
      <div className="card-body">
        <div className="card-title">{p.name}</div>
        <div className="card-meta">
          <span className="muted small">{timeAgo(p.createdAt)}</span>
          <div className="spacer" />
          {p.edit.zooms.length > 0 && (
            <span className="chip" title="Zooms">
              <IconZoom size={11} /> {p.edit.zooms.length}
            </span>
          )}
          {openNotes > 0 && (
            <span className="chip warn" title="Open comments">
              <IconComment size={11} /> {openNotes}
            </span>
          )}
          {p.exports.some((x) => x.status === "done") && <span className="chip ok">Exported</span>}
        </div>
      </div>
      <button
        className="icon-btn del"
        data-tip="Delete"
        aria-label="Delete recording"
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
      >
        <IconTrash size={14} />
      </button>
    </div>
  );
}

export function Library() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Project | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const importFile = async (file: File) => {
    setImporting(true);
    toast({ text: `Importing “${file.name}”…`, kind: "default" });
    try {
      const p = await api.importVideo(file);
      toast({ text: `Imported “${p.name}”`, kind: "default" });
      navigate(`#/edit/${p.id}`);
    } catch (e: any) {
      toast({ text: e.message, kind: "error" });
    } finally {
      setImporting(false);
    }
  };

  const load = () =>
    api
      .list()
      .then((list) => {
        setProjects(list);
        setError(null);
      })
      .catch((e) => setError(`Can't reach the Framecast server (${e.message}). Is "npm run dev" running?`));

  useEffect(() => {
    load();
    setFocus(undefined);
  }, []);
  useEvents((ev) => {
    if (ev.type === "project" || ev.type === "deleted") load();
  });

  const remove = async (p: Project) => {
    setConfirm(null);
    setProjects((list) => list?.filter((x) => x.id !== p.id) ?? null);
    try {
      await api.remove(p.id);
      toast({ text: `Deleted “${p.name}”`, kind: "default" });
    } catch (e: any) {
      toast({ text: `Couldn't delete “${p.name}”: ${e.message}`, kind: "error" });
    }
    load();
  };

  return (
    <div className="page library">
      <header className="topbar">
        <div className="brand">
          <span className="logo" /> Framecast
        </div>
        <div className="spacer" />
        <input
          ref={fileInput}
          type="file"
          accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.m4v,.webm,.mkv"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) importFile(f);
          }}
        />
        <button
          className="big"
          disabled={importing}
          onClick={() => fileInput.current?.click()}
          data-tip="Edit an existing video: an AI-generated clip, a screen capture from another tool, a camera file"
        >
          {importing ? <IconSpinner size={14} /> : null} Import video
        </button>
        <button className="primary big rec-cta" onClick={() => navigate("#/record")}>
          <span className="rec-dot" /> New recording
        </button>
      </header>
      {error && <div className="banner error">{error}</div>}
      <div className="library-body">
        <main>
          <div className="lib-head">
            <h2>Recordings</h2>
            {projects && projects.length > 0 && <span className="count-pill">{projects.length}</span>}
          </div>
          {projects && projects.length === 0 && (
            <div className="empty-state big-empty">
              <div className="empty-icon">
                <IconFilm size={26} />
              </div>
              <b>No recordings yet</b>
              <p className="muted">Record your screen and camera, or import a video (an AI-generated clip, for example), then polish it here with zooms, cuts and titles.</p>
              <button className="primary" onClick={() => navigate("#/record")}>
                <span className="rec-dot" /> Record your first demo
              </button>
            </div>
          )}
          <div className="grid">
            {!projects && !error && [0, 1, 2, 3].map((i) => <div key={i} className="card skeleton" style={{ ["--i" as string]: i }} />)}
            {projects?.map((p, i) => <Card key={p.id} p={p} i={i} onDelete={() => setConfirm(p)} />)}
          </div>
        </main>
        <aside className="panel">
          <ConnectClaude />
        </aside>
      </div>
      <ConfirmDialog
        open={!!confirm}
        title="Delete recording?"
        body={
          <>
            “{confirm?.name}” and its recordings will be permanently deleted. This can’t be undone.
          </>
        }
        confirmLabel="Delete"
        onConfirm={() => confirm && remove(confirm)}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
