import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { copyText, feedbackPrompt, fmtTime, type EditState, type Note, type Project } from "../../shared/types";
import { useTime } from "../timeStore";
import { IconCheck, IconCheckCircle, IconChevronRight, IconCircle, IconClipboard, IconComment, IconLock, IconPlus, IconSend, IconSparkle, IconTarget, IconTrash } from "./Icons";
import { Segmented } from "./StyleControls";
import { usePresence } from "./Toaster";
import { timeStore } from "../timeStore";

export function Avatar({ author, size = 26 }: { author: Note["author"]; size?: number }) {
  return (
    <span className={"avatar " + author} style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {author === "claude" ? <IconSparkle size={size * 0.5} /> : "Y"}
    </span>
  );
}

/** Textarea that grows with its content. */
function AutoText(props: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { inputRef?: (el: HTMLTextAreaElement | null) => void }) {
  const { inputRef, ...rest } = props;
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [props.value]);
  return (
    <textarea
      {...rest}
      rows={1}
      ref={(el) => {
        ref.current = el;
        inputRef?.(el);
      }}
    />
  );
}

/** Floating composer over the preview. Creates the comment only when you post it. */
export function CommentComposer({ open, time, onSubmit, onClose }: { open: boolean; time: number; onSubmit: (text: string) => void; onClose: () => void }) {
  const { mounted, leaving } = usePresence(open, 180);
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const shown = useRef(time);
  if (open) shown.current = time;
  time = shown.current; // keep the timestamp steady while the exit animation plays
  useEffect(() => {
    if (open) {
      setText("");
      requestAnimationFrame(() => ref.current?.focus());
    }
  }, [open, time]);
  if (!mounted) return null;
  const submit = () => {
    if (!text.trim()) return;
    onSubmit(text.trim());
  };
  return (
    <div className={"composer" + (leaving ? " leaving" : "")} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <div className="composer-head">
        <Avatar author="user" size={22} />
        <span className="composer-title">New comment</span>
        <span className="ts-chip">
          <IconTarget size={11} /> {fmtTime(time)}
        </span>
        <div className="spacer" />
        <span className="private-chip" title="Comments are never rendered into the video">
          <IconLock size={11} /> Private
        </span>
      </div>
      <AutoText
        inputRef={(el) => (ref.current = el)}
        value={text}
        placeholder="What should change here? e.g. “zoom on the pricing table”"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <div className="composer-foot">
        <span className="muted small">
          <kbd>↵</kbd> post · <kbd>⇧↵</kbd> new line · <kbd>esc</kbd> cancel
        </span>
        <div className="spacer" />
        <button className="ghost small" onClick={onClose}>
          Cancel
        </button>
        <button className="primary small" disabled={!text.trim()} onClick={submit}>
          <IconSend size={12} /> Comment
        </button>
      </div>
    </div>
  );
}

interface Props {
  project: Project;
  edit: EditState;
  onLocal: (e: EditState) => void;
  onCommit: (e: EditState, msg: string) => void;
  onSeek: (t: number) => void;
  focusId: string | null;
  onCompose: () => void;
}

/** Private timestamped comments. Stored with the project, shown to Claude over MCP, never rendered. */
export function NotesPanel({ project, edit, onLocal, onCommit, onSeek, focusId, onCompose }: Props) {
  const [showScript, setShowScript] = useState(false);
  const [copied, setCopied] = useState(false);
  const [filter, setFilter] = useState<"open" | "done" | "all">("open");
  const [editing, setEditing] = useState<string | null>(null);
  const cards = useRef(new Map<string, HTMLLIElement>());
  const original = useRef("");

  useEffect(() => {
    if (!focusId) return;
    const n = edit.notes.find((x) => x.id === focusId);
    if (n?.done && filter === "open") setFilter("all");
    requestAnimationFrame(() => cards.current.get(focusId)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    if (n && !n.text) setEditing(n.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  const patch = (id: string, p: Partial<Note>, msg?: string) => {
    const next = { ...edit, notes: edit.notes.map((n) => (n.id === id ? { ...n, ...p } : n)) };
    msg ? onCommit(next, msg) : onLocal(next);
  };

  const openCount = edit.notes.filter((n) => !n.done).length;
  const doneCount = edit.notes.length - openCount;
  const promptCount = edit.notes.filter((n) => !n.done && n.author === "user" && n.text.trim()).length;
  const shown = edit.notes.filter((n) => (filter === "all" ? true : filter === "open" ? !n.done : n.done));

  return (
    <div className="notes-panel">
      <div className="notes-toolbar">
        <Segmented
          value={filter}
          options={[
            { value: "open", label: `Open${openCount ? ` · ${openCount}` : ""}` },
            { value: "done", label: `Resolved${doneCount ? ` · ${doneCount}` : ""}` },
            { value: "all", label: "All" },
          ]}
          onChange={setFilter}
        />
        <button className="icon-btn accent" onClick={onCompose} data-tip="Comment at playhead · N" aria-label="Add comment">
          <IconPlus size={15} />
        </button>
      </div>

      {project.script && (
        <div className={"script-box" + (showScript ? " open" : "")}>
          <button className="ghost small script-toggle" onClick={() => setShowScript((s) => !s)}>
            <IconChevronRight size={13} className="chev" /> Speaker notes from recording
          </button>
          <div className="collapse">
            <pre>{project.script}</pre>
          </div>
        </div>
      )}

      {shown.length === 0 ? (
        <div className="empty-state small-empty">
          <div className="empty-icon">
            <IconComment size={22} />
          </div>
          <b>{filter === "done" ? "Nothing resolved yet" : edit.notes.length ? "All caught up" : "No comments yet"}</b>
          <p className="muted small">
            {filter === "done" ? "Resolve a comment to move it here." : (
              <>
                Pause anywhere and press <kbd>N</kbd>, or double-click the Comments lane. Try “zoom on the pricing table here” or “cut this stumble”.
              </>
            )}
          </p>
          {filter !== "done" && (
            <button className="small" onClick={onCompose}>
              <IconPlus size={13} /> Add a comment
            </button>
          )}
        </div>
      ) : (
        <ul className="threads">
          {shown.map((n, i) => (
            <li
              key={n.id}
              ref={(el) => {
                if (el) cards.current.set(n.id, el);
                else cards.current.delete(n.id);
              }}
              style={{ ["--i" as string]: Math.min(i, 10) }}
              className={"thread " + n.author + (n.done ? " done" : "") + (n.id === focusId ? " focus" : "")}
              onClick={() => onSeek(n.time)}
            >
              <Avatar author={n.author} />
              <div className="thread-main">
                <div className="thread-head">
                  <b>{n.author === "claude" ? "Claude" : "You"}</b>
                  <button
                    className="ts-chip"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSeek(n.time);
                    }}
                    title="Jump to this moment"
                  >
                    {fmtTime(n.time)}
                  </button>
                  <div className="spacer" />
                  <div className="thread-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="icon-btn"
                      data-tip="Move to playhead"
                      aria-label="Move comment to playhead"
                      onClick={() => {
                        const time = +timeStore.get().toFixed(2);
                        onCommit({ ...edit, notes: edit.notes.map((x) => (x.id === n.id ? { ...x, time } : x)).sort((a, b) => a.time - b.time) }, "Moved comment");
                      }}
                    >
                      <IconTarget size={13} />
                    </button>
                    <button className="icon-btn danger-hover" data-tip="Delete" aria-label="Delete comment" onClick={() => onCommit({ ...edit, notes: edit.notes.filter((x) => x.id !== n.id) }, "Deleted comment")}>
                      <IconTrash size={13} />
                    </button>
                  </div>
                  <button
                    className={"resolve" + (n.done ? " on" : "")}
                    data-tip={n.done ? "Reopen" : "Resolve"}
                    aria-label={n.done ? "Reopen comment" : "Resolve comment"}
                    onClick={(e) => {
                      e.stopPropagation();
                      patch(n.id, { done: !n.done }, n.done ? "Reopened comment" : "Resolved comment");
                    }}
                  >
                    {n.done ? <IconCheckCircle size={17} /> : <IconCircle size={17} />}
                  </button>
                </div>
                {editing === n.id ? (
                  <AutoText
                    className="thread-edit"
                    autoFocus
                    value={n.text}
                    placeholder="What should change here?"
                    onClick={(e) => e.stopPropagation()}
                    onFocus={() => (original.current = n.text)}
                    onChange={(e) => patch(n.id, { text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        (e.target as HTMLTextAreaElement).blur();
                      } else if (e.key === "Escape") {
                        patch(n.id, { text: original.current });
                        setEditing(null);
                      }
                    }}
                    onBlur={() => {
                      setEditing(null);
                      if (n.text !== original.current) onCommit(edit, "Edited comment");
                    }}
                  />
                ) : (
                  <p
                    className="thread-text"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setEditing(n.id);
                    }}
                    title="Double-click to edit"
                  >
                    {n.text || <span className="muted">Empty comment. Double-click to write.</span>}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="notes-foot">
        <div className="private-line">
          <IconLock size={12} /> Private. Comments never appear in the exported video.
        </div>
        <button
          className={"primary copy-prompt" + (copied ? " copied" : "")}
          disabled={!promptCount}
          onClick={() =>
            copyText(feedbackPrompt(project))
              .then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              })
              .catch(() => {})
          }
          title="Copies one prompt with every open comment. Paste it into Claude."
        >
          {copied ? (
            <>
              <IconCheck size={14} /> Copied. Paste it into Claude
            </>
          ) : (
            <>
              <IconClipboard size={14} /> Copy prompt for Claude{promptCount ? ` (${promptCount})` : ""}
            </>
          )}
        </button>
      </div>
    </div>
  );
}

/** Floating hint over the preview for the comment nearest the playhead. HTML only, so it can never be exported. */
export function NoteHint({ notes, onOpen }: { notes: Note[]; onOpen: (id: string) => void }) {
  const t = useTime();
  let current: Note | null = null;
  for (const n of notes) if (!n.done && n.text.trim() && n.time <= t + 0.05 && t - n.time < 4) current = n;
  if (!current) return null;
  const n = current;
  return (
    <button key={n.id} className="note-hint" onClick={() => onOpen(n.id)} title="Private comment, not in the video">
      <Avatar author={n.author} size={22} />
      <span className="note-hint-text">
        <b>{n.author === "claude" ? "Claude" : "You"} · {fmtTime(n.time)}</b>
        {n.text}
      </span>
    </button>
  );
}
