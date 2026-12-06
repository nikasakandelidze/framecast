---
name: framecast-polish
description: Turn a raw Framecast screen recording into a polished demo over MCP - trim the ends, cut dead air and mistakes, add cinematic zooms on the important moments, frame it, add a title card, and export. Use when the user asks to edit, polish, clean up, tighten or "make good" a Framecast recording, or to add zooms to it.
---

# Polish a Framecast recording

You're editing the user's recording through the `framecast` MCP server. Every edit appears live in their open editor and can be undone there, so work in small, clearly named steps they can follow.

If the `framecast` tools aren't available, the app probably isn't running: ask the user to run `npm run dev` in the Framecast folder (or start it yourself if you're in that repo), then retry. Calls fail with "Framecast isn't running" in that case.

## 1. Understand before editing

1. `list_projects`. Use the project the user named; otherwise the newest one. Say which one you picked.
2. `get_project`. Note `sourceDuration`, `hasScreen`, `hasCamera`, `screenSize`, existing `edit` items, and especially **`edit.notes`** and **`script`**. Unresolved notes are instructions from the user. Do what they say as part of this pass (see the `framecast-comments` skill for how to resolve them).
3. If the project already has zooms, cuts or texts, don't wipe them. Ask before using `clear`.
4. `get_storyboard` (12–16 frames) to learn what happens and roughly when.
5. `detect_scene_changes` to find page loads, navigations and modals: these are your zoom and chapter candidates.
6. `detect_silences` (defaults are fine; raise `min_duration` to ~1.0 for a talky video) to find dead air.

**All times are source seconds** into the raw recording, including after you add cuts. Never convert to output time.

## 2. Tighten

- `set_trim` to drop the fumbling at the start (before the first meaningful action or word) and the reach for the stop button at the end. Check with `get_frames` at the candidate in/out points.
- `add_cuts` for silences longer than about a second. Leave ~0.15–0.25 s of breathing room on each side of speech so cuts don't clip words: shrink each silence range inward before cutting. Skip silences where something important happens on screen (check scene changes, or `get_frames` if unsure).
- Cut obvious mistakes the notes or the script point at.

## 3. Zoom on what matters

For each important moment (a click on a key button, a form being filled, a chart appearing, a result loading):

1. `get_frames` at that exact time (and a second or two after) to see the UI.
2. Estimate the focus point `x`, `y` as fractions 0–1 of the **raw** frame (0,0 top-left). Frames from `get_frames` are the raw uncropped frame, so measure on them directly.
3. `add_zooms` with `scale` 1.6–2.2 (go higher only for tiny UI), 2–6 s long, starting ~0.3 s before the action. Use `to_x`/`to_y` to pan when the action moves (typing across a form, a cursor travelling). `easing: "smooth"` by default, `"snappy"` for quick UI hops.
4. Leave gaps between zooms (at least ~1 s zoomed out) so the viewer gets their bearings. Don't zoom more than roughly a third of the video.

Spot-check one or two zooms with `get_frames` at the focus time; if the element isn't where you aimed, `update_zoom`.

## 4. Frame and finish

- `set_style` only if the user hasn't styled it already: a background preset (`aurora`, `ocean`, `midnight`, `graphite`, `snow`, ...), padding ~0.06–0.09, radius ~12–18, shadow on.
- If there's a camera: an intro with `set_layout_segments` mode `camera` for the first 2–4 s of talking-head, then `pip`, is a strong default. `set_camera` for shape/corner if the bubble covers important UI (check frames).
- `add_texts`: one `title` card over the opening (2–3 s) if the user gave you a title or it's obvious; `lower-third` for the speaker's name if they gave it. Don't invent product names or people's names.
- `set_audio` with `enhance: true` (studio sound). Add `music: true` only if the user asked for music.

## 5. Report and export

- Leave `add_notes` at moments you weren't sure about ("Cut 0.8 s here. Restore if you wanted the pause.") instead of guessing silently.
- Summarize what you did in a few lines: trim, number of cuts and seconds saved, zooms (with times), style. Mention that everything is undoable in the editor.
- Export only if the user asked. `export_video` (1080p 30 fps default, 60 fps for fast UI motion) needs the editor open in a browser tab and takes about as long as the video. Poll `get_project` for `exports[].status` and report the output `file` path when it's `done`.
