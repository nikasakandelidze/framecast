<div align="center">

<img src="docs/logo.svg" width="88" height="88" alt="Framecast logo" />

# Framecast

### Script it, record it, and let your coding agent edit it.

An open-source, local-first screen recorder and editor for engineers. Write a script, read it from a
teleprompter that never shows up in the recording, then hand the timeline to Claude Code (or any MCP
agent) and watch it cut, zoom and frame the video live in your editor. Every edit is undoable.

[![License: MIT](https://img.shields.io/badge/license-MIT-7c6cff)](LICENSE) [![Node 20+](https://img.shields.io/badge/node-%3E%3D20-5a7bff)](.nvmrc) [![MCP: 25 tools](https://img.shields.io/badge/MCP-25%20tools-e0825f)](docs/mcp.md) [![CI](https://github.com/nikasakandelidze/framecast/actions/workflows/ci.yml/badge.svg)](https://github.com/nikasakandelidze/framecast/actions/workflows/ci.yml) [![PRs welcome](https://img.shields.io/badge/PRs-welcome-3ccf91)](CONTRIBUTING.md)

[**Quick start**](#quick-start) · [**Why Framecast**](#why-framecast) · [**Edit with an agent**](#edit-with-an-agent) · [**Docs**](docs/) · [**Roadmap**](#roadmap)

<img src="docs/images/agent-editing.gif" alt="An agent editing a recording live over MCP: it adds a zoom, changes the background, adds a caption, switches to a split layout and makes a vertical cut while the editor updates in real time" />

<sub>Real capture: an agent calling Framecast's MCP tools while the editor updates live. Every step is undoable.</sub>

</div>

```text
1. Script      write what you'll say; the agent can read it later
2. Record      screen + camera + mic, teleprompter under the MacBook notch (hidden from capture)
   …or Import  an MP4 from Veo, Sora, Runway or your own render script, and edit it the same way
3. Comment     press N at any moment: "zoom on the chart here", "cut this stumble"
4. Agent edit  "go through my comments" → cuts, zooms, layouts, captions land live in your editor
5. Export      MP4 up to 1440p60, 16:9 / 9:16 / 1:1, studio sound, no watermark
```

`git clone` → `npm install` → `npm run dev`. No account, no upload, nothing leaves your machine.

---

## Why Framecast

Recording a demo takes two minutes. Making it good takes two hours. AI agents can do most of that work now, but screen recorders weren't built for them: agents can't see the video, can't make precise edits, and you can't point at the exact second you want changed.

I made Framecast open source so you don't have to burn your own tokens (and weekends) building this from scratch. The UX is designed around the problems I kept hitting with every other recorder:

| | Problem with other recorders | What Framecast does |
|---|---|---|
| 🌐 | Native apps tied to one OS, installers, closed code | **Fully web-based.** Runs in Chrome, `npm run dev` and go. About 7k lines of readable TypeScript. |
| 🤖 | AI is a black-box "auto edit", or missing | **Agent-first.** A local MCP server with 25 tools. Agents see frames, edit live in your editor, and share your undo history. |
| 💬 | Feedback to an agent is vague ("cut the boring bit") | **Timestamped comments.** Press `N` at any moment, then **Copy feedback** to hand the agent one precise prompt. It resolves each comment and can leave its own. |
| 🎬 | One fixed camera position for the whole video | **Layouts per segment.** Bubble, screen only, full camera, or split, with animated transitions. |
| ✂️ | Razor tools and endless scrubbing | **Fast cutting.** Drag across the waveform and press `C`. Silence detection, in/out points, non-destructive cuts. |
| 🖼️ | Framing surprises after you stop recording | **WYSIWYG.** The recorder preview *is* the final framing; one renderer draws the preview and the export. |
| 🪙 | Sending video to a model burns tokens | **Token-efficient tools.** A whole recording in one storyboard image; silence and scene detection run locally and return compact time ranges. |
| 🔒 | Cloud uploads, plan limits, watermarks | **Local-first.** Everything stays in a folder on your machine. No account, no watermark, no length limit. |
| 🎙️ | Great video, amateur audio | **Studio sound.** Any mic (XLR interfaces too), denoise and −16 LUFS loudness, plus royalty-free generated music. |
| 📱 | Re-recording for vertical social clips | **Every aspect ratio.** 16:9, 9:16, 1:1, 4:3, exported up to 1440p at 60 fps. |

The full reasoning is in **[Why Framecast exists](docs/why.md)**.

## Quick start

You'll need **Node.js 20+**, **ffmpeg** (with `ffprobe`) on your `PATH`, and **Chrome** (other Chromium browsers should work). The macOS-only teleprompter and window cropping also need the Xcode command line tools (`xcode-select --install`); everything else works without them.

```bash
git clone https://github.com/nikasakandelidze/framecast.git
cd framecast
npm install
npm run dev
```

Open **http://localhost:5173** and click **New recording**. On macOS, the first recording asks for screen recording permission for your browser (**System Settings → Privacy & Security → Screen & System Audio Recording**). No ffmpeg yet? `brew install ffmpeg` on macOS, `sudo apt install ffmpeg` on Debian/Ubuntu, or `winget install ffmpeg` on Windows.

## Edit with an agent

Framecast serves MCP at `http://localhost:4317/mcp` while it's running.

**Claude Code:** it's already configured in this folder through [`.mcp.json`](.mcp.json). To use it from anywhere:

```bash
claude mcp add --transport http framecast http://localhost:4317/mcp
```

**Claude Desktop and other stdio clients:** open the **Claude** tab in the editor and copy the ready-made config with your paths filled in. Details are in the [MCP guide](docs/mcp.md#claude-desktop).

Then just ask:

> Look at my latest Framecast recording and add smooth zooms on the important clicks.

> Go through my comments and do what they say, then leave me a note about anything you weren't sure of.

> Import ~/Downloads/teaser.mp4, find the best 15 seconds, make it 9:16 and add a title card.

> Cut every silence longer than a second, add a title card, make a 9:16 version with my camera full screen for the first 3 seconds, and export at 1080p.

**Agent skills:** this repo ships ready-made [skills](.claude/skills/) that Claude Code loads automatically here: `framecast-polish` (a full edit pass), `framecast-comments` (work through your timestamped comments) and `framecast-social-cut` (a vertical or square clip). Copy them into `~/.claude/skills/` to use them from any folder.

## Features

<table>
<tr>
<td width="50%" valign="top">

### 🎥 Record
- Screen, camera, or both
- Any microphone, with a live level meter
- System or tab audio
- **Crop to a window** that follows it as it moves (macOS)
- Private teleprompter under the MacBook notch (or floating anywhere), hidden from all screen capture so it never shows up in the video (macOS)
- Press **M** to drop markers while you talk
- **Import any video** (MP4, MOV, WebM, MKV), including AI-generated clips

</td>
<td width="50%" valign="top">

### ✂️ Edit
- Cinematic zooms with easing and pan
- Waveform cutting, trims and one-click silence removal
- Layout segments with animated transitions
- Title cards, lower thirds, captions and badges
- Timestamped private comments
- Undo/redo shared between you and the agent

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🖼️ Frame
- 16:9, 9:16, 1:1 and 4:3
- Gradient presets or your own wallpaper, with blur and dim
- Padding, corner radius, shadow and screen crop
- Camera bubble shape, size, corner, mirror and border

</td>
<td width="50%" valign="top">

### 📦 Export
- MP4 (H.264 + AAC) at 720p, 1080p or 1440p
- 30 or 60 fps
- Studio sound: denoise, compression, −16 LUFS
- Royalty-free generated background music

</td>
</tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/images/comments.png" alt="Timestamped comments with a Copy prompt for Claude button" /><br /><sub><b>Comments:</b> leave feedback at exact moments, then hand it all to your agent in one prompt.</sub></td>
    <td width="50%"><img src="docs/images/editor.png" alt="The editor with timeline, cuts, a zoom and framing controls" /><br /><sub><b>Editor:</b> waveform cutting, zoom and layout tracks, live framing controls.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/recorder.png" alt="The recorder with a live framed preview" /><br /><sub><b>Recorder:</b> the preview is the final framing.</sub></td>
    <td width="50%"><img src="docs/images/export.png" alt="The export dialog" /><br /><sub><b>Export:</b> up to 1440p at 60 fps with studio sound.</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/teleprompter-notch.svg" alt="On your screen the teleprompter grows out of the MacBook notch; in the recording it isn't there" /><br /><sub><b>Teleprompter (macOS):</b> your script right under the camera, hidden from screen capture, scrolling with your recording. <a href="docs/user-guide.md#teleprompter">How it works</a>.</sub></td>
  </tr>
</table>

## How it compares

There are good open-source screen recorders now. [Cap](https://github.com/CapSoftware/cap) is a great Loom alternative with an agent CLI and MCP server for your library, and [Recordly](https://github.com/webadderallorg/Recordly) is a polished Screen Studio alternative. Framecast's focus is narrower: your agent **edits** the recording, in the editor you have open, with an undo history you share.

| | Framecast | Cap | Recordly | Screen Studio | Loom |
|---|:-:|:-:|:-:|:-:|:-:|
| Open source | ✅ MIT | ✅ AGPL-3.0 | ✅ AGPL-3.0 | – | – |
| Free for local recording and export | ✅ | ✅ (Pro plan for more) | ✅ | Paid | Paid plans |
| App type | Web app (Chrome) | Desktop | Desktop | Desktop | Browser and desktop |
| Recordings stay on your machine | ✅ | ✅ (Studio mode) | ✅ | ✅ | – |
| Zooms and custom framing | ✅ | ✅ | ✅ (auto-zoom) | ✅ | Limited |
| Agent access over MCP | ✅ 25 tools | ✅ library, transcripts, comments | – | – | – |
| Agent edits the timeline (cuts, zooms, layouts), live, with shared undo | ✅ | – | – | – | – |
| Timestamped comments the agent works through | ✅ | Viewer comments | – | – | – |
| macOS, Windows, Linux | ✅ (tested on macOS) | ✅ | ✅ | macOS only | ✅ |

<sub>From each project's own docs as of December 2026; "–" means we couldn't find it there. These projects move fast, so if something is out of date, [open a pull request](CONTRIBUTING.md).</sub>

## Use cases

- **Product demos and launch videos** with zooms on the parts that matter
- **Bug reports** your team (or your agent) can act on, with comments at the exact moment it breaks
- **Pull request walkthroughs** and changelog videos
- **Tutorials and onboarding** with a teleprompter and clean audio
- **Social clips** in 9:16 or 1:1 from the same recording

## Documentation

| Guide | What's inside |
|---|---|
| [Why Framecast exists](docs/why.md) | The problems it solves and the principles behind it |
| [User guide](docs/user-guide.md) | Recording, framing, editing, comments, shortcuts and export |
| [Agents and MCP](docs/mcp.md) | Client setup, all 25 tools, prompts that work well, troubleshooting |
| [Configuration](docs/configuration.md) | Scripts, environment variables, ports and the data folder |
| [Architecture](docs/architecture.md) | How recording, live sync, rendering and export fit together |
| [Troubleshooting](docs/troubleshooting.md) | Permissions, ffmpeg, exports and MCP connection problems |

## Known limitations

Stated up front so you don't find them the hard way:

- **Export runs in real time.** Frames are composited in the browser by the same renderer as the preview, so a 5-minute video takes about 5 minutes, and the tab has to stay visible.
- **Chrome is the tested browser.** Other Chromium browsers should work; Firefox and Safari don't.
- **The teleprompter and window cropping are macOS-only** for now.
- **One video per project.** No multi-clip timeline yet, so several generated clips can't be stitched together inside Framecast yet.
- **No AI video generation built in.** Generate clips with whatever model you like, then import them; Framecast does the editing.
- **Agents need vision.** Choosing zoom targets relies on the model reading frames; text-only models can still cut silences and trim.

## Roadmap

Ideas we'd love help with. Open an issue to discuss one before you start:

- [ ] Local auto-captions and a transcript the agent can search
- [ ] Click highlights and cursor smoothing
- [ ] Auto-zoom suggestions from clicks and typing
- [ ] GIF and WebM export, plus per-platform export presets
- [ ] Multi-clip projects (combine several recordings)
- [ ] Window cropping and the teleprompter on Windows and Linux
- [ ] More MCP clients documented (Cursor, VS Code, Zed)

## Platform support

| | macOS | Windows | Linux |
|---|---|---|---|
| Record, edit, export | ✅ Tested | Should work, untested | Should work, untested |
| System audio | Tab audio | Tab or system audio | Tab audio |
| Crop to a window | ✅ (Xcode command line tools) | Not yet | Not yet |
| Teleprompter (hidden from capture) | ✅ (Xcode command line tools) | Not yet | Not yet |
| MCP server and agent editing | ✅ | Should work | ✅ (checked in CI) |

Framecast is developed on macOS with Chrome. Everything except window cropping and the teleprompter uses standard browser APIs and ffmpeg, so other platforms should work. Reports and fixes are very welcome. See [Configuration](docs/configuration.md) for ports, environment variables and where data is stored.

## FAQ

<details>
<summary><b>Is it really free?</b></summary>

Yes. MIT-licensed, no account, no watermark, no length limit. You only pay for whatever model your agent uses, if you use one.
</details>

<details>
<summary><b>Do I need Claude or any AI to use it?</b></summary>

No. Everything works by hand. The MCP server is there when you want an agent to do the tedious parts.
</details>

<details>
<summary><b>Does my video get uploaded anywhere?</b></summary>

No. Recordings, edits and exports stay in `./data` on your machine. An agent only sees the frames and data it asks for through the MCP tools, and only when you connect one.
</details>

<details>
<summary><b>Which agents work with it?</b></summary>

Any MCP client. Claude Code and Claude Desktop are documented and tested; anything that speaks Streamable HTTP or stdio MCP should work.
</details>

<details>
<summary><b>Why does export take as long as the video?</b></summary>

Frames are composited in your browser with the same renderer as the preview, which guarantees the export matches what you see. Keep the tab visible while it renders.
</details>

<details>
<summary><b>Why a web app instead of a native one?</b></summary>

It runs on any OS with Chrome, there's nothing to install beyond Node and ffmpeg, and anyone who knows TypeScript and React can change it.
</details>

## Contributing

Contributions of every size are welcome: bug reports, docs, platform testing and code. Start with [CONTRIBUTING.md](CONTRIBUTING.md) (coding agents: [AGENTS.md](AGENTS.md)), and please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues go through [SECURITY.md](SECURITY.md).

**If Framecast saves you time, give it a ⭐. It helps other people find it.**

## License

[MIT](LICENSE)
