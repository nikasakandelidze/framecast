import { useCallback, useEffect, useRef, useState } from "react";
import { IconArrowLeft, IconFlag, IconPause, IconPlay, IconSpinner } from "../components/Icons";
import { defaultEdit, fmtTime, type EditState } from "../../shared/types";
import { drawFrame, outputSize } from "../render";
import { api, upload } from "../api";
import { navigate } from "../App";
import { CameraControls, Field, FrameControls, LAYOUT_OPTIONS, Segmented } from "../components/StyleControls";
import { SpeakerNotes } from "../components/SpeakerNotes";
import { cropSupported, cropToWindow, listWindows, windowLabel, type DisplayInfo, type WindowInfo } from "../windowCrop";

type SourceMode = "both" | "screen" | "camera";
type Phase = "setup" | "countdown" | "recording" | "paused" | "saving";

const SETTINGS_KEY = "framecast:recorder";

function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function pickMime(withAudio: boolean): string {
  const list = withAudio ? ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"] : ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  return list.find((m) => MediaRecorder.isTypeSupported(m)) ?? "video/webm";
}

function makeVideo() {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.autoplay = true;
  return v;
}

export function Recorder() {
  const saved = useRef(loadSettings()).current;
  const [mode, setMode] = useState<SourceMode>(saved.mode ?? "both");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [camId, setCamId] = useState<string>(saved.camId ?? "");
  const [micId, setMicId] = useState<string>(saved.micId ?? "");
  const [sysAudio, setSysAudio] = useState<boolean>(saved.sysAudio ?? false);
  const [noiseSuppression, setNoiseSuppression] = useState<boolean>(saved.noiseSuppression ?? true);
  const [edit, setEdit] = useState<EditState>(() => {
    const e = defaultEdit(0, saved.style, saved.camera, saved.layout);
    return e;
  });
  const [name, setName] = useState("");
  // What the browser's screen picker returned, and what gets recorded (that, or that cropped to a window).
  const [rawScreen, setRawScreen] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const screenRef = useRef<MediaStream | null>(null);
  screenRef.current = screenStream;
  const [cropWinId, setCropWinId] = useState<number | null>(null);
  const [windows, setWindows] = useState<{ displays: DisplayInfo[]; windows: WindowInfo[]; screenAccess?: boolean } | null>(null);
  const [windowsError, setWindowsError] = useState<string | null>(null);
  const [cropProblem, setCropProblem] = useState<string | null>(null);
  const [camStream, setCamStream] = useState<MediaStream | null>(null);
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const [phase, setPhase] = useState<Phase>("setup");
  const [count, setCount] = useState(3);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const [tab, setTab] = useState<"frame" | "camera">("frame");
  const [script, setScript] = useState<string>(saved.script ?? "");
  const [markers, setMarkers] = useState<number[]>([]);

  const screenVid = useRef(makeVideo()).current;
  const camVid = useRef(makeVideo()).current;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const recRef = useRef<{ screen?: MediaRecorder; camera?: MediaRecorder; chunks: { screen: Blob[]; camera: Blob[] }; audioCtx?: AudioContext } | null>(null);
  const timeRef = useRef({ start: 0, pausedAt: 0, pausedTotal: 0 });
  const stopRef = useRef<() => void>(() => {});

  const wantScreen = mode !== "camera";
  const wantCam = mode !== "screen";

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ mode, camId, micId, sysAudio, noiseSuppression, style: edit.style, camera: edit.camera, layout: edit.defaultLayout, script }));
    } catch {
      /* storage full or disabled: settings just aren't remembered */
    }
  }, [mode, camId, micId, sysAudio, noiseSuppression, edit, script]);

  // Unlock device labels, then list devices.
  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError(
        window.isSecureContext
          ? "This browser can't record (no camera/screen capture or MediaRecorder). Use a recent Chrome, Edge or Arc."
          : "Recording needs a secure page. Open Framecast at http://localhost instead of a network address.",
      );
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      const list = await navigator.mediaDevices.enumerateDevices();
      if (!cancelled) setDevices(list);
    };
    (async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        s.getTracks().forEach((t) => t.stop());
      } catch {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: true });
          s.getTracks().forEach((t) => t.stop());
        } catch {
          setError("Microphone / camera permission was denied. Allow access in your browser's site settings.");
        }
      }
      refresh();
    })();
    navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => {
      cancelled = true;
      navigator.mediaDevices.removeEventListener("devicechange", refresh);
    };
  }, []);

  const cams = devices.filter((d) => d.kind === "videoinput");
  const mics = devices.filter((d) => d.kind === "audioinput");

  // Camera stream
  useEffect(() => {
    if (!wantCam || !navigator.mediaDevices?.getUserMedia) {
      setCamStream(null);
      return;
    }
    let s: MediaStream | null = null;
    let alive = true;
    navigator.mediaDevices
      .getUserMedia({ video: { deviceId: camId ? { exact: camId } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } })
      .then((st) => {
        if (!alive) return st.getTracks().forEach((t) => t.stop());
        s = st;
        camVid.srcObject = st;
        camVid.play().catch(() => {});
        setCamStream(st);
      })
      .catch((e) => setError(`Camera: ${e.message}`));
    return () => {
      alive = false;
      s?.getTracks().forEach((t) => t.stop());
    };
  }, [camId, wantCam, camVid]);

  // Mic stream + level meter
  useEffect(() => {
    if (micId === "none" || !navigator.mediaDevices?.getUserMedia) {
      setMicStream(null);
      return;
    }
    let s: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    let alive = true;
    navigator.mediaDevices
      .getUserMedia({
        audio: {
          deviceId: micId ? { exact: micId } : undefined,
          echoCancellation: noiseSuppression,
          noiseSuppression,
          autoGainControl: false,
          sampleRate: 48000,
          channelCount: 1,
        },
      })
      .then((st) => {
        if (!alive) return st.getTracks().forEach((t) => t.stop());
        s = st;
        setMicStream(st);
        ctx = new AudioContext();
        const an = ctx.createAnalyser();
        an.fftSize = 1024;
        ctx.createMediaStreamSource(st).connect(an);
        const buf = new Float32Array(an.fftSize);
        const tick = () => {
          an.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += v * v;
          const db = 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-6);
          const pct = Math.max(0, Math.min(1, (db + 60) / 60));
          if (meterRef.current) meterRef.current.style.width = `${pct * 100}%`;
          raf = requestAnimationFrame(tick);
        };
        tick();
      })
      .catch((e) => setError(`Microphone: ${e.message}`));
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      ctx?.close();
      s?.getTracks().forEach((t) => t.stop());
    };
  }, [micId, noiseSuppression]);

  // Live composited preview
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const c = canvasRef.current;
      if (c) {
        const { w, h } = outputSize(edit.style.aspect, 720);
        if (c.width !== w || c.height !== h) {
          c.width = w;
          c.height = h;
        }
        drawFrame(c.getContext("2d")!, w, h, 0, edit, { screen: wantScreen ? screenVid : null, camera: wantCam ? camVid : null }, { placeholder: true });
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [edit, wantScreen, wantCam, screenVid, camVid]);

  const pickScreen = useCallback(async (): Promise<MediaStream | null> => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError("This browser can't capture the screen. Use a recent desktop Chrome, Edge or Arc, or record the camera only.");
      return null;
    }
    try {
      const st = await navigator.mediaDevices.getDisplayMedia({
        // Open the picker on "Entire Screen": only a full-screen capture includes other apps'
        // overlay windows, such as a custom pointer drawn by another app. Window and tab captures leave them out.
        video: { frameRate: { ideal: 60 }, width: { ideal: 3840 }, height: { ideal: 2160 }, displaySurface: "monitor", cursor: "always" },
        audio: sysAudio,
        // Chrome-only hints
        selfBrowserSurface: "exclude",
        surfaceSwitching: "include",
        systemAudio: sysAudio ? "include" : "exclude",
      } as DisplayMediaStreamOptions);
      rawScreen?.getTracks().forEach((t) => t.stop());
      st.getVideoTracks()[0].addEventListener("ended", () => {
        if (recRef.current) stopRef.current();
        else setRawScreen(null);
      });
      setRawScreen(st);
      return st;
    } catch (e: any) {
      if (e.name !== "NotAllowedError") setError(`Screen: ${e.message}`);
      return null;
    }
  }, [sysAudio, rawScreen]);

  useEffect(() => () => rawScreen?.getTracks().forEach((t) => t.stop()), [rawScreen]);

  const refreshWindows = useCallback(() => {
    setWindowsError(null);
    listWindows()
      .then(setWindows)
      .catch((e) => setWindowsError(e.message));
  }, []);
  useEffect(() => {
    if (wantScreen) refreshWindows();
  }, [wantScreen, refreshWindows]);
  const cropWin = windows?.windows.find((w) => w.id === cropWinId) ?? null;
  // A refreshed list without the chosen window (it was closed): turn the crop off rather than keep
  // cropping to a window the picker no longer shows.
  useEffect(() => {
    if (windows && cropWinId != null && !windows.windows.some((w) => w.id === cropWinId)) setCropWinId(null);
  }, [windows, cropWinId]);

  // The recorded screen: the shared screen as is, or cut down to the chosen window.
  useEffect(() => {
    setCropProblem(null);
    if (!rawScreen) {
      setScreenStream(null);
      screenVid.srcObject = null;
      return;
    }
    if (!cropWin || !windows) {
      screenVid.srcObject = rawScreen;
      screenVid.play().catch(() => {});
      setScreenStream(rawScreen);
      return;
    }
    const crop = cropToWindow(rawScreen, cropWin, windows.displays, setCropProblem);
    screenVid.srcObject = crop.stream;
    screenVid.play().catch(() => {});
    setScreenStream(crop.stream);
    return () => crop.stop();
    // Re-crop only when the window or the shared screen changes, not when the list refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawScreen, cropWinId, screenVid]);

  const rawSurface = (rawScreen?.getVideoTracks()[0]?.getSettings() as any)?.displaySurface as string | undefined;

  const begin = (screen: MediaStream | null) => {
    const audioCtx = new AudioContext();
    const dest = audioCtx.createMediaStreamDestination();
    let hasAudio = false;
    if (micStream) {
      audioCtx.createMediaStreamSource(micStream).connect(dest);
      hasAudio = true;
    }
    const sysTracks = screen?.getAudioTracks() ?? [];
    if (sysTracks.length) {
      const g = audioCtx.createGain();
      g.gain.value = 0.8;
      audioCtx.createMediaStreamSource(new MediaStream(sysTracks)).connect(g).connect(dest);
      hasAudio = true;
    }
    const audioTrack = hasAudio ? dest.stream.getAudioTracks()[0] : null;
    const chunks = { screen: [] as Blob[], camera: [] as Blob[] };
    const rec: NonNullable<typeof recRef.current> = { chunks, audioCtx };

    try {
      if (screen) {
        const tracks = [screen.getVideoTracks()[0], ...(audioTrack ? [audioTrack] : [])];
        rec.screen = new MediaRecorder(new MediaStream(tracks), { mimeType: pickMime(!!audioTrack), videoBitsPerSecond: 14_000_000, audioBitsPerSecond: 192_000 });
        rec.screen.ondataavailable = (e) => e.data.size && chunks.screen.push(e.data);
      }
      if (camStream && wantCam) {
        const withAudio = !screen && audioTrack;
        const tracks = [camStream.getVideoTracks()[0], ...(withAudio ? [audioTrack!] : [])];
        rec.camera = new MediaRecorder(new MediaStream(tracks), { mimeType: pickMime(!!withAudio), videoBitsPerSecond: 6_000_000, audioBitsPerSecond: 192_000 });
        rec.camera.ondataavailable = (e) => e.data.size && chunks.camera.push(e.data);
      }
      if (!rec.screen && !rec.camera) {
        audioCtx.close();
        setError("Nothing to record — pick a screen or a camera.");
        setPhase("setup");
        return;
      }
      rec.screen?.start(1000);
      rec.camera?.start(1000);
    } catch (e: any) {
      // e.g. a browser whose MediaRecorder can't write WebM
      if (rec.screen?.state !== "inactive") rec.screen?.stop();
      if (rec.camera?.state !== "inactive") rec.camera?.stop();
      audioCtx.close();
      setError(`Couldn't start recording: ${e.message}`);
      setPhase("setup");
      return;
    }
    recRef.current = rec;
    timeRef.current = { start: performance.now(), pausedAt: 0, pausedTotal: 0 };
    setMarkers([]);
    setPhase("recording");
  };

  const start = async () => {
    setError(null);
    let raw = rawScreen;
    if (wantScreen && !raw) {
      raw = await pickScreen();
      if (!raw) return;
    }
    if (wantScreen && cropWin && (raw!.getVideoTracks()[0]?.getSettings() as any).displaySurface !== "monitor") {
      setError("To crop to a window, share “Entire Screen” — click “Change screen / window”.");
      return;
    }
    if (wantCam && !camStream) {
      setError("Camera isn't ready yet.");
      return;
    }
    setPhase("countdown");
    for (let i = 3; i >= 1; i--) {
      setCount(i);
      await new Promise((r) => setTimeout(r, 900));
    }
    // The recorded stream (possibly cropped) is set up from the picked screen during the countdown.
    begin(wantScreen ? screenRef.current : null);
  };

  // Timer
  useEffect(() => {
    if (phase !== "recording") return;
    const id = setInterval(() => {
      const t = timeRef.current;
      setElapsed((performance.now() - t.start - t.pausedTotal) / 1000);
    }, 200);
    return () => clearInterval(id);
  }, [phase]);

  const currentElapsed = () => {
    const t = timeRef.current;
    const pausedNow = t.pausedAt && phaseRef.current === "paused" ? performance.now() - t.pausedAt : 0;
    return (performance.now() - t.start - t.pausedTotal - pausedNow) / 1000;
  };
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const dropMarker = useCallback(() => {
    if (phaseRef.current !== "recording" && phaseRef.current !== "paused") return;
    const t = +currentElapsed().toFixed(2);
    setMarkers((m) => [...m, t]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement).isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === "m") dropMarker();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dropMarker]);

  const togglePause = () => {
    const rec = recRef.current;
    if (!rec) return;
    if (phase === "recording") {
      rec.screen?.pause();
      rec.camera?.pause();
      timeRef.current.pausedAt = performance.now();
      setPhase("paused");
    } else {
      rec.screen?.resume();
      rec.camera?.resume();
      timeRef.current.pausedTotal += performance.now() - timeRef.current.pausedAt;
      setPhase("recording");
    }
  };

  const stopRecorders = async (): Promise<{ screen?: Blob; camera?: Blob } | null> => {
    const rec = recRef.current;
    if (!rec) return null;
    recRef.current = null;
    const stopOne = (r?: MediaRecorder) =>
      new Promise<void>((res) => {
        if (!r || r.state === "inactive") return res();
        r.onstop = () => res();
        r.stop();
      });
    await Promise.all([stopOne(rec.screen), stopOne(rec.camera)]);
    rec.audioCtx?.close();
    return {
      screen: rec.screen ? new Blob(rec.chunks.screen, { type: "video/webm" }) : undefined,
      camera: rec.camera ? new Blob(rec.chunks.camera, { type: "video/webm" }) : undefined,
    };
  };

  const stop = async () => {
    setPhase("saving");
    const blobs = await stopRecorders();
    if (!blobs) return setPhase("setup");
    try {
      setProgress("Creating project…");
      const p = await api.create({
        name: name.trim() || `Demo ${new Date().toLocaleString()}`,
        hasScreen: !!blobs.screen,
        hasCamera: !!blobs.camera,
        audioIn: micStream || screenStream?.getAudioTracks().length ? (blobs.screen ? "screen" : "camera") : "none",
        style: edit.style,
        camera: edit.camera,
        layout: edit.defaultLayout,
        script: script.trim() || undefined,
        notes: markers.map((time, i) => ({ time, text: `Marker ${i + 1}` })),
      });
      if (blobs.screen) await upload(`/api/projects/${p.id}/media/screen`, blobs.screen, (f) => setProgress(`Uploading screen ${Math.round(f * 100)}%`));
      if (blobs.camera) await upload(`/api/projects/${p.id}/media/camera`, blobs.camera, (f) => setProgress(`Uploading camera ${Math.round(f * 100)}%`));
      setProgress("Processing…");
      await api.finalize(p.id);
      rawScreen?.getTracks().forEach((t) => t.stop());
      navigate(`#/edit/${p.id}`);
    } catch (e: any) {
      setError(`Saving failed: ${e.message}`);
      setPhase("setup");
    }
  };
  stopRef.current = stop;

  // Leaving the page mid-recording (e.g. a typed URL) must not leave recorders and audio running.
  useEffect(
    () => () => {
      const rec = recRef.current;
      if (!rec) return;
      recRef.current = null;
      if (rec.screen && rec.screen.state !== "inactive") rec.screen.stop();
      if (rec.camera && rec.camera.state !== "inactive") rec.camera.stop();
      rec.audioCtx?.close();
    },
    [],
  );

  const discard = async () => {
    await stopRecorders();
    setElapsed(0);
    setPhase("setup");
  };

  const busy = phase !== "setup";

  return (
    <div className="page recorder">
      <header className="topbar">
        <button className="icon-btn" onClick={() => navigate("#/")} disabled={busy} data-tip="Library" aria-label="Back to library">
          <IconArrowLeft size={16} />
        </button>
        <div className="brand">New recording</div>
        <div className="spacer" />
        {phase === "setup" && (
          <button className="primary big" onClick={start}>
            <span className="rec-dot" /> Start recording
          </button>
        )}
        {(phase === "recording" || phase === "paused") && (
          <div className="rec-controls">
            <span className={"rec-timer" + (phase === "paused" ? " paused" : "")}>
              <span className="rec-dot" /> {fmtTime(elapsed)}
            </span>
            <button onClick={dropMarker} title="Drop a private marker (M)">
              <IconFlag size={14} /> Marker{markers.length ? <span className="badge">{markers.length}</span> : null}
            </button>
            <button onClick={togglePause}>{phase === "paused" ? <><IconPlay size={13} /> Resume</> : <><IconPause size={13} /> Pause</>}</button>
            <button className="ghost" onClick={discard}>
              Discard
            </button>
            <button className="danger" onClick={stop}>
              Stop & edit
            </button>
          </div>
        )}
        {phase === "saving" && (
          <div className="saving-pill">
            <IconSpinner size={14} /> {progress}
          </div>
        )}
      </header>

      {error && (
        <div className="banner error" onClick={() => setError(null)}>
          {error}
        </div>
      )}

      <div className="recorder-body">
        <div className="stage">
          <div className={"canvas-wrap aspect-" + edit.style.aspect.replace(":", "x")}>
            <canvas ref={canvasRef} />
            {phase === "countdown" && (
              <div className="countdown">
                <span key={count}>{count}</span>
              </div>
            )}
          </div>
          <p className="muted small center">This is exactly how your video will be framed. You can change all of it after recording too.</p>
        </div>

        <aside className="panel">
          <section>
            <h3>Sources</h3>
            <Field label="Record">
              <Segmented
                value={mode}
                options={[
                  { value: "both", label: "Screen + Camera" },
                  { value: "screen", label: "Screen" },
                  { value: "camera", label: "Camera" },
                ]}
                onChange={(m) => !busy && setMode(m)}
              />
            </Field>
            {wantScreen && (
              <>
              <Field label="Screen">
                <div className="row">
                  <button onClick={pickScreen} disabled={busy}>
                    {rawScreen ? "Change screen / window" : cropWin ? "Choose the entire screen" : "Choose screen / window / tab"}
                  </button>
                  {rawScreen && (
                    <span className="ok-pill">
                      ✓ {cropWin ? `cropped to ${cropWin.app}` : `${rawScreen.getVideoTracks()[0]?.getSettings().width}×${rawScreen.getVideoTracks()[0]?.getSettings().height}`}
                    </span>
                  )}
                </div>
                {cropWin && rawScreen && rawSurface !== "monitor" && (
                  <p className="small warn-text">To crop to a window, share “Entire Screen” in the picker, not a window or tab.</p>
                )}
                {cropProblem && <p className="small warn-text">{cropProblem}</p>}
                {!cropWin && rawScreen && rawSurface !== "monitor" && (
                  <p className="muted small">
                    You're recording a single window or tab, so overlays from other apps (like a cursor highlighter) won't appear. Use “Crop to window” below and share the entire screen to keep them.
                  </p>
                )}
              </Field>
              {cropSupported() && (
                <Field label="Crop to window">
                  <div className="row">
                    <select value={cropWinId ?? ""} onChange={(e) => setCropWinId(e.target.value ? Number(e.target.value) : null)} disabled={busy}>
                      <option value="">Off</option>
                      {windows?.windows.map((w) => (
                        <option key={w.id} value={w.id}>
                          {windowLabel(w)}
                        </option>
                      ))}
                    </select>
                    <button className="ghost" onClick={refreshWindows} disabled={busy} title="Refresh the window list">
                      Refresh
                    </button>
                  </div>
                  {windowsError ? (
                    <p className="small warn-text">{windowsError}</p>
                  ) : windows?.screenAccess === false ? (
                    <p className="small warn-text">
                      Window titles are hidden. Give Screen Recording permission to the app running the Framecast server (usually your terminal) in System Settings → Privacy &amp; Security, then restart the server.
                    </p>
                  ) : (
                    <p className="muted small">Records the entire screen, cut to this window and following it as it moves, so other apps' overlays (like a cursor highlighter) stay in.</p>
                  )}
                </Field>
              )}
              </>
            )}
            {wantCam && (
              <Field label="Camera">
                <select value={camId} onChange={(e) => setCamId(e.target.value)} disabled={busy}>
                  <option value="">Default camera</option>
                  {cams.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || "Camera"}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Microphone" hint="external mics show up here">
              <select value={micId} onChange={(e) => setMicId(e.target.value)} disabled={busy}>
                <option value="">Default microphone</option>
                {mics
                  .filter((d) => d.deviceId !== "default" && d.deviceId !== "communications")
                  .map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || "Microphone"}
                    </option>
                  ))}
                <option value="none">No microphone</option>
              </select>
              <div className="meter">
                <div ref={meterRef} />
              </div>
            </Field>
            <div className="checks">
              <label>
                <input type="checkbox" checked={noiseSuppression} onChange={(e) => setNoiseSuppression(e.target.checked)} disabled={busy} /> Browser noise suppression
              </label>
              {wantScreen && (
                <label>
                  <input type="checkbox" checked={sysAudio} onChange={(e) => setSysAudio(e.target.checked)} disabled={busy} /> Capture system / tab audio
                </label>
              )}
            </div>
            <Field label="Name">
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Onboarding walkthrough" />
            </Field>
          </section>

          <SpeakerNotes script={script} setScript={setScript} recording={phase === "recording" || phase === "paused"} paused={phase === "paused"} />

          <section>
            <h3>Layout</h3>
            <Field label="Starting layout">
              <Segmented value={edit.defaultLayout} options={LAYOUT_OPTIONS} onChange={(defaultLayout) => setEdit({ ...edit, defaultLayout })} />
            </Field>
            <div className="tabs">
              <button className={tab === "frame" ? "on" : ""} onClick={() => setTab("frame")}>
                Frame
              </button>
              <button className={tab === "camera" ? "on" : ""} onClick={() => setTab("camera")}>
                Camera
              </button>
            </div>
            {tab === "frame" ? (
              <FrameControls style={edit.style} onChange={(style) => setEdit({ ...edit, style })} />
            ) : (
              <CameraControls camera={edit.camera} onChange={(camera) => setEdit({ ...edit, camera })} />
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
