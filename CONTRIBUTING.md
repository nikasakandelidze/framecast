# Contributing to Framecast

Thanks for helping! Bug reports, ideas, docs fixes and code are all welcome.

## Ways to help

- **Report a bug** with the [bug report form](https://github.com/nikasakandelidze/framecast/issues/new?template=bug_report.yml). Include your OS, browser and the terminal output.
- **Suggest a feature** with the [feature request form](https://github.com/nikasakandelidze/framecast/issues/new?template=feature_request.yml). Say what you're trying to do, not only the solution you have in mind.
- **Test on Windows or Linux.** Framecast is mostly developed on macOS, so reports from other platforms are especially useful.
- **Improve the docs.** If something confused you, it will confuse the next person too.
- **Pick up an issue** labeled `good first issue` or `help wanted`.

For anything bigger than a small fix, please open an issue first so we can agree on the approach before you spend time on it.

## Working with an AI agent

Agent-written contributions are welcome. [AGENTS.md](AGENTS.md) is the guide for coding agents (Claude Code also reads it through [CLAUDE.md](CLAUDE.md)): commands, the invariants, and how to verify a change. The repo includes skills in [`.claude/skills/`](.claude/skills/), including `framecast-mcp-tool` for MCP tool changes and `framecast-verify` for the pre-PR checklist. You're still responsible for what you submit: review the diff, run the checks, and say in the PR that an agent helped.

## Development setup

Requirements: Node.js 20+ (see [.nvmrc](.nvmrc)), ffmpeg on your `PATH`, and Chrome. Working on the macOS teleprompter or window cropping also needs the Xcode command line tools (`xcode-select --install`); the Swift helpers are compiled into `data/bin/` on first use and rebuilt automatically when their sources change (restart the server to pick up a rebuild).

```bash
git clone https://github.com/nikasakandelidze/framecast.git
cd framecast
npm install
npm run dev
```

- Web app with hot reload: http://localhost:5173
- API and MCP server (restarts on change): http://localhost:4317

Read [docs/architecture.md](docs/architecture.md) for a tour of the code. In short:

| Folder | What's in it |
|---|---|
| `src/` | React app: recorder, editor, timeline, renderer, exporter |
| `server/` | Express server, project store, ffmpeg helpers, MCP tools, macOS Swift helpers (`prompter/`, `window-helper.swift`) |
| `shared/` | Types and helpers used by both |
| `scripts/` | MCP test scripts |
| `docs/` | Documentation and screenshots |

## Before you open a pull request

1. **Type-check and build:**

   ```bash
   npm run typecheck
   npm run build
   npm run test:mcp
   ```

2. **Try it in the browser.** Record a short clip, make the kind of edit your change touches, and export it.
3. **If you changed MCP tools,** exercise them against a project:

   ```bash
   npm run mcp:call -- list_projects '{}'
   npm run mcp:smoke -- <project_id>
   ```

   Then update the tool table in [docs/mcp.md](docs/mcp.md) and, if the workflow changed, the `INSTRUCTIONS` in `server/tools.ts`.
4. **Update the docs** for any user-visible change, and add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md).

## Code style

- TypeScript everywhere, `strict` mode. Avoid `any` in new code where a type is easy to write.
- Keep changes focused: one fix or feature per pull request.
- Match the surrounding code's formatting (2 spaces, double quotes, semicolons). [.editorconfig](.editorconfig) covers the basics.
- **Times in the edit state are always source seconds.** Don't introduce output-time values into `EditState`.
- **All rendering goes through `src/render.ts`**, so the preview and the export stay identical.
- **Edits go through `updateEdit()`** in `server/store.ts`, so they get undo, the activity log and live sync for free.
- Comments explain *why*, not *what*.

## Commit messages

Use the imperative mood and keep the first line under about 72 characters, for example `Add pan easing to zooms` or `Fix silence detection on mono mics`. Reference issues in the body (`Fixes #123`).

## Pull requests

- Describe what changed and why, and how you tested it.
- Add before-and-after screenshots or a short clip for UI changes.
- Make sure CI passes.

## Code of Conduct

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
