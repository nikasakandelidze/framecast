---
name: framecast-comments
description: Work through the timestamped comments (private notes) a user left on a Framecast recording - do what each one asks, mark it done, and leave reply notes for anything unclear. Use when the user says "address my comments", "do what my notes say", pastes Framecast's "Copy feedback" prompt, or asks for a review pass on a recording.
---

# Address comments on a Framecast recording

Users press `N` in the editor to leave notes at exact moments ("zoom on the chart here", "cut this", "this part drags"). They're never rendered in the video. Your job is to act on each one, resolve it, and leave the user a clear trail.

## Steps

1. `list_projects` → the project the user named, or the newest. If they pasted the "Copy feedback" prompt, it includes the project id and the comment list; still read the project, since the notes may have changed since they copied it.
2. `get_project`. Collect `edit.notes` with `author: "user"` where `done` is not true, sorted by `time`. Also read `script` for context. Notes with `author: "claude"` are your own earlier replies; read them for context but don't act on them.
3. If there are no open notes, say so and stop. Don't invent work.
4. For each open note, in order:
   - `get_frames` at the note's `time` (and ~1–2 s around it when the note is about a span) so you see what the user saw.
   - Decide what the note asks for and apply the smallest edit that does it:

     | The note says something like | Do |
     |---|---|
     | "zoom here", "show the button" | `add_zooms` centered on the element in the frame (scale ~1.8, 2–4 s). |
     | "cut this", "mistake", "remove" | `add_cuts` around the bad part. Use `detect_silences` or frames to find clean boundaries. |
     | "too long", "drags", "speed up" | Cut the dead air in that span (`detect_silences`), not the content. |
     | "start here" / "end here" | `set_trim`. |
     | "add a title / label / caption" | `add_texts` with the text they wrote, in the matching style. |
     | "show my face", "camera full screen" | `set_layout_segments` with `camera` (or `split`) for that span. |
     | "wrong zoom" | `update_zoom` the existing zoom at that time (find it in `edit.zooms`) instead of stacking a new one. |

   - `update_note` with `done: true` once it's handled.
   - If the note is ambiguous, or doing it would undo something the user clearly wanted, don't guess: leave it open and `add_notes` a reply at the same time ("Did you mean the whole section until 0:42, or just this sentence?").
5. Keep edits small and one per note, so each shows up separately in the user's undo history.

## Report

List each note as one line: its timestamp, what it asked, what you did (or the question you left). End with how many are resolved and how many need the user. Remind them every change is undoable in the editor. Don't export unless asked.

All times are source seconds, the same clock the notes use, so use note times directly.
