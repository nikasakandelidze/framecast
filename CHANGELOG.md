# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Voice clips: re-record a line over the video in the editor (it plays a short lead-in, then records your mic while the picture plays so you can match your lips), or import an audio file. Clips sit on a new Voice lane, can be moved, trimmed and nudged a frame at a time, either mute the recording's own sound or mix with it, and play in the preview and the export. MCP `remove_items` and `clear` handle them too.
- Unit and integration tests (`npm test`) using Node's built-in test runner, covering the timeline math, the renderer's zoom, layout and crop math, the project store, the server's request checks and upload handling, and the ffmpeg output parsers. `npm run check` runs everything CI runs.
- The MCP end-to-end check now verifies the saved project after every edit, checks error messages, and confirms that a rejected batch changes nothing.

### Changed

- MCP `add_zooms`, `add_texts`, `add_notes` and `set_layout_segments` return only the items they created; `add_cuts` returns `{ added, merged, cuts }`.
- MCP `set_style` accepts only known preset names and 1–3 hex colors; `add_notes` and `update_note` reject times past the end and blank text; `set_audio` with only `music_level` no longer turns music on.
- When a zoom starts while another is still running, the new one takes over and the camera glides between them, instead of popping back to full frame. A zoom inside a longer one hands back to the longer one when it ends.
- Zoom scale is kept between 1.1× and 4× everywhere (the editor and MCP tools already used this range; edits sent straight to the REST API could store 1.05–5×).
- Overlapping layout segments resolve the same way whatever order they were added in (the one that started last wins), and quick successive layout changes no longer snap.

### Fixed

- Voice drifting off the video partway through a recording. When the mic stalls for a moment (another app grabbing it, a Bluetooth headset switching profile), Chrome leaves a hole in the audio; it is now filled with silence when the recording is saved, and the final encode fills any hole the same way, so audio stays in sync after it.
- Security: importing a video with a crafted file extension could write outside the project folder and delete a file there.
- Upload size limits are enforced on the bytes actually received, so chunked uploads can't bypass them, and an upload that's too large or aborted no longer leaves a partial file behind (for example a broken wallpaper in the library).
- A browser tab that reconnected its live connection could stop receiving live edits and export requests.
- Exports of long or high-frame-rate videos could fail while measuring their duration; exports with music shorter than 3 seconds failed.
- Silence detection missed silence at the very start or end of a recording.
- Temporary files from failed exports and uploads are cleaned up; the generated music file is written atomically.
- Undo history: deleting a project frees its history.
- Hand-written or malformed edits (non-numbers, a trim start at the very end) are repaired instead of being saved as `null` or a zero-length video.
- "Remove silences" no longer discards cuts made while detection was running, and adding an item at the very end of the timeline no longer creates a zero-length one.
- A crop hanging off the left or top edge was drawn too wide; times just under a minute showed as `0:60.0`.

## [0.1.0] - 2026-12-07

First public release.

### Added

- Screen, camera, and screen + camera recording with any microphone, a level meter, and optional system or tab audio.
- Crop to a window on macOS, following the window as it moves.
- Import a video file as a new project (MP4, MOV, M4V, WebM or MKV), so AI-generated clips and recordings from other tools can be edited like any recording.
- Framing: aspect ratios, gradient and wallpaper backgrounds, padding, corner radius, shadow, screen crop and a configurable camera bubble.
- Editor: zooms with easing and pan, trims, cuts, silence detection, layout segments with transitions, text overlays, and undo/redo.
- Private notes: a macOS teleprompter under the notch (or floating) that is hidden from screen capture, recording markers, and timestamped editor comments.
- MP4 export at 720p, 1080p or 1440p and 30 or 60 fps, with studio sound and an optional generated music bed.
- MCP server with 25 tools over Streamable HTTP, plus a stdio bridge for Claude Desktop. Edits appear live in the editor.
- Agent skills in `.claude/skills/`: `framecast-polish`, `framecast-comments` and `framecast-social-cut` for editing recordings over MCP, plus `framecast-mcp-tool` and `framecast-verify` for contributors, and an `AGENTS.md` guide for coding agents.

[Unreleased]: https://github.com/nikasakandelidze/framecast/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/nikasakandelidze/framecast/releases/tag/v0.1.0
