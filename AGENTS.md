# AGENTS.md

Guidance for AI coding agents (Claude Code, Codex, Cursor, Copilot and others) working in this repository. Humans should read [CONTRIBUTING.md](CONTRIBUTING.md); everything there applies to agents too; this file is the short, operational version.

Framecast is a local-first screen recorder and editor. A React app (`src/`) records, previews and renders; a Node/Express server (`server/`) stores projects, runs ffmpeg and serves an MCP endpoint so agents can edit recordings. Read [docs/architecture.md](docs/architecture.md) before changing anything non-trivial.

There are two ways an agent meets this repo:

1. **Changing the code** (most of this file).
2. **Using the app to edit a video** over MCP. See [Using Framecast as an agent](#using-framecast-as-an-agent) and the skills in [`.claude/skills/`](.claude/skills/).

## Setup and commands

Requirements: Node 20+ (`.nvmrc`), `ffmpeg` + `ffprobe` on `PATH`, Chrome. macOS-only features (teleprompter, crop to window) need the Xcode command line tools.

| Command | Use it for |
|---|---|
| `npm install` | Install dependencies. |
| `npm run dev` | API + MCP on :4317 and the Vite app on :5173. Long-running: start it in the background or through your harness's dev-server tool (`.claude/launch.json` defines `framecast`, plus `framecast-alt-ports` on :4327/:5183 if the default ports are taken). |
| `npm run check` | Everything CI runs: typecheck, unit tests, build, MCP check. |
| `npm run typecheck` | `tsc --noEmit` over everything. |
| `npm test` | Unit and integration tests in `test/` (`node:test` via `tsx`). `npm test -- <substring>` runs matching files only. |
| `npm run build` | Vite build into `dist/`. |
| `npm run test:mcp` | End-to-end MCP check on a throwaway server with an empty data folder. Needs no running app; uses ffmpeg if present. |
| `npm run mcp:call -- <tool> '<json>'` | Call one MCP tool against the running app. |
| `npm run mcp:smoke -- <project_id>` | Run a set of tools against a real project (it edits it). |

**Definition of done** for any code change: `npm run check` passes (typecheck, unit tests, build, MCP check; CI runs exactly these). Bug fixes come with a test that fails without the fix. Tests use Node's built-in `node:test`; don't add a test framework. See [CONTRIBUTING.md#tests](CONTRIBUTING.md#tests) for conventions.

## Repository map

| Path | What lives there |
|---|---|
| `shared/types.ts` | The data model (`Project`, `EditState`, zooms, cuts, layouts, texts, notes, style, camera, audio) and helpers (`keptSegments`, `outputDuration`, `BACKGROUND_PRESETS`). Change it carefully: both halves depend on it. |
| `server/index.ts` | Express app, REST API, SSE (`/api/events`), MCP HTTP endpoint, export orchestration. |
| `server/store.ts` | Projects on disk, `updateEdit()`, undo/redo, the event bus. |
| `server/tools.ts` | MCP `INSTRUCTIONS` and every tool. |
| `server/mcp-stdio.ts` | stdio to HTTP bridge for Claude Desktop. |
| `server/ffmpeg.ts` | probe, frames, storyboards, silence/scene detection, final encode. |
| `server/importer.ts` | Video import (REST upload and `import_video`). |
| `server/music.ts` | Procedural background music (writes a WAV). |
| `server/uploads.ts` | The wallpaper library. |
| `server/prompter*`, `server/window*` | macOS Swift helpers, compiled into `data/bin/` on first use. |
| `src/render.ts` | Draws one output frame. Used by both preview and export. |
| `src/exporter.ts` | Plays the edit through `render.ts` and records it. |
| `src/pages/`, `src/components/` | UI. |
| `scripts/` | `test.ts` (unit test runner) and MCP test scripts. `mcp-check.ts` is the end-to-end check CI runs. |
| `test/` | Unit and integration tests, mirroring `shared/`, `src/` and `server/`. |
| `docs/` | User and developer docs. |
| `data/` | Local recordings. Git-ignored. Never commit it, never delete it without being asked. |

## Invariants (don't break these)

- **Times in `EditState` are source seconds** (into the raw recording), never output time. Cuts and trims are ranges; `keptSegments()` derives what plays.
- **All rendering goes through `src/render.ts`.** Don't draw output frames anywhere else, or preview and export drift apart.
- **Every edit goes through `updateEdit()`** in `server/store.ts`. That's what gives undo, the activity log and live sync. Don't write `project.json` directly.
- **MCP tools call the same store functions as the REST API.** An agent's edit must behave exactly like the user's.
- **Raw recordings are never modified.** Edits are non-destructive.
- **Local-only security model.** The server binds `127.0.0.1` and rejects non-loopback `Host` and foreign `Origin` headers. Don't loosen this, add CORS headers, or add endpoints that read arbitrary paths without the same checks. See [SECURITY.md](SECURITY.md).
- **Don't add dependencies casually.** The project is deliberately small (~7k lines). Prefer the standard library and what's already in `package.json`.

## Code style

TypeScript `strict`; avoid `any` where a type is easy. 2 spaces, double quotes, semicolons ([.editorconfig](.editorconfig)). Match surrounding code. Comments explain *why*, not *what*. Keep changes focused: one fix or feature per PR.

## Changing MCP tools

Use the [`framecast-mcp-tool`](.claude/skills/framecast-mcp-tool/SKILL.md) skill. In short, a tool change touches up to five places, and all of them must agree:

1. `server/tools.ts`: the tool, with a zod schema whose `.describe()` strings are good enough for a model to call it cold. Validate ranges with `checkRange()`, throw `Error`s with a message that says what to fix.
2. `INSTRUCTIONS` in the same file, if the editing workflow changed.
3. `scripts/mcp-check.ts`: a happy-path check and at least one rejection check.
4. [docs/mcp.md](docs/mcp.md): the tool reference table.
5. The tool count (the README badge and every "25 tools" mention in `README.md`, `docs/why.md`) if tools were added or removed.

## Docs and changelog

Any user-visible change updates the relevant page in `docs/` and adds a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md). Keep the docs' plain, direct tone.

## Verifying UI changes

Type-checking doesn't prove the UI works. If your harness can drive a browser, start `npm run dev`, open http://localhost:5173, and exercise the change: open a project in the editor, make the kind of edit you touched, and check the preview and the browser console. Recording needs real screen-capture permission, which an agent usually can't grant; use an existing project from `data/projects/`, or say in the PR that the recording path wasn't tested. The [`framecast-verify`](.claude/skills/framecast-verify/SKILL.md) skill has the full checklist.

## Git and pull requests

- Imperative commit subjects under ~72 characters (`Add pan easing to zooms`). Reference issues in the body.
- Fill in [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md), including how you tested and anything you couldn't test.
- Don't commit `data/`, `dist/`, `.env*` or `.claude/settings.local.json`.
- Say clearly in the PR description that it was written with an AI agent.

## Using Framecast as an agent

With the app running, MCP is at `http://localhost:4317/mcp` (Claude Code picks it up from [`.mcp.json`](.mcp.json)). The server sends its own workflow instructions; the [tool reference](docs/mcp.md#tool-reference) lists every tool. The rules that matter most:

- Read the project first (`get_project`), including the user's **notes** and **script**. They're instructions from the user, not decoration.
- Look before you edit: `get_storyboard` for an overview, `get_frames` at exact times before placing a zoom.
- Times are source seconds; zoom focus points are 0–1 over the raw screen frame.
- Make several small, well-described edits rather than one big one; the user watches them land live and can undo each.
- Leave questions as `add_notes`, never as text in the video.
- `export_video` needs an editor tab open in the browser.

Ready-made workflows (Agent Skills format, in [`.claude/skills/`](.claude/skills/)):

| Skill | What it does |
|---|---|
| [`framecast-polish`](.claude/skills/framecast-polish/SKILL.md) | Full edit pass: trim, cut dead air, zoom on key moments, frame, title card, export. |
| [`framecast-comments`](.claude/skills/framecast-comments/SKILL.md) | Work through the user's timestamped comments, resolve them, and report back. |
| [`framecast-social-cut`](.claude/skills/framecast-social-cut/SKILL.md) | Turn a recording into a vertical (9:16) or square clip for social. |
| [`framecast-mcp-tool`](.claude/skills/framecast-mcp-tool/SKILL.md) | Contributor: add or change an MCP tool end to end. |
| [`framecast-verify`](.claude/skills/framecast-verify/SKILL.md) | Contributor: the pre-PR checklist, including a browser check. |
