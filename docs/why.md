# Why Framecast exists

Recording a demo takes two minutes. Making it good takes two hours: trimming dead air, zooming into the right button, fixing the framing, re-exporting a vertical cut for social. AI agents can now do most of that work, but today's screen recorders weren't built for them. Agents can't see the video, can't make precise edits, and you can't point at the exact moment you want changed.

Framecast is open source so you don't have to spend your own tokens and weekends building this from scratch. Use it, fork it, and make it better.

Every design decision below targets a specific problem with existing recorders.

---

## 1. Fully web-based

**The problem:** native recorders are tied to one OS, need installers, updates and permissions dialogs, and are hard to change.

**Framecast:** it's a web app. `npm install && npm run dev`, open Chrome, record. The whole stack is ~7,000 lines of TypeScript (React, Vite, Express and ffmpeg), so it's easy to read, hack on and extend. There are no native dependencies except two optional macOS helpers (window cropping and the teleprompter), which Framecast compiles itself on first use.

## 2. Agent-first, with a local MCP server

**The problem:** recorders bolt on AI as a black box ("auto-edit") or not at all. You can't bring your own agent, and you can't steer it.

**Framecast:** a native [MCP](https://modelcontextprotocol.io) server with 24 tools, running locally next to the app. Any MCP client can drive it: Claude Code, Claude Desktop or your own agent.

- **Agents can see.** `get_storyboard` and `get_frames` return images of the recording, so the agent picks zoom targets from what's actually on screen.
- **Edits are live.** Every change appears in your open editor as the agent makes it. You watch it work.
- **Shared undo.** Human and agent edits go into the same history. Don't like what the agent did? ⌘Z.
- **Full attribution.** The activity log shows who changed what and when.
- **It's the same engine.** Tools call the same functions as the UI, so anything the agent does you can adjust by hand, and the other way round.

![An agent editing live: a zoom, a background, a caption, a split layout and a vertical crop appear one after another](images/agent-editing.gif)

## 3. Timestamped comments for precise feedback

**The problem:** telling an agent (or a person) what to fix in a video is vague. "Cut the boring part near the start" leads to a lot of back and forth.

**Framecast:** press **N** anywhere on the timeline to leave a private comment at that exact moment. Comments show as pins on the timeline and never appear in the video. Then:

- **Copy feedback** turns every open comment into one paste-ready prompt with exact timestamps.
- The agent reads comments through MCP, makes each change, and marks it resolved.
- The agent can leave its own review comments ("I wasn't sure which button you meant at 0:41") instead of guessing.
- The **M** markers you drop while recording become comments too, and the agent can read your teleprompter script.

![Timestamped comments in the editor with the Copy prompt for Claude button](images/comments.png)

## 4. Layouts that change during the video

**The problem:** most recorders give you one fixed camera position for the whole video.

**Framecast:** four layouts (camera **bubble** over the screen, **screen** only, full-frame **camera**, and **split**) that you can switch per segment, with animated transitions. Open on your face, cut to the product, go split screen for the explanation. Bubble shape, size, corner and border are all adjustable.

## 5. A cutting experience that's actually fast

**The problem:** cutting in a general-purpose video editor means razor tools, ripple deletes and a lot of scrubbing.

**Framecast:**

- **Drag across the waveform** to select, press **C** or **Delete**. Done.
- **I / O** to mark in and out, **[ / ]** to trim the ends to the playhead.
- **Silences** finds dead air for you; the agent can use the same detection with `detect_silences`.
- **Non-destructive:** cuts are just ranges over the original recording. Remove or resize them any time.
- The header shows the original length and the **final** length, so you always know where you are.

## 6. What you see while recording is the final video

**The problem:** you record, then discover the framing is off and the camera covers the button you were clicking.

**Framecast:** the recorder preview *is* the final framing: background, padding, corners, shadow and camera bubble. The same renderer draws the editor preview and the export, so there are no surprises.

## 7. Token-efficient by design

**The problem:** sending video to a model is expensive, and an agent that has to process raw media burns through tokens fast.

**Framecast does the heavy lifting locally** and gives the agent compact results:

- `get_storyboard` puts a whole recording into **one** contact-sheet image instead of dozens of frames.
- `detect_silences` and `detect_scene_changes` run ffmpeg on your machine and return short lists of time ranges.
- All times are **source seconds**, so the agent never has to recompute positions after a cut.
- The full edit state is a small JSON document the agent can read in one call.

## 8. Local-first and private

**The problem:** cloud recorders upload everything, limit length or features on free plans, and lock your videos in their platform.

**Framecast:** recordings, edits and exports stay in a folder on your machine. No account, no upload, no watermark, no length limit. The project format is plain JSON next to the raw WebM files, so it's easy to back up, script or move.

## 9. Studio-quality audio without a studio

**The problem:** great video with bad audio still feels amateur.

**Framecast:** pick any input (USB and XLR interfaces included) with a live level meter. On export, **studio sound** removes hiss, evens out levels and normalizes loudness to −16 LUFS. Optional background music is generated on your machine, so it's royalty-free and never repeats audibly.

## 10. Ready for every platform you post to

**The problem:** a landscape demo for the docs and a vertical clip for social usually means recording twice.

**Framecast:** switch between 16:9, 9:16, 1:1 and 4:3 at any time, and export at up to 1440p and 60 fps. Ask the agent for "a vertical version with the camera full screen for the intro" and it's done.

## 11. A private teleprompter

**The problem:** you either read from a second screen (and it shows) or forget what you meant to say.

**Framecast (macOS):** write your script before you record and show it right under the MacBook notch, next to the camera, or in a floating window. The prompter is hidden from all screen capture, so it never appears in the video, even when you share the entire screen. It can follow the recording (start, pause and hide with it), and the script carries over into the editor for the agent to read.

![On your screen the prompter grows out of the notch; in the recording it isn't there](images/teleprompter-notch.svg)

More in the [user guide](user-guide.md#teleprompter).

---

## Principles

1. **Local first.** Your recordings never leave your machine unless you send them somewhere.
2. **Agents are first-class users.** Every action in the UI should be possible through MCP, and the other way round.
3. **Humans stay in control.** Agent edits are live, visible, attributed and undoable.
4. **One renderer.** Preview and export must always match.
5. **Non-destructive.** The original recording is never modified.
6. **Good defaults.** A recording should look polished before you touch a single setting.
