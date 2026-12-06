---
name: framecast-verify
description: Pre-PR verification checklist for Framecast code changes - typecheck, unit tests, build, the MCP end-to-end check, and a browser check of the editor with the dev server. Use before committing or opening a pull request in the Framecast repo, or when asked to verify, test or check a change.
---

# Verify a Framecast change

Run these in order and stop at the first failure. Fix it, then start over from that step.

## 1. Static checks (what CI runs)

```bash
npm run check
```

That runs `typecheck`, `test`, `build` and `test:mcp` in order and stops at the first failure. A bug fix should include a test in `test/` that fails without it; run just that file with `npm test -- <name>`.

`test:mcp` starts its own server on a spare port with an empty data folder, so it doesn't need (or touch) a running app or real recordings. If ffmpeg isn't installed it skips the media checks and says so. Mention that in your report rather than calling it a pass.

## 2. In the browser (UI, rendering, export or server changes)

Skip only for changes that can't show up in the app (docs, scripts, the stdio bridge alone).

1. Start the dev server: through your harness's preview tool with the `framecast` config in `.claude/launch.json`, or `npm run dev` in the background. If ports 4317/5173 are busy (the user may be running Framecast), use the `framecast-alt-ports` config (API 4327, web 5183). Don't kill the user's running instance.
2. Open the web app and check the console and server logs for errors on load.
3. Open an existing project from the library. Recording needs OS screen-capture permission an agent usually can't grant. If there are no projects, say the editor path wasn't exercised instead of faking it. Don't create, edit or delete the user's real projects beyond what the change needs, and undo test edits afterwards.
4. Exercise the change: make the kind of edit it touches and watch the preview. For renderer changes, scrub across zoom, layout and text boundaries; preview and export share `src/render.ts`, so a preview bug is an export bug.
5. For MCP changes, call the tool against the project (`npm run mcp:call -- <tool> '<json>'`, setting `FRAMECAST_URL=http://127.0.0.1:4327/mcp` if you used the alt ports) and confirm the edit appears live in the editor and that Undo reverts it.
6. Take a screenshot of the result for the PR.

## 3. Housekeeping

- `git status`: nothing from `data/`, `dist/`, `.env*` or `.claude/settings.local.json` staged.
- User-visible change → docs in `docs/` updated and a line under `## [Unreleased]` in `CHANGELOG.md`.
- MCP tool change → `docs/mcp.md` table and the README tool count match `server/tools.ts`.

## Report

State each step as passed, failed (with the output), or skipped (and why). Don't claim a browser check you couldn't do.
