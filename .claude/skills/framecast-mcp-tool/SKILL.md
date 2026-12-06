---
name: framecast-mcp-tool
description: Add a new MCP tool to Framecast, or change an existing one's inputs or behavior, end to end - schema and handler in server/tools.ts, the agent INSTRUCTIONS, checks in scripts/mcp-check.ts, the tool reference in docs/mcp.md, the README tool count and the changelog. Use when working on Framecast's MCP server code.
---

# Add or change a Framecast MCP tool

Framecast's MCP tools are its API for agents. A tool is only as good as its schema descriptions and error messages, because a model has to call it correctly without reading the code.

## 1. Design

- Check `server/tools.ts` first: can an existing tool take one more optional field instead? Prefer that over a new tool.
- Arguments: `project_id` (reuse `projectArg`), snake_case names, times as source seconds (reuse `time`), positions as 0–1 fractions of the raw frame. Batch inputs as arrays (`zooms: [...]`) so an agent can do many in one call.
- If the tool edits state, it must go through the local `edit(projectId, message, fn)` helper, which calls `updateEdit()` with `source: "claude"`. That gives undo, the activity log and live sync. The `message` is shown to the user ("Claude added 3 zooms"), so write it for them.
- If you're adding a field to `EditState`, add it to `shared/types.ts`, give it a default in the defaults there, handle missing values in old `project.json` files, and render it through `src/render.ts` only.

## 2. Implement in `server/tools.ts`

```ts
server.registerTool(
  "tool_name",
  {
    description: "What it does, when to use it, and the units. One or two sentences a model can act on.",
    inputSchema: {
      project_id: projectArg,
      thing: z.number().min(0).max(1).optional().describe("Units and default"),
    },
  },
  async ({ project_id, thing }) => {
    const p = edit(project_id, "Claude did the thing", (e, proj) => {
      // validate first (checkRange for time ranges), then mutate e
    });
    return ok("Done.", p.edit.whatever);
  },
);
```

- Validate before mutating. Throw `Error` with a message that says **what to fix** ("Zoom: end (1s) must be at least 0.05s after start (3s)."). The SDK turns it into a tool error; nothing is saved.
- Return the changed items (with their ids) via `ok(text, data)` so the agent can refer to them next.
- Tools that read media use `screenFile()` / `audioFile()` and should return compact results (time ranges, one image), not raw dumps. Token efficiency is a feature here.
- If the editing workflow changed, update `INSTRUCTIONS` at the top of the file. It's sent to every client.

## 3. Test in `scripts/mcp-check.ts`

Add at least one happy-path `check(...)` and one rejection check (bad range, unknown id, out-of-range value) next to the similar tools. The script creates a project without media, so media tools should assert the "not uploaded" error there and get a real check in the ffmpeg section. Then run:

```bash
npm run typecheck
npm run test:mcp
```

With the app running (`npm run dev`), try it the way an agent would:

```bash
npm run mcp:call -- tool_name '{"project_id":"<id>", ...}'
```

and confirm the edit appears in the open editor and undoes cleanly.

## 4. Document

- [docs/mcp.md](../../../docs/mcp.md): add or update the row in the right table (Look / Edit / Style / Notes / Export).
- [README.md](../../../README.md): if the number of tools changed, update the `MCP: N tools` badge and every "N tools" mention (`grep -rn "25 tools" README.md docs/ CHANGELOG.md`).
- [CHANGELOG.md](../../../CHANGELOG.md): a line under `## [Unreleased]`.
- [AGENTS.md](../../../AGENTS.md) and the `framecast-*` usage skills in `.claude/skills/`, if the change alters how agents should edit.

Then run the `framecast-verify` checklist.
