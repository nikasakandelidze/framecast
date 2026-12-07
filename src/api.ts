import { useEffect, useRef } from "react";
import type { EditState, Project } from "../shared/types";
import { uid } from "../shared/types";

export const clientId = uid("c");

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.json();
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export type ProjectWithHistory = Project & { history?: { canUndo: boolean; canRedo: boolean } };

export const api = {
  list: () => fetch("/api/projects").then((r) => j<Project[]>(r)),
  get: (id: string) => fetch(`/api/projects/${id}`).then((r) => j<ProjectWithHistory>(r)),
  create: (body: unknown) => fetch("/api/projects", json("POST", body)).then((r) => j<Project>(r)),
  rename: (id: string, name: string) => fetch(`/api/projects/${id}`, json("PATCH", { name })).then((r) => j<Project>(r)),
  remove: (id: string) => fetch(`/api/projects/${id}`, { method: "DELETE" }).then((r) => j(r)),
  finalize: (id: string) => fetch(`/api/projects/${id}/finalize`, { method: "POST" }).then((r) => j<Project>(r)),
  saveEdit: (id: string, edit: EditState, message: string) =>
    fetch(`/api/projects/${id}/edit`, json("PUT", { edit, message, clientId })).then((r) => j<ProjectWithHistory>(r)),
  undo: (id: string) => fetch(`/api/projects/${id}/undo`, json("POST", {})).then((r) => j<Project>(r)),
  redo: (id: string) => fetch(`/api/projects/${id}/redo`, json("POST", {})).then((r) => j<Project>(r)),
  silences: (id: string, min = 0.8) => fetch(`/api/projects/${id}/silences?min=${min}`).then((r) => j<{ start: number; end: number }[]>(r)),
  history: (id: string) => fetch(`/api/projects/${id}/history`).then((r) => j<{ canUndo: boolean; canRedo: boolean }>(r)),
  startExport: (id: string, resolution: string) => fetch(`/api/projects/${id}/exports`, json("POST", { resolution })).then((r) => j<{ id: string }>(r)),
  failExport: (id: string, xid: string, error: string) => fetch(`/api/projects/${id}/exports/${xid}/fail`, json("POST", { error })),
  uploads: () => fetch("/api/uploads").then((r) => j<{ url: string; file: string }[]>(r)),
  uploadImage: (file: File) => fetch("/api/uploads", { method: "POST", headers: { "Content-Type": file.type }, body: file }).then((r) => j<{ url: string }>(r)),
  importVideo: (file: File) => {
    const dot = file.name.lastIndexOf(".");
    const ext = dot >= 0 ? file.name.slice(dot) : "";
    const name = dot > 0 ? file.name.slice(0, dot) : file.name;
    return fetch(`/api/import?name=${encodeURIComponent(name)}&ext=${encodeURIComponent(ext)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    }).then((r) => j<Project>(r));
  },
  /** Upload audio for a voice clip; the server converts it and returns the stored file and its length. */
  uploadVoice: (id: string, audio: Blob) =>
    fetch(`/api/projects/${id}/voices`, { method: "PUT", headers: { "Content-Type": audio.type || "application/octet-stream" }, body: audio }).then((r) => j<{ file: string; duration: number }>(r)),
  info: () => fetch("/api/info").then((r) => j<{ mcpUrl: string; cwd: string; stdioScript: string; dataDir: string; nodePath: string; tsxCli: string }>(r)),
  focus: (projectId?: string) => fetch(`/api/clients/${clientId}/focus`, json("POST", { projectId })).catch(() => {}),
};

export function upload(url: string, blob: Blob, onProgress?: (f: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    x.onload = () => (x.status < 300 ? resolve() : reject(new Error(x.responseText || `Upload failed (${x.status})`)));
    x.onerror = () => reject(new Error("Upload failed"));
    x.send(blob);
  });
}

// ---------- live events ----------
type Handler = (ev: any) => void;
const handlers = new Set<Handler>();
let es: EventSource | null = null;
let lastBeat = Date.now();

// Behind a proxy a dead server can leave the stream looking open forever; the server pings every 10s,
// so if we hear nothing for 25s, rebuild the connection.
setInterval(() => {
  if (es && Date.now() - lastBeat > 25000) {
    es.close();
    es = null;
    ensureStream();
  }
}, 5000);

function ensureStream() {
  if (es) return;
  lastBeat = Date.now();
  es = new EventSource(`/api/events?clientId=${clientId}`);
  es.addEventListener("ping", () => (lastBeat = Date.now()));
  es.onmessage = (m) => {
    lastBeat = Date.now();
    try {
      const ev = JSON.parse(m.data);
      handlers.forEach((h) => h(ev));
    } catch {
      /* ignore */
    }
  };
  es.onopen = () => api.focus(currentFocus);
  es.onerror = () => {
    // A non-200 reply (e.g. the dev proxy while the server restarts) closes an EventSource for good,
    // so rebuild it ourselves; otherwise live sync and Claude-triggered exports silently stop.
    if (es && es.readyState === EventSource.CLOSED) {
      es = null;
      setTimeout(ensureStream, 1500);
    }
  };
}

let currentFocus: string | undefined;
export function setFocus(projectId?: string) {
  currentFocus = projectId;
  api.focus(projectId);
}

export function useEvents(handler: Handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    ensureStream();
    const h: Handler = (ev) => ref.current(ev);
    handlers.add(h);
    return () => {
      handlers.delete(h);
    };
  }, []);
}
