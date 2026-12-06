import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addCut, copyText, feedbackPrompt, fmtTime, nextPlayable, outputDuration, uid, type EditState, type Project } from "../../shared/types";
import { api, clientId, setFocus, useEvents, type ProjectWithHistory } from "../api";
import { navigate } from "../App";
import { drawFrame, outputSize } from "../render";
import { timeStore, useTime } from "../timeStore";
import { Timeline, type Range, type Selection } from "../components/Timeline";
import { Inspector } from "../components/Inspector";
import { ExportModal } from "../components/ExportModal";
import type { ExportOpts } from "../exporter";
import { CommentComposer, NoteHint } from "../components/NotesPanel";
import { toast } from "../components/Toaster";
import { IconArrowLeft, IconClipboard, IconComment, IconExport, IconLayout, IconPause, IconPlay, IconRedo, IconScissors, IconSilence, IconSkipBack, IconSparkle, IconSpinner, IconType, IconUndo, IconZoom } from "../components/Icons";

function makeVideo(src: string, muted: boolean) {
  const v = document.createElement("video");
  v.src = src;
  v.preload = "auto";
  v.muted = muted;
  v.playsInline = true;
  v.crossOrigin = "anonymous";
  return v;
}

function TimeReadout({ edit }: { edit: EditState }) {
  const t = useTime();
  return (
    <span className="time">
      <span className="time-now">{fmtTime(t)}</span>
      <span className="muted"> / {fmtTime(edit.trim.end)}</span>
      <span className="time-final" title="Length of the exported video after trims and cuts">{fmtTime(outputDuration(edit))} final</span>
    </span>
  );
}

export function Editor({ id }: { id: string }) {
  const [project, setProject] = useState<ProjectWithHistory | null>(null);
  const [edit, setEditState] = useState<EditState | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [playing, setPlaying] = useState(false);
  const [flashIds, setFlashIds] = useState<Set<string>>(new Set());
  const [exportOpen, setExportOpen] = useState<(ExportOpts & { byClaude?: boolean }) | null>(null);
  const [tab, setTab] = useState("frame");
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [focusNoteId, setFocusNoteId] = useState<string | null>(null);
  const [range, setRangeState] = useState<Range>(null);
  const [silenceBusy, setSilenceBusy] = useState(false);
  const [composeAt, setComposeAt] = useState<number | null>(null);
  const rangeRef = useRef<Range>(null);
  const setRange = useCallback((r: Range) => {
    rangeRef.current = r;
    setRangeState(r);
  }, []);

  const editRef = useRef<EditState | null>(null);
  const playingRef = useRef(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lastActivity = useRef(0);

  const setLocal = useCallback((e: EditState) => {
    editRef.current = e;
    setEditState(e);
  }, []);

  // ---- load ----
  useEffect(() => {
    const load = (tries: number): Promise<ProjectWithHistory> => api.get(id).catch((e) => (tries > 0 ? new Promise((r) => setTimeout(r, 1500)).then(() => load(tries - 1)) : Promise.reject(e)));
    load(4)
      .then((p) => {
        setProject(p);
        setName(p.name);
        setLocal(p.edit);
        lastActivity.current = p.activity[0]?.at ?? 0;
        timeStore.set(p.edit.trim.start);
      })
      .catch((e) => setError(e.message));
    setFocus(id);
    return () => setFocus(undefined);
  }, [id, setLocal]);

  // ---- media ----
  const media = useMemo(() => {
    if (!project?.ready) return null;
    const masterIsCamera = !project.hasScreen || project.audioIn === "camera";
    const screen = project.hasScreen ? makeVideo(`/media/${id}/screen.webm`, masterIsCamera) : null;
    const camera = project.hasCamera ? makeVideo(`/media/${id}/camera.webm`, !masterIsCamera) : null;
    return { screen, camera, master: (masterIsCamera ? camera : screen)!, follower: masterIsCamera ? screen : camera };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, project?.ready]);

  // Release the media elements on leave; a paused element with a src keeps its connection and buffers.
  useEffect(
    () => () => {
      for (const v of [media?.screen, media?.camera]) {
        if (!v) continue;
        v.pause();
        v.removeAttribute("src");
        v.load();
      }
    },
    [media],
  );

  const seek = useCallback(
    (t: number) => {
      if (!media) return;
      media.master.currentTime = t;
      if (media.follower) media.follower.currentTime = t;
      timeStore.set(t);
    },
    [media],
  );

  const pause = useCallback(() => {
    media?.master.pause();
    media?.follower?.pause();
    playingRef.current = false;
    setPlaying(false);
  }, [media]);

  const play = useCallback(() => {
    if (!media || !editRef.current) return;
    const e = editRef.current;
    let t = media.master.currentTime;
    if (t >= e.trim.end - 0.05 || t < e.trim.start) t = e.trim.start;
    const np = nextPlayable(e, t);
    seek(np ?? e.trim.start);
    media.master.play().catch(() => {});
    media.follower?.play().catch(() => {});
    playingRef.current = true;
    setPlaying(true);
  }, [media, seek]);

  // ---- render loop ----
  useEffect(() => {
    if (!media) return;
    let raf = 0;
    const loop = () => {
      const e = editRef.current;
      const c = canvasRef.current;
      if (e && c) {
        let t = media.master.currentTime;
        if (playingRef.current) {
          const np = nextPlayable(e, t);
          if (np === null || t >= e.trim.end) {
            pause();
            t = Math.min(t, e.trim.end);
          } else if (np - t > 0.03) {
            seek(np);
            t = np;
          }
          if (media.follower && Math.abs(media.follower.currentTime - t) > 0.15) media.follower.currentTime = t;
          timeStore.set(t);
        }
        const { w, h } = outputSize(e.style.aspect, 1080);
        if (c.width !== w || c.height !== h) {
          c.width = w;
          c.height = h;
        }
        drawFrame(c.getContext("2d")!, w, h, timeStore.get(), e, { screen: media.screen, camera: media.camera }, { screenAspect: project ? project.screenSize.w / project.screenSize.h : undefined });
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [media, pause, seek, project?.screenSize.w, project?.screenSize.h]);

  useEffect(() => {
    if (media) media.master.volume = Math.min(1, edit?.audio.volume ?? 1);
  }, [media, edit?.audio.volume]);

  // ---- persistence ----
  const commit = useCallback(
    async (e: EditState, message: string) => {
      setLocal(e);
      try {
        const p = await api.saveEdit(id, e, message);
        setProject((old) => (old ? { ...p, edit: editRef.current ?? p.edit } : p));
      } catch (err: any) {
        setError(err.message);
      }
    },
    [id, setLocal],
  );

  const refreshHistory = useCallback(() => {
    api.history(id).then((history) => setProject((p) => (p ? { ...p, history } : p)));
  }, [id]);

  useEvents((ev) => {
    if (ev.type === "deleted" && ev.id === id) navigate("#/");
    if (ev.type !== "project" || ev.project.id !== id) return;
    const p: Project = ev.project;
    setProject((old) => ({ ...p, history: old?.history }));
    if (ev.clientId !== clientId) {
      const before = editRef.current;
      setLocal(p.edit);
      refreshHistory();
      const a = p.activity[0];
      if (a && a.at > lastActivity.current) {
        toast({ text: a.message, kind: a.source === "claude" ? "claude" : "default" });
        if (before) {
          const oldIds = new Set([...before.zooms, ...before.cuts, ...before.layouts, ...before.texts, ...(before.notes ?? [])].map((x) => x.id));
          const fresh = [...p.edit.zooms, ...p.edit.cuts, ...p.edit.layouts, ...p.edit.texts, ...p.edit.notes].filter((x) => !oldIds.has(x.id));
          if (fresh.length) {
            setFlashIds(new Set(fresh.map((x) => x.id)));
            setTimeout(() => setFlashIds(new Set()), 2500);
          }
        }
      }
    }
    lastActivity.current = p.activity[0]?.at ?? lastActivity.current;
  });

  // Claude-requested exports
  useEffect(() => {
    const check = () => {
      const raw = sessionStorage.getItem("pendingExport");
      if (!raw) return;
      let ev: any;
      try {
        ev = JSON.parse(raw);
      } catch {
        sessionStorage.removeItem("pendingExport");
        return;
      }
      if (ev.projectId !== id) return;
      sessionStorage.removeItem("pendingExport");
      // Tell the server this tab took the job (otherwise it tries another tab).
      fetch("/api/clients/ack", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: ev.requestId }) }).catch(() => {});
      pause();
      setExportOpen({ ...ev.options, byClaude: true });
    };
    if (project && media) check();
    window.addEventListener("pending-export", check);
    return () => window.removeEventListener("pending-export", check);
  }, [id, project?.id, media, pause]);

  // ---- actions ----
  const add = (kind: "zoom" | "cut" | "layout" | "text") => {
    const e = editRef.current;
    if (!e || !project) return;
    const len = Math.min(kind === "cut" ? 1.5 : 3, project.duration);
    if (len < 0.1) return;
    // Near the end, shift the item back so it still has its full length instead of collapsing to zero.
    const t = Math.max(0, Math.min(timeStore.get(), project.duration - len));
    const end = t + len;
    const newId = uid(kind[0] + "_");
    let next: EditState;
    if (kind === "zoom") next = { ...e, zooms: [...e.zooms, { id: newId, start: t, end, scale: 1.8, x: 0.5, y: 0.5, easing: "smooth" }] };
    else if (kind === "cut") {
      const cuts = addCut(e.cuts, t, end, newId);
      next = { ...e, cuts };
      commit(next, "Added cut");
      setSelection({ kind, id: cuts.find((c) => c.start <= t + 0.001 && c.end >= t)?.id ?? newId });
      return;
    }
    else if (kind === "layout") next = { ...e, layouts: [...e.layouts, { id: newId, start: t, end, mode: e.defaultLayout === "camera" ? "pip" : "camera" }] };
    else next = { ...e, texts: [...e.texts, { id: newId, start: t, end, text: "Your text here", style: "caption" }] };
    commit(next, `Added ${kind}`);
    setSelection({ kind, id: newId });
  };

  const doUndo = () => api.undo(id).catch(() => {});
  const doRedo = () => api.redo(id).catch(() => {});
  const flash = (text: string, undo = false) => toast({ text, action: undo ? { label: "Undo", onClick: doUndo } : undefined });

  const cutRange = () => {
    const e = editRef.current;
    const r = rangeRef.current;
    if (!e || !r || r.end - r.start < 0.05) return;
    commit({ ...e, cuts: addCut(e.cuts, r.start, r.end) }, `Cut ${(r.end - r.start).toFixed(1)}s`);
    setRange(null);
    if (playingRef.current) pause();
    seek(Math.min(r.end, e.trim.end));
    flash(`Cut ${(r.end - r.start).toFixed(1)}s`, true);
  };

  const keepRange = () => {
    const e = editRef.current;
    const r = rangeRef.current;
    if (!e || !r || r.end - r.start < 0.5) return;
    commit({ ...e, trim: { start: +r.start.toFixed(3), end: +r.end.toFixed(3) } }, "Kept only selection");
    setRange(null);
    seek(r.start);
    flash("Trimmed to selection", true);
  };

  const restoreCut = (cutId: string) => {
    const e = editRef.current;
    if (!e) return;
    commit({ ...e, cuts: e.cuts.filter((c) => c.id !== cutId) }, "Restored cut");
    setSelection(null);
    flash("Cut restored", true);
  };

  const trimTo = (side: "start" | "end") => {
    const e = editRef.current;
    if (!e) return;
    const t = +timeStore.get().toFixed(3);
    const trim = side === "start" ? { start: Math.min(t, e.trim.end - 0.5), end: e.trim.end } : { start: e.trim.start, end: Math.max(t, e.trim.start + 0.5) };
    commit({ ...e, trim }, side === "start" ? "Trimmed start" : "Trimmed end");
    flash(side === "start" ? "Video now starts here" : "Video now ends here", true);
  };

  const markIn = () => {
    const t = timeStore.get();
    const r = rangeRef.current;
    setRange({ start: t, end: r && r.end > t ? r.end : Math.min(project?.duration ?? t + 1, t + 1) });
  };
  const markOut = () => {
    const t = timeStore.get();
    const r = rangeRef.current;
    setRange({ start: r && r.start < t ? r.start : Math.max(0, t - 1), end: t });
  };

  const removeSilences = async () => {
    if (!editRef.current || silenceBusy) return;
    setSilenceBusy(true);
    try {
      const pad = 0.15;
      const found = await api.silences(id, 0.8);
      // Read the edit after the await: cuts or trims made while detection ran must survive.
      const e = editRef.current;
      if (!e) return;
      let cuts = e.cuts;
      let n = 0;
      let total = 0;
      for (const s of found) {
        const start = Math.max(s.start + pad, e.trim.start);
        const end = Math.min(s.end - pad, e.trim.end);
        if (end - start < 0.4) continue;
        cuts = addCut(cuts, start, end);
        n++;
        total += end - start;
      }
      if (!n) flash("No long silences found");
      else {
        const label = `${n} ${n === 1 ? "silence" : "silences"}`;
        await commit({ ...e, cuts }, `Removed ${label}`);
        flash(`Removed ${label} (${total.toFixed(1)}s)`, true);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSilenceBusy(false);
    }
  };

  const deleteSelected = () => {
    const e = editRef.current;
    if (!e || !selection) return;
    const key = ({ zoom: "zooms", cut: "cuts", layout: "layouts", text: "texts" } as const)[selection.kind];
    commit({ ...e, [key]: (e[key] as { id: string }[]).filter((x) => x.id !== selection.id) }, `Deleted ${selection.kind}`);
    setSelection(null);
    flash(selection.kind === "cut" ? "Cut restored" : `Deleted ${selection.kind}`, true);
  };

  const openNote = (noteId: string) => {
    const n = editRef.current?.notes.find((x) => x.id === noteId);
    if (n) {
      if (playingRef.current) pause();
      seek(n.time);
    }
    setSelection(null);
    setTab("notes");
    setFocusNoteId(noteId);
  };

  // Opens the composer at a moment; the comment is only created once it's posted.
  const addNote = (at?: number) => {
    if (playingRef.current) pause();
    if (at != null) seek(at);
    setSelection(null);
    setComposeAt(+(at ?? timeStore.get()).toFixed(2));
  };

  const submitNote = (text: string) => {
    const e = editRef.current;
    if (!e || composeAt == null) return;
    const n = { id: uid("n_"), time: composeAt, text, author: "user" as const };
    commit({ ...e, notes: [...e.notes, n].sort((a, b) => a.time - b.time) }, "Added comment");
    setComposeAt(null);
    setTab("notes");
    setFocusNoteId(n.id);
    setFlashIds(new Set([n.id]));
    setTimeout(() => setFlashIds(new Set()), 1600);
    toast({ text: `Comment added at ${fmtTime(n.time)}`, kind: "success" });
  };

  const select = (s: Selection) => {
    setSelection(s);
    if (s?.kind === "zoom") {
      const z = editRef.current?.zooms.find((x) => x.id === s.id);
      if (z && !playingRef.current) seek(Math.min(z.end, z.start + Math.min(1, (z.end - z.start) / 2)));
    }
  };

  // keyboard
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      // The export modal renders from this edit: no playback or edits while it's open.
      if (exportOpen) return;
      const tag = (ev.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (ev.target as HTMLElement).isContentEditable) return;
      const mod = ev.metaKey || ev.ctrlKey;
      if (ev.code === "Space") {
        ev.preventDefault();
        playingRef.current ? pause() : play();
      } else if (mod && ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        ev.shiftKey ? doRedo() : doUndo();
      } else if (ev.key === "Delete" || ev.key === "Backspace") {
        ev.preventDefault();
        rangeRef.current ? cutRange() : deleteSelected();
      } else if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
        const d = (ev.shiftKey ? 1 : 1 / 30) * (ev.key === "ArrowLeft" ? -1 : 1);
        seek(Math.max(0, Math.min(project?.duration ?? Infinity, timeStore.get() + d)));
      } else if (!mod && ev.key === "z") add("zoom");
      else if (!mod && ev.key === "c") rangeRef.current ? cutRange() : add("cut");
      else if (!mod && ev.key === "i") markIn();
      else if (!mod && ev.key === "o") markOut();
      else if (!mod && ev.key === "[") trimTo("start");
      else if (!mod && ev.key === "]") trimTo("end");
      else if (!mod && ev.key === "t") add("text");
      else if (!mod && ev.key === "n") {
        ev.preventDefault();
        addNote();
      }
      else if (ev.key === "Escape") {
        setSelection(null);
        setRange(null);
        setComposeAt(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (error && !project)
    return (
      <div className="page">
        <div className="banner error">{error}</div>
        <button onClick={() => navigate("#/")}>Back</button>
      </div>
    );
  if (!project || !edit)
    return (
      <div className="page loading">
        <IconSpinner size={22} /> Loading project…
      </div>
    );
  if (!project.ready)
    return (
      <div className="page loading">
        <IconSpinner size={22} /> Processing recording…
      </div>
    );

  const openFeedback = edit.notes.filter((n) => !n.done && n.author === "user" && n.text.trim()).length;
  const waveUrl = project.audioIn === "none" ? null : `/media/${id}/${project.audioIn === "camera" || !project.hasScreen ? "camera" : "screen"}.webm`;

  return (
    <div className="page editor">
      <header className="topbar">
        <button className="icon-btn" onClick={() => navigate("#/")} data-tip="Library" aria-label="Back to library">
          <IconArrowLeft size={16} />
        </button>
        <span className="crumb muted">Library</span>
        <span className="crumb-sep">/</span>
        <input
          className="title-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name.trim() && name !== project.name) api.rename(id, name.trim()).catch((e) => setError(e.message));
          }}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        <div className="spacer" />
        <div className="btn-group">
          <button className="icon-btn" onClick={doUndo} disabled={!project.history?.canUndo} data-tip="Undo · ⌘Z" aria-label="Undo">
            <IconUndo size={16} />
          </button>
          <button className="icon-btn" onClick={doRedo} disabled={!project.history?.canRedo} data-tip="Redo · ⇧⌘Z" aria-label="Redo">
            <IconRedo size={16} />
          </button>
        </div>
        {openFeedback > 0 && (
          <button
            className="ghost"
            data-tip="Copy one prompt with all open comments"
            onClick={() =>
              copyText(feedbackPrompt({ id, name: project.name, edit }))
                .then(() => toast({ text: "Prompt with all comments copied. Paste it into Claude.", kind: "success" }))
                .catch(() => toast({ text: "Couldn't copy to the clipboard.", kind: "error" }))
            }
          >
            <IconClipboard size={15} /> Copy feedback <span className="badge">{openFeedback}</span>
          </button>
        )}
        <button className={"claude-btn" + (tab === "claude" ? " on" : "")} onClick={() => setTab("claude")}>
          <IconSparkle size={14} /> Claude
        </button>
        <button
          className="primary"
          onClick={() => {
            pause();
            setExportOpen({ height: 1080, fps: 30 });
          }}
        >
          <IconExport size={15} /> Export
        </button>
      </header>
      {error && (
        <div className="banner error" onClick={() => setError(null)}>
          {error}
        </div>
      )}

      <div className="editor-body">
        <div className="editor-main">
          <div className="stage">
            <div className={"canvas-wrap aspect-" + edit.style.aspect.replace(":", "x") + (playing ? " is-playing" : "")}>
              <canvas ref={canvasRef} onClick={() => (playingRef.current ? pause() : play())} />
              <div className={"play-overlay" + (playing ? " hidden" : "")} aria-hidden>
                <IconPlay size={26} />
              </div>
              <NoteHint notes={edit.notes} onOpen={openNote} />
              <CommentComposer open={composeAt != null} time={composeAt ?? 0} onSubmit={submitNote} onClose={() => setComposeAt(null)} />
            </div>
          </div>
          <div className="transport">
            <div className="transport-left">
              <button className="icon-btn" onClick={() => seek(edit.trim.start)} data-tip="Back to start" aria-label="Back to start">
                <IconSkipBack size={15} />
              </button>
              <button className={"play" + (playing ? " is-playing" : "")} onClick={() => (playing ? pause() : play())} data-tip={playing ? "Pause · space" : "Play · space"} aria-label={playing ? "Pause" : "Play"}>
                <span className="play-icon p">
                  <IconPlay size={15} />
                </span>
                <span className="play-icon s">
                  <IconPause size={15} />
                </span>
              </button>
              <TimeReadout edit={edit} />
            </div>
            <div className="spacer" />
            <div className="toolbar">
              <button className="tool" onClick={() => add("zoom")} data-tip="Zoom at playhead · Z">
                <IconZoom size={15} /> <span>Zoom</span>
              </button>
              <button
                className={"tool" + (range ? " active-cut" : "")}
                onClick={() => (rangeRef.current ? cutRange() : add("cut"))}
                data-tip={range ? "Remove selection · ⌫" : "Cut 1.5s · C, or drag on Video"}
              >
                <IconScissors size={15} /> <span>{range ? `Cut ${(range.end - range.start).toFixed(1)}s` : "Cut"}</span>
              </button>
              <button className="tool" onClick={removeSilences} disabled={silenceBusy || project.audioIn === "none"} data-tip="Cut pauses longer than 0.8s">
                {silenceBusy ? <IconSpinner size={15} /> : <IconSilence size={15} />} <span>{silenceBusy ? "Finding…" : "Silences"}</span>
              </button>
              <span className="toolbar-sep" />
              <button className="tool" onClick={() => add("layout")} data-tip="Layout change at playhead">
                <IconLayout size={15} /> <span>Layout</span>
              </button>
              <button className="tool" onClick={() => add("text")} data-tip="Text at playhead · T">
                <IconType size={15} /> <span>Text</span>
              </button>
              <span className="toolbar-sep" />
              <button className={"tool comment" + (composeAt != null ? " on" : "")} onClick={() => addNote()} data-tip="Private comment · N">
                <IconComment size={15} /> <span>Comment</span>
              </button>
            </div>
          </div>
          <Timeline
            edit={edit}
            duration={project.duration}
            selection={selection}
            onSelect={select}
            onLocal={setLocal}
            onCommit={commit}
            onSeek={(t) => {
              if (playingRef.current) pause();
              seek(t);
            }}
            flashIds={flashIds}
            onNoteClick={openNote}
            range={range}
            onRange={setRange}
            onCutRange={cutRange}
            onKeepRange={keepRange}
            onRestoreCut={restoreCut}
            onAddNoteAt={(t) => addNote(t)}
            waveUrl={waveUrl}
            focusNoteId={focusNoteId}
          />
        </div>
        <aside className="panel">
          <Inspector
            project={project}
            edit={edit}
            selection={selection}
            onSelect={select}
            onLocal={setLocal}
            onCommit={commit}
            screenVideo={media?.screen ?? null}
            tab={tab}
            setTab={(t) => {
              setTab(t);
              if (t !== "notes") setFocusNoteId(null);
            }}
            onSeek={(t) => {
              if (playingRef.current) pause();
              seek(t);
            }}
            focusNoteId={focusNoteId}
            onCompose={() => addNote()}
          />
        </aside>
      </div>

      {exportOpen && <ExportModal project={project} edit={edit} initial={exportOpen} onClose={() => setExportOpen(null)} />}
    </div>
  );
}
