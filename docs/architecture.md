# Architecture

Framecast is a small TypeScript app with two halves: a React web app that records, previews and renders, and a Node server that stores projects, runs ffmpeg and hosts the MCP endpoint.

```
                 ┌─────────────────────────── browser (Chrome) ───────────────────────────┐
                 │  Recorder ──getDisplayMedia/getUserMedia──▶ MediaRecorder (WebM)       │
                 │  Editor   ── render.ts draws every frame on a <canvas> (preview)       │
                 │  Exporter ── same render.ts, frame by frame ──▶ MediaRecorder (WebM)   │
                 └──────▲───────────────────────────┬─────────────────────────────────────┘
          live events   │ SSE /api/events           │ REST /api/*  (uploads, edits, exports)
                 ┌──────┴───────────────────────────▼─────────────────────────────────────┐
  Claude ──MCP──▶│  Node server (Express, port 4317)                                      │
  (HTTP /mcp)    │   store.ts   projects on disk, undo/redo, event bus                    │
  Claude Desktop │   tools.ts   MCP tools → the same store functions the UI uses          │
  ──stdio──▶ mcp-stdio.ts bridge ──HTTP──▶ /mcp                                           │
                 │   ffmpeg.ts  probe, remux, frames, storyboards, silences, final encode │
                 └────────────────────────────────────────────────────────────────────────┘
```

## Source layout

| Path | Responsibility |
|---|---|
| `shared/types.ts` | The data model shared by client and server: `Project`, `EditState`, zooms, cuts, layouts, texts, notes, style, camera, audio, and helpers like `keptSegments` and `outputDuration`. |
| `server/index.ts` | Express app: REST API, server-sent events, the MCP HTTP endpoint, export orchestration, and static serving in production. |
| `server/store.ts` | Projects on disk (`project.json` per project), edit history for undo/redo, and the event bus that pushes changes to open tabs. |
| `server/tools.ts` | The MCP server definition: instructions and all tools. |
| `server/mcp-stdio.ts` | A stdio ↔ HTTP bridge for stdio-only MCP clients. |
| `server/ffmpeg.ts` | ffmpeg/ffprobe wrappers: probing, remuxing, frame grabs, storyboards, silence and scene detection, and the final MP4 encode with audio processing. |
| `server/music.ts` | Generates the ambient music bed procedurally (pure TypeScript, writes a WAV). |
| `server/windows.ts`, `server/window-helper.swift` | macOS only: lists windows and streams a window's bounds for "crop to window". The Swift helper is compiled on first use. |
| `server/prompter.ts`, `server/prompter/` | macOS only: the teleprompter. A SwiftUI panel under the notch (or floating) that is hidden from screen capture. `prompter.ts` compiles the Swift sources on first use, runs the helper and drives it over stdin/stdout with one JSON object per line. |
| `server/importer.ts` | Video import: creates a project from an existing file, converting non-WebM formats with ffmpeg. Shared by the REST upload and the `import_video` MCP tool. |
| `server/uploads.ts` | The wallpaper library. |
| `src/pages/` | `Library`, `Recorder` and `Editor` screens. |
| `src/render.ts` | Draws one output frame for a given time and edit state: background, framed screen, zoom and pan, camera bubble, layouts and transitions, text overlays. |
| `src/exporter.ts` | Plays the edit through `render.ts` onto a canvas, records it with `MediaRecorder`, and uploads the result. |
| `src/windowCrop.ts` | Applies the live window crop while recording. |
| `src/components/` | Timeline, inspector, style controls, notes, export dialog and so on. |

## Key ideas

### Times are always source seconds

Every time in the edit state (zooms, cuts, texts, notes) is measured into the **raw recording**, not the edited output. Cuts and trims are just ranges, so edits never invalidate each other, and Claude can use timestamps straight from `get_frames` or `detect_silences`. `keptSegments()` turns trim and cuts into the list of ranges that play.

### One renderer for preview and export

`render.ts` is the single source of truth for how a frame looks. The editor calls it on every animation frame for the preview, and the exporter calls it for every output frame. What you see in the editor is what you get in the MP4.

### Non-destructive edits with history

The raw recordings are never modified. Each change (from the UI or from Claude) goes through `updateEdit()` in `store.ts`, which saves `project.json`, pushes the previous state onto the undo stack, records an activity entry, and emits an event.

### Live sync

Each open tab holds a server-sent events connection (`/api/events`). When the store emits a change, every tab receives the updated project, so Claude's edits appear immediately and two tabs stay in sync. The connection pings every 10 seconds and the client reconnects if it drops.

### Exports render in the browser

Compositing happens on a canvas in your editor tab, in real time, and the WebM is uploaded to the server. The server then encodes the MP4 (H.264 + AAC) with ffmpeg and applies studio sound, volume and optional music. When Claude calls `export_video`, the server asks an open editor tab to start rendering and waits for it to acknowledge; if no tab answers, the tool says so.

### MCP over stateless HTTP

`POST /mcp` creates a fresh MCP server per request (`sessionIdGenerator: undefined`), so there's no session state to lose when the server restarts. The tools call the same store functions as the REST API, which is why their edits behave exactly like the user's.

## Security model

Framecast is a local app with no authentication, so it relies on being reachable only from your machine:

- The server listens on `127.0.0.1` by default.
- Requests whose `Host` header isn't a loopback name are rejected, which stops web pages from reaching the API through DNS rebinding.
- Requests that carry a browser `Origin` from anywhere other than a loopback host are rejected, so other websites can't post to the API or MCP endpoint (CSRF). The server never sends CORS headers either.

`set_style` can import an image from a local path, and exports write to the data folder, so don't expose the server to a network you don't trust. See [SECURITY.md](../SECURITY.md).
