# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Import a video file as a new project, from the library's **Import video** button or the new `import_video` MCP tool, so AI-generated clips and recordings from other tools can be edited like any recording. MP4, MOV, M4V, WebM and MKV.
- `AGENTS.md` contribution guide for coding agents (also loaded by Claude Code through `CLAUDE.md`).
- Agent skills in `.claude/skills/`: `framecast-polish`, `framecast-comments` and `framecast-social-cut` for editing recordings over MCP, plus `framecast-mcp-tool` and `framecast-verify` for contributors.

## [0.1.0] - 2026-12-07

First public release.

### Added

- Screen, camera, and screen + camera recording with any microphone, a level meter, and optional system or tab audio.
- Crop to a window on macOS, following the window as it moves.
- Framing: aspect ratios, gradient and wallpaper backgrounds, padding, corner radius, shadow, screen crop and a configurable camera bubble.
- Editor: zooms with easing and pan, trims, cuts, silence detection, layout segments with transitions, text overlays, and undo/redo.
- Private notes: a macOS teleprompter under the notch (or floating) that is hidden from screen capture, recording markers, and timestamped editor comments.
- MP4 export at 720p, 1080p or 1440p and 30 or 60 fps, with studio sound and an optional generated music bed.
- MCP server with 24 tools over Streamable HTTP, plus a stdio bridge for Claude Desktop. Edits appear live in the editor.

[Unreleased]: https://github.com/nikasakandelidze/framecast/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/nikasakandelidze/framecast/releases/tag/v0.1.0
