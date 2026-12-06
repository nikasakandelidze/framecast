import { keptSegments, outputDuration, type EditState, type Project } from "../shared/types";
import { drawFrame, outputSize, preloadImage } from "./render";
import { api, upload } from "./api";

export interface ExportOpts {
  height: number;
  fps: number;
}

function loadVideo(src: string, muted: boolean): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.preload = "auto";
    v.muted = muted;
    v.playsInline = true;
    v.src = src;
    v.oncanplay = () => resolve(v);
    v.onerror = () => reject(new Error(`Could not load ${src}`));
    v.load();
  });
}

function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((res) => {
    if (Math.abs(v.currentTime - t) < 0.001) return res();
    const done = () => {
      v.removeEventListener("seeked", done);
      res();
    };
    v.addEventListener("seeked", done);
    v.currentTime = t;
  });
}

/**
 * Frame ticker for the real-time render. rAF stops in hidden tabs (e.g. while you're looking at Claude),
 * so when the page is hidden we tick from a Web Worker timer, which Chrome doesn't throttle.
 */
function startTicker(fps: number, cb: () => void): () => void {
  // Always drive the render from a worker timer. requestAnimationFrame is throttled (down to ~1 fps)
  // whenever the page isn't actually painted (occluded window, hidden pane), even when
  // document.hidden is false; worker timers keep their rate.
  let stopped = false;
  const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), 4);`], { type: "text/javascript" }));
  const worker = new Worker(url);
  worker.onmessage = () => {
    if (!stopped) cb();
  };
  return () => {
    stopped = true;
    worker.terminate();
    URL.revokeObjectURL(url);
  };
}

function pickMime() {
  return ["video/webm;codecs=h264,opus", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m))!;
}

interface Deck {
  screen: HTMLVideoElement | null;
  camera: HTMLVideoElement | null;
  master: HTMLVideoElement;
  follower: HTMLVideoElement | null;
  gain: GainNode | null;
}

interface Seg {
  start: number;
  end: number;
  /** dissolve length into the next segment (0 = hard cut) */
  xOut: number;
}

/**
 * Plan the playback segments. With dissolves, each join is centred on the cut: the outgoing
 * segment runs X/2 past its end and the incoming one starts X/2 early, and the two overlap for X.
 * Output length is unchanged. Joins next to very short segments fall back to a hard cut.
 */
export function planSegments(edit: EditState, duration: number): Seg[] {
  const kept = keptSegments(edit);
  const X = edit.transition?.style === "dissolve" ? Math.min(1, Math.max(0.1, edit.transition.duration)) : 0;
  const segs: Seg[] = kept.map(([a, b]) => ({ start: a, end: b, xOut: 0 }));
  if (!X) return segs;
  for (let i = 0; i < segs.length - 1; i++) {
    const a = segs[i];
    const b = segs[i + 1];
    // per-join override: the cut(s) covering this gap may set their own dissolve length
    const gapCuts = edit.cuts.filter((c) => c.start < kept[i + 1][0] && c.end > kept[i][1]);
    const fades = gapCuts.map((c) => c.fade).filter((f): f is number => typeof f === "number");
    const Xj = fades.length ? Math.min(X, ...fades) : X;
    if (Xj < 0.02) continue;
    const half = Xj / 2;
    const okA = kept[i][1] - kept[i][0] > Xj * 1.5 && kept[i][1] + half <= duration;
    const okB = kept[i + 1][1] - kept[i + 1][0] > Xj * 1.5 && kept[i + 1][0] - half >= 0;
    if (!okA || !okB) continue;
    a.end = kept[i][1] + half;
    b.start = kept[i + 1][0] - half;
    a.xOut = Xj;
  }
  return segs;
}

/**
 * Renders the edited video in real time onto a canvas and records it, then uploads it
 * to the server which encodes the final H.264/AAC MP4 (with audio enhancement + music).
 *
 * Two decks of video elements alternate between segments: while one plays, the next segment is
 * already cued on the other, so joins are seamless (hard cuts or dissolves).
 */
export async function exportVideo(
  project: Project,
  edit: EditState,
  opts: ExportOpts,
  onProgress: (phase: string, frac: number) => void,
  signal: { cancelled: boolean },
): Promise<string> {
  const { w, h } = outputSize(edit.style.aspect, opts.height);
  const xid = (await api.startExport(project.id, `${w}x${h}@${opts.fps}`)).id;
  let audioCtx: AudioContext | null = null;
  const videos: HTMLVideoElement[] = [];
  try {
    const base = `/media/${project.id}`;
    const masterIsCamera = !project.hasScreen || project.audioIn === "camera";
    const hasAudio = project.audioIn !== "none";
    await preloadImage(edit.style.background.image);

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { alpha: false })!;
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const octx = off.getContext("2d", { alpha: false })!;
    // Manual frame capture: we push a frame only when the camera has a new frame (see emit()),
    // so the output has one frame per source frame — no duplicates, no drops.
    const stream = canvas.captureStream(0);
    const vtrack = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;

    let dest: MediaStreamAudioDestinationNode | null = null;
    if (hasAudio) {
      audioCtx = new AudioContext({ sampleRate: 48000 });
      await audioCtx.resume();
      dest = audioCtx.createMediaStreamDestination();
      stream.addTrack(dest.stream.getAudioTracks()[0]);
    }

    // Every element stays unmuted (each has an audio track, silent if need be) so Chrome never
    // throttles it in a background tab; only the master's audio reaches the recording.
    const files: { screen?: string; camera?: string; cameraPts?: number[] } = await fetch(`/api/projects/${project.id}/export-media`, { method: "POST" })
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
    const sink = audioCtx ? audioCtx.createGain() : null;
    if (sink && audioCtx) {
      sink.gain.value = 0;
      sink.connect(audioCtx.destination);
    }
    const makeDeck = async (): Promise<Deck> => {
      const screen = project.hasScreen ? await loadVideo(`${base}/${files.screen ?? "screen.webm"}`, !audioCtx) : null;
      const camera = project.hasCamera ? await loadVideo(`${base}/${files.camera ?? "camera.webm"}`, !audioCtx) : null;
      videos.push(...([screen, camera].filter(Boolean) as HTMLVideoElement[]));
      const master = (masterIsCamera ? camera : screen)!;
      const follower = masterIsCamera ? screen : camera;
      let gain: GainNode | null = null;
      if (audioCtx && dest) {
        gain = audioCtx.createGain();
        gain.gain.value = 0;
        audioCtx.createMediaElementSource(master).connect(gain).connect(dest);
        if (follower && sink) audioCtx.createMediaElementSource(follower).connect(sink);
      }
      return { screen, camera, master, follower, gain };
    };
    const decks = [await makeDeck(), await makeDeck()];

    const ramp = (d: Deck, to: number, secs: number) => {
      if (!d.gain || !audioCtx) return;
      const now = audioCtx.currentTime;
      d.gain.gain.cancelScheduledValues(now);
      d.gain.gain.setValueAtTime(d.gain.gain.value, now);
      d.gain.gain.linearRampToValueAtTime(to, now + secs);
    };
    const cue = (d: Deck, t: number) => Promise.all([d.screen, d.camera].filter(Boolean).map((v) => seek(v!, t)));
    const play = (d: Deck) => {
      if (d.follower) d.follower.playbackRate = 1;
      d.master.play().catch(() => {});
      d.follower?.play().catch(() => {});
    };
    const stopDeck = (d: Deck) => {
      d.master.pause();
      d.follower?.pause();
    };
    const sync = (d: Deck) => {
      if (!d.follower) return;
      const drift = d.follower.currentTime - d.master.currentTime;
      if (Math.abs(drift) > 0.5) d.follower.currentTime = d.master.currentTime;
      else d.follower.playbackRate = Math.abs(drift) < 0.03 ? 1 : drift > 0 ? 0.92 : 1.08;
    };
    const drawDeck = (c: CanvasRenderingContext2D, d: Deck, t: number) => drawFrame(c, w, h, t, edit, { screen: d.screen, camera: d.camera });

    // index of the source frame currently shown: real camera frames if we know them, else a fixed grid
    const pts = files.cameraPts && files.cameraPts.length > 10 ? files.cameraPts : null;
    const frameIndex = (d: Deck) => {
      if (pts && d.camera) {
        const x = d.camera.currentTime + 0.001;
        let lo = 0;
        let hi = pts.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (pts[mid] <= x) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      }
      return Math.floor(d.master.currentTime * opts.fps + 0.001);
    };
    let lastIdx = -1;
    /** true when the current deck has advanced to a new source frame since the last emitted frame */
    const newFrame = (d: Deck) => {
      const i = frameIndex(d);
      if (i === lastIdx) return false;
      lastIdx = i;
      return true;
    };
    const emit = () => vtrack.requestFrame();

    const bitrate = opts.height >= 1440 ? 30_000_000 : opts.height >= 1080 ? 18_000_000 : 9_000_000;
    const rec = new MediaRecorder(stream, { mimeType: pickMime(), videoBitsPerSecond: bitrate, audioBitsPerSecond: 256_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise<void>((r) => (rec.onstop = () => r()));

    const segs = planSegments(edit, project.duration);
    if (!segs.length) throw new Error("Nothing to export: the trims and cuts remove the whole video.");
    const total = outputDuration(edit);
    const FADE = 0.015;
    const PREROLL = 0.4;
    let done = 0;

    // First segment: pre-roll so decoders are running before recording starts.
    let cur = decks[0];
    let nxt = decks[1];
    await cue(cur, Math.max(0, segs[0].start - PREROLL));
    if (segs[1]) await cue(nxt, segs[1].start);
    play(cur);

    let pendingCue: number | null = null;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const next = segs[i + 1];
      const X = seg.xOut;
      const first = i === 0;
      const hardIn = first || segs[i - 1].xOut === 0;

      await new Promise<void>((resolve, reject) => {
        let started = !hardIn; // after a dissolve we are already recording
        let lastT = -1;
        let still = performance.now();
        let fadingOut = false;
        let mixing = false;
        let finished = false;
        const stop = startTicker(opts.fps, () => {
          if (finished) return;
          if (signal.cancelled) {
            finished = true;
            stop();
            return reject(new Error("Export cancelled"));
          }
          const t = cur.master.currentTime;
          if (pendingCue !== null && started && t - seg.start > Math.min(0.8, (seg.end - seg.start) / 3)) {
            const target = pendingCue;
            pendingCue = null;
            cue(nxt, target);
          }
          sync(cur);
          if (!started) {
            if (t < seg.start - 0.5 / opts.fps) return; // pre-roll / cueing
            started = true;
            lastIdx = -1;
            newFrame(cur);
            drawDeck(ctx, cur, Math.max(t, seg.start));
            if (rec.state === "inactive") rec.start(1000);
            else if (rec.state === "paused") rec.resume();
            emit();
            ramp(cur, 1, FADE);
            lastT = t;
            return;
          }
          // stall guard (not during a dissolve: both decks must keep running together):
          // if the media clock hasn't moved for 120 ms, hold the recorder until it does
          const now = performance.now();
          if (t !== lastT) {
            lastT = t;
            still = now;
            if (rec.state === "paused") rec.resume();
          } else if (!mixing && !cur.master.ended && now - still > 120) {
            if (rec.state === "recording") rec.pause();
            return;
          }

          const xStart = seg.end - X;
          if (X > 0 && next && t >= xStart) {
            if (!mixing) {
              mixing = true;
              play(nxt);
              ramp(cur, 0, X);
              ramp(nxt, 1, X);
            }
            sync(nxt);
            if (newFrame(cur)) {
              const p = Math.min(1, Math.max(0, (t - xStart) / X));
              const tn = Math.max(next.start, nxt.master.currentTime);
              drawDeck(ctx, cur, Math.min(t, seg.end));
              drawDeck(octx, nxt, tn);
              ctx.save();
              ctx.globalAlpha = p * p * (3 - 2 * p); // smoothstep
              ctx.drawImage(off, 0, 0);
              ctx.restore();
              emit();
            }
          } else {
            if (!X && !fadingOut && t >= seg.end - FADE - 0.01) {
              fadingOut = true;
              ramp(cur, 0, FADE);
            }
            if (newFrame(cur)) {
              drawDeck(ctx, cur, Math.min(t, seg.end));
              emit();
            }
          }
          onProgress("Rendering", Math.min(1, (done + Math.max(0, Math.min(t, seg.end) - seg.start)) / total));
          if (t >= seg.end - 0.004 || cur.master.ended) {
            finished = true;
            stop();
            resolve();
          }
        });
      });

      done += seg.end - seg.start - X;
      stopDeck(cur);
      if (!next) break;
      if (pendingCue !== null) {
        // segment was too short for the deferred cue; make sure the next deck is ready
        const target = pendingCue;
        pendingCue = null;
        await cue(nxt, target);
      }
      if (X === 0) {
        // hard cut: hold the recorder while the cued deck starts, then resume on its first moving frame
        if (rec.state === "recording") rec.pause();
        play(nxt);
      }
      // swap decks and cue the one we just finished for the segment after next
      [cur, nxt] = [nxt, cur];
      // cue the idle deck later (see pendingCue): seeking right away competes with the deck that
      // just took over and can stall its decoder for a few frames
      pendingCue = segs[i + 2] ? segs[i + 2].start : null;
    }
    if (rec.state !== "inactive") rec.stop();
    await stopped;

    const blob = new Blob(chunks, { type: "video/webm" });
    await upload(`/api/projects/${project.id}/exports/${xid}?fps=${opts.fps}`, blob, (f) => onProgress("Uploading", f));
    onProgress("Encoding MP4", 1);
    return xid;
  } catch (e: any) {
    await api.failExport(project.id, xid, e.message ?? String(e)).catch(() => {});
    throw e;
  } finally {
    videos.forEach((v) => {
      v.pause();
      v.removeAttribute("src");
      v.load();
    });
    audioCtx?.close();
  }
}
