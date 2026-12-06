---
name: framecast-social-cut
description: Reframe a Framecast recording as a vertical 9:16 (TikTok, Reels, Shorts) or square 1:1 (LinkedIn, X) clip over MCP - pick the best segment, switch the aspect, reposition the camera, zoom so UI stays readable, add captions, and export. Use when the user wants a vertical, portrait, square, mobile or social version of a recording.
---

# Make a social cut of a Framecast recording

A landscape screen recording shrunk into a 9:16 frame is unreadable. A good social cut is short, tightly zoomed, and leads with a face or a hook.

## Before you change anything

A project has one edit state, so a social cut replaces the current framing, trim and layouts of **this** project. If it already has a finished landscape edit, ask before changing it, and suggest exporting the landscape version first (`export_video`) so they keep that MP4. Note the current `edit.style` and trim from `get_project` so you can tell them how to get back; every step is also undoable in the editor.

## Steps

1. `list_projects` → `get_project`. Read notes and script. `get_storyboard` and `detect_silences`.
2. **Pick the clip.** Social clips work at 15–60 s. If the source is longer, find the strongest self-contained stretch (the "aha" moment, a result appearing) and `set_trim` to it, then `add_cuts` for silences > ~0.6 s inside it (tighter than a normal edit). Tell the user which span you picked and why.
3. **Reframe.** `set_style` with `aspect: "9:16"` (or `"1:1"`), smaller `padding` (~0.03–0.05) so the screen fills more of the frame.
4. **Camera.** If the recording has a camera:
   - Open with `set_layout_segments` mode `camera` for the first 2–3 s (the hook, a face stops the scroll), then `split` or `pip` for the rest. `split` works well in 9:16 because it stacks screen and face.
   - `set_camera` with a larger `size` (~0.22–0.3) and a `position` that doesn't cover the UI you're showing (check with `get_frames`).
5. **Zoom more than usual.** In 9:16 the screen is tiny. Cover most of the screen-only stretches with zooms at scale ~2.0–2.8 centered on where the action is (measure focus points on `get_frames` output, 0–1 over the raw frame), chaining them with pans (`to_x`/`to_y`) rather than zooming in and out often.
6. **Text.** A `title` or `badge` hook in the first 2 s if the user gave you one. Use `caption` overlays for key lines when the user asks for captions; keep each under ~6 words and on screen 1.5–3 s. Don't invent claims about the product.
7. `set_audio` `enhance: true`.
8. Summarize the clip (span, length, layout plan, zooms) and export only if asked: `export_video` with `height: 1080` (1080×1920 output) and `fps: 30`, or 60 for fast scrolling. It needs the editor open in a browser tab.

All times are source seconds.
