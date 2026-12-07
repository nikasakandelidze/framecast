# User guide

This guide walks through a recording from start to finish: set up, record, edit, export.

- [Recording](#recording)
- [Importing a video](#importing-a-video)
- [Teleprompter](#teleprompter)
- [Framing](#framing)
- [Editing](#editing)
- [Private notes](#private-notes)
- [Exporting](#exporting)
- [Keyboard shortcuts](#keyboard-shortcuts)

---

## Recording

Open the app (http://localhost:5173 with `npm run dev`) and click **New recording**.

![The recorder](images/recorder.png)

### Sources

| Option | What it does |
|---|---|
| **Record** | `Screen + Camera`, `Screen` or `Camera`. |
| **Screen** | Opens the browser's picker so you can share a whole screen, a window or a tab. |
| **Crop to window** *(macOS)* | Records the entire screen but cuts each frame down to one window, following it as it moves. Use it when you want overlays from other apps (a cursor highlighter, for example) in the video, which a plain window share would leave out. The first use compiles a small Swift helper, so it needs the Xcode command line tools (`xcode-select --install`). |
| **Camera** | Any connected camera. |
| **Microphone** | Any input device, including USB and XLR audio interfaces. A live meter shows the level. |
| **Browser noise suppression** | The browser's built-in noise suppression for the mic. Turn it off for a good mic in a quiet room. |
| **Capture system / tab audio** | Also records the audio of what you share. Chrome can always capture tab audio; whole-screen audio depends on the OS. |

Your choices are remembered for next time.

### While recording

- The preview shows exactly how the video will be framed.
- Press **M** to drop a timestamped marker. Markers become notes in the editor.
- Pause and resume at any time.
- Click **Stop** and the recording opens in the editor.

> **Tip:** To keep the Framecast tab out of the video, share a single window or tab rather than the entire screen, or use **Crop to window**. The teleprompter is hidden from screen capture, so it never shows up either way.

---

## Importing a video

You don't have to record in Framecast to edit in it. Click **Import video** in the library and pick a `.mp4`, `.mov`, `.m4v`, `.webm` or `.mkv` file: a clip from an AI video model (Veo, Sora, Runway, Kling and so on), a render from your own script, or a recording made with another tool.

The video becomes a new project and plays as the screen track, with no camera. Zooms, cuts, layouts, text, framing, comments, export and every MCP tool work on it exactly as they do on a recording. WebM files are used as they are; other formats are converted to WebM first, which takes a while for long videos. The original file isn't changed.

An agent can do the same with the `import_video` tool:

> Import ~/Downloads/launch-teaser.mp4 into Framecast, cut it to the best 15 seconds and add a title card.

## Teleprompter

*macOS only.* Read your script while looking at the camera, without it ever showing up in the video.

![On your screen the prompter grows out of the notch; in the recording it isn't there](images/teleprompter-notch.svg)

### Write your script

The **Teleprompter** section is in the recorder's sidebar. Paste or write your script there.

<img src="images/teleprompter-controls.png" width="340" align="right" alt="The teleprompter controls in the recorder: script, word count, Show prompter, Notch or Floating, and the global shortcuts" />

- Start a new section with a Markdown heading (`# Intro`) or a divider line (`---`). Sections become **cues** you can jump between.
- Below the script you'll see the word count and an estimated read time (at about 140 words per minute).
- The script is saved with your recorder settings and attached to the recording, so the agent can read it later through `get_project`.

### Show it

Click **Show prompter** and pick where it appears:

| Mode | Where |
|---|---|
| **Notch** | Grows out of the MacBook camera notch, so your eyes stay next to the lens. Macs without a notch show it at the top center of the screen. |
| **Floating** | A window you can drag and resize anywhere, with adjustable background opacity. |

The first time, Framecast compiles the prompter with the Xcode command line tools (`xcode-select --install`), which takes a few seconds.

<br clear="right" />

### Hidden from screen capture

The prompter is a native macOS panel that asks the system to exclude it from screen capture, so it doesn't appear in your Framecast recording, even when you share the entire screen. It floats above other windows, including full-screen apps, and stays with you across Spaces.

### Follow the recording

With **Follow the recording** on (the default), you don't have to touch the prompter at all: it starts from the top when recording starts, pauses when you pause, and hides when you stop.

While it's showing, the recorder sidebar has live controls: a progress bar, back to start, slower and faster, pause and resume, the current speed and time left, and a chip for each section so you can jump to it. Hover the prompter itself to pause it and reach its own controls.

### Settings

Open **Prompter settings** to change:

| Setting | Range |
|---|---|
| Speed | 1–15 |
| Text size | 12–56 pt |
| Line spacing | 0–24 |
| Text and accent colors | Any color (section titles and the progress bar use the accent) |
| Notch width and height | 300–900 × 80–420 px |
| Floating background | 40–100% opacity |
| Countdown | Off to 10 s before it starts scrolling when you click **Show prompter** |
| Pause while the pointer is over it | On by default |
| Center the text | Off by default |
| Mirror | For use with teleprompter glass |

Settings apply live while the prompter is showing, and **Reset settings** brings back the defaults.

### Shortcuts

These work from any app, so you never have to switch back to the browser:

| Keys | Action |
|---|---|
| `⌃⌥Space` | Start / pause |
| `⌃⌥↑` / `⌃⌥↓` | Faster / slower |
| `⌃⌥→` / `⌃⌥←` | Next / previous section |
| `⌃⌥R` | Back to start |
| `⌃⌥Esc` | Hide |

If another app already uses one of these, the recorder tells you which.

---

## Framing

Framing settings live in the **Frame** and **Camera** tabs of the editor. You can also set them before recording.

| Setting | Options |
|---|---|
| Aspect ratio | 16:9, 9:16, 1:1, 4:3 |
| Background | Presets (aurora, sunset, ocean, midnight, peach, forest, candy, graphite, snow, lime), custom colors, or your own wallpaper image with blur and dim |
| Frame | Padding, corner radius, shadow |
| Crop screen | Drag on the thumbnail to cut away a browser bar, a second monitor or empty space. Applies to the whole video. |
| Default layout | **Bubble** (screen with camera bubble), **Screen** only, **Camera** full frame, or **Split** |
| Camera bubble | Shape (circle, rounded, square), size, corner, mirror, border width and color |

---

## Editing

![The editor](images/editor.png)

The editor has three areas: the preview, the timeline with its tracks (Video, Voice, Zooms, Layout, Text, Comments), and the inspector on the right.

### Zooms

Press **Z** (or click **Zoom**) to add a zoom at the playhead. Then drag it on the timeline to set its timing, and click on the preview to set the focus point. Each zoom has a scale, an easing (`smooth`, `snappy` or `linear`) and an optional pan target, so the camera can follow the action, such as typing across a form.

### Cuts and trims

- Drag across the **Video** track to select a range, then press **C** or **Delete** to cut it.
- Press **I** and **O** to mark in and out points.
- Press **[** or **]** to trim the start or end to the playhead.
- **Silences** finds dead air in the mic track and suggests cuts.

Cuts don't touch the original recording. They're just part of the edit, and you can remove them later.

### Layouts

Layout segments switch between Bubble, Screen, Camera and Split for part of the video, with animated transitions. A common pattern: full-frame camera for the intro, then the screen with a bubble.

### Text

Press **T** to add a text overlay. Styles:

| Style | Use it for |
|---|---|
| `title` | A big, centered title card |
| `lower-third` | A name and role in the bottom left |
| `caption` | A subtitle pill at the bottom center |
| `badge` | A small label in the top left |

### Voice clips

Use a voice clip to re-record a line you fumbled, fill a spot where the mic dropped out, or add a voiceover.

- **Record:** put the playhead where the line starts and click **Voice** (or **Record at playhead** in the **Audio** tab). The video plays two seconds before the playhead with its sound, then mutes and records your mic while the picture keeps playing, so you can speak in time with your lips. Press `Space` or **Stop** to finish, or `Esc` to discard. Recording also stops at a cut or the end of the video.
- **Import:** **Import audio…** in the **Audio** tab places any audio file (WAV, MP3, M4A, WebM…) at the playhead.

Clips show on the **Voice** lane. Drag one to move it, or drag its edges to trim it. Select it to nudge it by a frame or 0.1 s until it matches your lips, set its volume, and choose whether the recording's own sound is **Muted** under it (the default) or **Mixed in**. The preview and the export both play clips; the export applies **Studio sound** to them along with the rest of the audio.

### Undo and history

**⌘Z** / **Ctrl+Z** undoes and **⇧⌘Z** / **Ctrl+Shift+Z** redoes, for your edits and Claude's alike. The **Claude** tab shows an activity log of every change and who made it.

---

## Private notes

Notes help you plan and review. They never show up in the exported video.

- **Teleprompter (macOS):** your script, shown next to the camera and hidden from the recording. See [Teleprompter](#teleprompter).
- **Markers:** press **M** while recording.
- **Comments:** press **N** in the editor to leave a timestamped note. Notes appear as pins on the timeline and as a hint over the preview at that moment.
- **Copy feedback:** the **Copy feedback** button in the header (or **Copy prompt for Claude** in the Comments tab) turns every open comment into one paste-ready prompt with exact timestamps. Paste it into your agent.
- **With an agent:** Claude reads your notes as instructions (for example, "zoom on the pricing table here") and marks them done once handled. It can also leave its own review notes for you.

![Timestamped comments in the editor](images/comments.png)

---

## Exporting

Click **Export**.

![Export dialog](images/export.png)

| Option | Values |
|---|---|
| Resolution | 720p, 1080p (recommended), 1440p |
| Frame rate | 30 fps, 60 fps |

The export renders in your browser tab in real time, so it takes about as long as the edited video. **Keep the tab visible** while it renders; background tabs are throttled. The server then encodes an MP4 (H.264 + AAC) with ffmpeg and applies the audio settings from the **Audio** tab:

- **Studio sound:** denoise, compression and loudness normalization to −16 LUFS.
- **Volume:** overall gain.
- **Background music** (set with Claude, `set_audio`): a soft ambient bed generated on your machine, ducked under your voice. Nothing is downloaded, so there's no licensing to worry about.

Finished files are saved in `data/projects/<id>/exports/` and listed under **Previous exports**.

---

## Keyboard shortcuts

### Editor

| Key | Action |
|---|---|
| `Space` | Play / pause |
| `←` / `→` | Step one frame (hold `Shift` for one second) |
| `Z` | Add a zoom |
| `C` | Cut the selected range (or add a cut at the playhead) |
| `Delete` / `Backspace` | Cut the selected range, or delete the selected item |
| `I` / `O` | Mark in / out |
| `[` / `]` | Trim start / end to the playhead |
| `T` | Add a text overlay |
| `N` | Add a note at the playhead |
| `Space` / `Esc` while recording a voice clip | Stop / discard it |
| `Esc` | Clear the selection |
| `⌘Z` / `Ctrl+Z` | Undo |
| `⇧⌘Z` / `Ctrl+Shift+Z` | Redo |
| `⌘` + scroll | Zoom the timeline |

### Recorder

| Key | Action |
|---|---|
| `M` | Drop a marker |

For the teleprompter shortcuts, see [Teleprompter → Shortcuts](#shortcuts).
