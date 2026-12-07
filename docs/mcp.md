# Claude and MCP

Framecast includes a [Model Context Protocol](https://modelcontextprotocol.io) server, so Claude (or any MCP client) can look at your recordings and edit them. Edits go through the same store as the editor, so they **appear live in your open editor tab** and can be undone there.

- [Connect a client](#connect-a-client)
- [How Claude edits](#how-claude-edits)
- [Prompts that work well](#prompts-that-work-well)
- [Skills](#skills)
- [Tool reference](#tool-reference)
- [Testing from the command line](#testing-from-the-command-line)
- [Troubleshooting](#troubleshooting)

---

## Connect a client

Start Framecast first and leave it running:

```bash
npm run dev
```

The MCP endpoint is `http://localhost:4317/mcp` (Streamable HTTP, stateless).

### Claude Code

Inside this repository, Claude Code reads [`.mcp.json`](../.mcp.json) and offers to enable the `framecast` server the first time you run `claude`. To make it available in every folder:

```bash
claude mcp add --transport http framecast http://localhost:4317/mcp
```

Check it's connected:

```bash
claude mcp list
```

### Claude Desktop

Claude Desktop launches local servers over stdio, so Framecast ships a bridge (`server/mcp-stdio.ts`) that forwards calls to the running app.

1. Open Framecast, go to the **Claude** tab in the editor (or the panel on the library page) and copy the **Claude Desktop** snippet. It has your absolute paths filled in.
2. Open Claude Desktop → **Settings → Developer → Edit Config** and merge the snippet into `claude_desktop_config.json`:

   ```json
   {
     "mcpServers": {
       "framecast": {
         "command": "/absolute/path/to/node",
         "args": [
           "/absolute/path/to/framecast/node_modules/tsx/dist/cli.mjs",
           "/absolute/path/to/framecast/server/mcp-stdio.ts"
         ]
       }
     }
   }
   ```

3. Restart Claude Desktop.

Absolute paths matter: Claude Desktop starts servers with a minimal `PATH` and an unrelated working directory, so `npx` or relative paths often fail (especially with nvm, fnm or Volta).

The bridge serves the tool list even when Framecast isn't running, so the tools always show up in Claude Desktop. Calls made while the app is down return a clear "Framecast isn't running" message, and work again as soon as you start it; no restart needed.

### Other MCP clients

- **HTTP clients:** point them at `http://localhost:4317/mcp`.
- **stdio-only clients:** run `node node_modules/tsx/dist/cli.mjs server/mcp-stdio.ts` (or `npm run mcp` from the repo folder). Set `FRAMECAST_URL` if the app runs on another port.

---

## How Claude edits

The server sends these instructions to the client, and they're a good summary of the workflow:

1. `list_projects` → pick the project (the most recent one by default).
2. `get_project` → read the edit state. **All times are source seconds**, measured into the raw recording, not the edited output.
3. Look before editing: `get_storyboard` for an overview, `get_frames` for exact moments, `detect_scene_changes` to find when the screen changes, `detect_silences` to find dead air.
4. Zoom focus points (`x`, `y`) are normalized 0–1 over the raw screen frame: (0, 0) is the top left and (1, 1) the bottom right. A typical cinematic zoom is scale 1.6–2.2 and 2–6 seconds long.
5. Cut silences and mistakes with `add_cuts`; trim the ends with `set_trim`.
6. Polish with `set_style`, `set_camera`, `set_layout_segments` and `add_texts`.
7. `export_video` renders the MP4 in your open editor tab.

Claude reads your **private notes** first. They often say what to do ("zoom on the chart here", "cut this mistake"). It marks handled notes as done and can leave review comments with `add_notes` instead of putting text in the video.

---

## Prompts that work well

- "Look at my latest Framecast recording and add smooth zooms on the important clicks."
- "Cut every silence longer than a second, but leave a little breathing room."
- "Add a title card that says 'Acme onboarding' and a lower third with my name for the first 5 seconds."
- "Make a vertical 9:16 version: camera full screen for the first 3 seconds, then screen with the bubble in the bottom left."
- "Go through my notes and do what they say, then leave me a note about anything you weren't sure of."
- "Use the ocean background, more padding, a softer shadow, and a rounded-square camera."
- "Add quiet background music and studio sound, then export at 1080p 60 fps."

### Skills

For repeatable jobs, the repo ships [Agent Skills](../.claude/skills/) that Claude Code picks up automatically inside this folder (copy them to `~/.claude/skills/` to use them anywhere):

| Skill | Use it to |
|---|---|
| `framecast-polish` | Do a full edit pass: trim, cut dead air, zoom on key moments, frame, add a title card. |
| `framecast-comments` | Work through your timestamped comments, resolve each one, and leave questions as notes. |
| `framecast-social-cut` | Turn a recording into a 9:16 or 1:1 clip with tighter zooms and a camera intro. |

Other agents can read the same `SKILL.md` files as instructions.

---

## Tool reference

All tools take `project_id` (a project id or its exact name) unless noted. Times are in source seconds. Invalid input (an unknown id, a range that ends before it starts or begins past the end of the recording, a focus point outside 0–1) comes back as a tool error that says what's wrong and how to fix it, and changes nothing. Batches are all-or-nothing: if one item is invalid, none are added.

Tools that add items return only the items that call created (with their ids, and the first line of the reply names them), so you can refer to them next. Tools that update one item return that item.

### Look

| Tool | What it does |
|---|---|
| `list_projects` | Recordings, newest first. No arguments. |
| `import_video` | Create a project from a video file on this machine (`path`, optional `name`): a clip from an AI video model, a render from a script, or a recording from another tool. `.mp4`, `.mov`, `.m4v`, `.webm` or `.mkv`; non-WebM files are converted, which takes a while for long videos. Every other tool then works on it like a recording. |
| `get_project` | The full edit state: trim, cuts, zooms, layouts, texts, notes, style, camera, audio, exports and the kept segments. |
| `get_frames` | Still frames at up to 8 source times (`times`, optional `width`, default 1280). Returns images of the raw, uncropped frame; zoom focus points and crops are measured on it. |
| `get_storyboard` | One contact-sheet image of evenly spaced raw frames (`count`, 4–24, default 12). A good first look. |
| `detect_silences` | Silent ranges in the mic track (`noise_db`, default −35; `min_duration`, default 0.7 s). Ready to pass to `add_cuts`. |
| `detect_scene_changes` | Moments where the screen changes a lot: page loads, navigation, modals. |

### Edit

| Tool | What it does |
|---|---|
| `add_zooms` | Add zooms: `start`, `end`, `x`, `y`, optional `scale` (1.1–4, default 1.8), `to_x`/`to_y` to pan, `easing` (`smooth`, `snappy`, `linear`). Returns the new zooms. |
| `update_zoom` | Change one zoom by `zoom_id`; only the fields you pass change (`to_x: null` removes the pan). Returns the zoom. |
| `add_cuts` | Remove ranges (`cuts: [{ start, end }]`). A range that overlaps or touches an existing cut is merged into it and keeps that cut's id. Returns `{ added, merged, cuts }`: new cut ids, existing cut ids that grew, and the full cut list. |
| `set_trim` | Set the in and out points (`start`, `end`, at least 0.1 s apart; an end past the recording is clamped). Returns the trim. |
| `set_layout_segments` | Layout per range (`pip` = bubble, `screen`, `camera`, `split`) and an optional `default_mode`. Returns the new segments. |
| `add_texts` | Text overlays with style `title`, `lower-third`, `caption` or `badge`, plus optional `subtitle`. Returns the new overlays. |
| `remove_items` | Remove zooms, cuts, layouts, texts, voice clips or notes by id. Reports ids it couldn't find. |
| `clear` | Remove all items of the given `kinds` (`zooms`, `cuts`, `layouts`, `texts`, `notes`, `voices`). |
| `undo` / `redo` | Undo or redo the last edit, yours or the user's. An error if there is nothing to undo or redo (history is kept in memory and resets when the app restarts). |

### Style

| Tool | What it does |
|---|---|
| `set_style` | `aspect`, `background_preset` (`aurora`, `sunset`, `ocean`, `midnight`, `peach`, `forest`, `candy`, `graphite`, `snow`, `lime`), `background_colors` (1–3 hex colors like `#1e3c72`: 1 = solid, 2–3 = gradient), `background_angle`, `background_image` (an uploaded `/uploads/...` URL, or a local image path that gets imported into the library; nothing is imported if the call fails), `background_blur`, `background_dim`, `padding`, `radius`, `shadow`. Returns the resulting style. |
| `list_background_images` | Wallpapers the user has uploaded. |
| `set_crop` | Crop the screen recording (`x`, `y`, `w`, `h`, normalized 0–1; the crop must fit inside the frame), or `clear: true`. |
| `set_camera` | Camera bubble: visibility, shape, size, corner, mirroring, border. |
| `set_audio` | `enhance` (studio sound), `volume` (0–2), `music` (on/off), `music_level` (dBFS, −40 to −10, default −26). Only `music` turns the music bed on or off; `music_level` on its own just sets the level. |

### Notes

| Tool | What it does |
|---|---|
| `add_notes` | Leave private, timestamped notes for the user (`notes: [{ time, text }]`; `time` must be inside the recording, `text` can't be blank). Never rendered. Returns the new notes. |
| `update_note` | Edit a note's `text` (not blank) or `time`, or mark it `done`. Returns the note. |

### Export

| Tool | What it does |
|---|---|
| `export_video` | Render an MP4 (`height`: 720, 1080 or 1440; `fps`: 30 or 60). Needs the editor open in a browser; rendering takes about as long as the video. Poll `get_project` for status and the output path. If no editor tab is open, or none accepts within a few seconds (a tab on the recording screen won't), it returns an error asking the user to open the editor. |

---

## Testing from the command line

Check the whole MCP setup (no recordings or running app needed):

```bash
npm run test:mcp
```

It starts a throwaway server with an empty temporary data folder, then checks the HTTP endpoint, every editing tool, the stdio bridge (with the app up and down), and the host/origin protection. After each edit it reads the project back and checks the exact fields changed; each rejected call must explain itself and leave the project unchanged. It fails if the server doesn't start, and gives up after 3 minutes. If `ffmpeg` and `ffprobe` are installed it also generates a short test recording and checks `get_frames`, `get_storyboard`, `detect_scene_changes` and `detect_silences`; otherwise those checks are skipped. CI runs it on every pull request.

With the app running:

```bash
# list every tool and run a few against a project (this edits the project; undo in the editor afterwards).
# Times are picked as fractions of the recording, so short clips work. Exits non-zero if a call misbehaves.
npm run mcp:smoke -- <project_id>

# call one tool
npm run mcp:call -- list_projects '{}'
npm run mcp:call -- get_storyboard '{"project_id":"<id>","count":8}'
```

`mcp:call` exits non-zero when the tool returns an error. Both scripts honor `FRAMECAST_URL` (default `http://127.0.0.1:4317/mcp`).

You can also use the official inspector:

```bash
npx @modelcontextprotocol/inspector
```

Choose **Streamable HTTP** and enter `http://localhost:4317/mcp`.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Framecast isn't running at …" | Start the app with `npm run dev` in the Framecast folder. |
| Claude Code doesn't list `framecast` | Run `claude mcp list`. If it shows as failed, check that `curl http://localhost:4317/api/info` works, then restart Claude Code. |
| Claude Desktop shows no tools | Check the paths in the config are absolute and exist. Look at the logs under **Settings → Developer**. |
| `export_video` says the app isn't open | Open the editor in a browser (http://localhost:5173) and keep the tab visible while it renders. |
| Edits don't show in the editor | Reload the tab. The editor reconnects to the live event stream automatically, but a sleeping laptop can drop it. |
| `403 Host not allowed` | The server only answers requests addressed to `localhost`, `127.0.0.1` or `[::1]`. See `ALLOWED_HOSTS` in [Configuration](configuration.md). |
