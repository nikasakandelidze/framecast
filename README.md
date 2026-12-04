# Demo Studio

A local Loom / Screen Studio alternative for recording polished product demos and editing them by hand or with Claude over MCP.

- **Record:** screen, camera, or both. Pick any mic (external USB/XLR interfaces included), see a live level meter, and optionally capture system or tab audio.
- **Frame it:** set the aspect ratio (16:9, 9:16, 1:1, 4:3), a gradient or your own background image (with blur and dim), padding, corner radius, shadow, and camera bubble shape, size and corner. The preview while recording is the final framing.
- **Edit:** cinematic zooms with eased motion and optional pan, trimming, cuts, layout segments (bubble, screen only, full-frame camera, split) with animated transitions, and text overlays (title card, lower third, caption, badge). Undo and redo work for every edit.
- **Private notes (never in the video):**
  - Speaker notes / teleprompter while recording. "Pop out" opens a floating always-on-top window in Chrome.
  - Press **M** while recording to drop a timestamped marker.
  - Timestamped notes in the editor (press **N**), shown as pins on the timeline and as a hint over the preview.
  - Claude reads them as instructions (for example "zoom on pricing here") and can leave its own review notes.
  - To keep the notes window itself out of the recording, share a window or tab rather than the entire screen.
- **Edit with Claude:** Claude can view frames and storyboards, find silences and scene changes, then add zooms, cuts, layouts and titles. Every change appears live in the open editor.
- **Export:** MP4 (H.264 + AAC) at 720p, 1080p or 1440p and 30 or 60 fps. Optional "studio sound" removes hiss and normalizes loudness to −16 LUFS.

## Run

Requires Node 20+ and `ffmpeg` (`brew install ffmpeg`).

```bash
npm install
npm run dev
```

Open http://localhost:5173 in Chrome (recommended for screen capture). The API and MCP server run on port 4317; set `API_PORT` to change it.

## Connect Claude

**Claude Code:** `.mcp.json` in this folder registers the server automatically. To use it from anywhere:

```bash
claude mcp add --transport http demo-studio http://localhost:4317/mcp
```

**Claude Desktop:** add this to `claude_desktop_config.json` (use the real absolute path):

```json
{ "mcpServers": { "demo-studio": { "command": "npx", "args": ["-y", "tsx", "/ABSOLUTE/PATH/server/mcp-stdio.ts"] } } }
```

Keep `npm run dev` running. Example prompts:

- "Look at my latest Demo Studio recording and add smooth zooms on the important clicks."
- "Cut every silence longer than a second, add a title card, then export 1080p."

### Tools

`list_projects`, `get_project`, `get_frames`, `get_storyboard`, `detect_silences`, `detect_scene_changes`, `add_zooms`, `update_zoom`, `add_cuts`, `set_trim`, `set_layout_segments`, `add_texts`, `set_style` (including `background_image` as an uploaded URL or a local file path), `list_background_images`, `set_camera`, `set_audio`, `add_notes`, `update_note`, `remove_items`, `clear`, `undo`, `redo`, `export_video`.

All times are in source seconds. Zoom focus `x`/`y` values are normalized from 0 to 1 over the raw screen frame.

## How it works

```
browser (React)                          server (Express, :4317)
 ├─ Recorder: MediaRecorder per track ──► PUT media → ffmpeg remux → data/projects/<id>/
 ├─ Editor: canvas compositor (render.ts) ◄─ SSE live updates ◄─ store (edit JSON + undo)
 └─ Exporter: real-time canvas render ──► PUT webm → ffmpeg → H.264/AAC MP4 + loudnorm
                                          /mcp (Streamable HTTP) ── Claude
```

- `shared/types.ts` defines the edit model. An edit is plain JSON, so the UI and Claude edit the same document.
- `src/render.ts` is the single compositor used for the live recording preview, editor playback and export, so what you see is what you export.
- Export renders in real time inside an open editor tab. It keeps going if the tab is in the background (a worker timer takes over), but the tab must stay open.
- Uploaded background images are stored in `data/uploads/` and shared across projects.

Debug helpers: `npm run mcp:call -- <tool> '<json>'` and `npm run mcp:smoke -- <project_id>`.
