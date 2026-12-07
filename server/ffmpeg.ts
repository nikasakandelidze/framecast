import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function run(cmd: string, args: string[]): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d) => out.push(d));
    p.stderr.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err });
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(-1200)}`));
    });
  });
}

export async function probe(file: string): Promise<{ duration: number; width: number; height: number; hasAudio: boolean }> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file]);
  const j = JSON.parse(stdout.toString());
  const v = j.streams?.find((s: any) => s.codec_type === "video");
  return {
    duration: parseFloat(j.format?.duration ?? "0") || 0,
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    hasAudio: !!j.streams?.find((s: any) => s.codec_type === "audio"),
  };
}

/**
 * Holes in an audio track, from ffprobe `packet=pts_time,duration_time` CSV: places where a packet starts
 * later than the previous one ends. Packets without a duration are skipped rather than guessed.
 */
export function parseAudioHoles(csv: string, minGap = 0.1): { at: number; size: number }[] {
  const packets: { pts: number; dur: number }[] = [];
  for (const line of csv.split("\n")) {
    const [p, d] = line.trim().split(",");
    const pts = Number(p);
    if (!p || !isFinite(pts)) continue;
    packets.push({ pts, dur: d && isFinite(Number(d)) ? Number(d) : NaN });
  }
  packets.sort((a, b) => a.pts - b.pts);
  const holes: { at: number; size: number }[] = [];
  for (let i = 0; i + 1 < packets.length; i++) {
    const end = packets[i].pts + packets[i].dur;
    const size = packets[i + 1].pts - end;
    if (size >= minGap) holes.push({ at: +end.toFixed(3), size: +size.toFixed(3) });
  }
  return holes;
}

export async function audioHoles(file: string): Promise<{ at: number; size: number }[]> {
  if (!(await probe(file)).hasAudio) return [];
  const { stdout } = await run("ffprobe", ["-v", "quiet", "-select_streams", "a:0", "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", file]);
  return parseAudioHoles(stdout.toString());
}

/**
 * MediaRecorder WebM files have no duration/cues, so they can't be seeked reliably.
 * Remuxing with ffmpeg (no re-encode) fixes that.
 *
 * The audio track can also have holes: when the mic stalls for a moment (another app grabbing it,
 * a Bluetooth headset switching profile) Chrome keeps the timestamps right but writes no audio. Chrome's
 * player and ffmpeg both play audio packets back to back, so everything after the hole would play
 * early. Fill holes with silence (video still copied) so the audio is continuous and stays in sync.
 */
export async function remux(input: string, output: string) {
  const holes = await audioHoles(input);
  if (!holes.length) {
    await run("ffmpeg", ["-y", "-v", "error", "-fflags", "+genpts", "-i", input, "-c", "copy", output]);
    return;
  }
  await run("ffmpeg", ["-y", "-v", "error", "-fflags", "+genpts", "-i", input, "-map", "0:v?", "-map", "0:a:0", "-c:v", "copy", "-af", "aresample=async=1:first_pts=0", "-c:a", "libopus", "-b:a", "192k", output]);
}

/**
 * Turn any audio (or video) file into a mono Opus WebM voice clip that Chrome can play, and return its
 * length. Holes are filled with silence like in remux(), so the clip keeps its timing.
 */
export async function encodeVoice(input: string, output: string): Promise<number> {
  await run("ffmpeg", ["-y", "-v", "error", "-i", input, "-vn", "-map", "0:a:0", "-af", "aresample=48000:async=1:first_pts=0", "-ac", "1", "-c:a", "libopus", "-b:a", "128k", output]);
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", output]);
  const d = parseFloat(stdout.toString());
  if (!(d > 0)) throw new Error("The audio file is empty");
  return d;
}

export async function frameAt(file: string, t: number, width = 1280): Promise<Buffer> {
  const { stdout } = await run("ffmpeg", [
    "-v", "error", "-ss", String(Math.max(0, t)), "-i", file, "-frames:v", "1",
    "-vf", `scale=${width}:-2`, "-f", "image2", "-c:v", "mjpeg", "-q:v", "4", "pipe:1",
  ]);
  return stdout;
}

export async function storyboard(file: string, duration: number, count: number, cols = 4): Promise<{ image: Buffer; times: number[] }> {
  const times = Array.from({ length: count }, (_, i) => ((i + 0.5) * duration) / count);
  const rows = Math.ceil(count / cols);
  // The video track can end before `duration` (audio often runs longer), so step back until a frame decodes.
  const grab = async (t: number) => {
    let err: unknown;
    for (const back of [0, 0.3, 1, 2]) {
      try {
        const img = await frameAt(file, Math.max(0, t - back), 480);
        if (img.length) return img;
      } catch (e) {
        err = e;
      }
    }
    throw err instanceof Error ? err : new Error(`Couldn't read a frame at ${t.toFixed(2)}s.`);
  };
  const frames = await Promise.all(times.map(grab));
  const tmp = fs.mkdtempSync(path.join(path.dirname(file), "sb-"));
  try {
    frames.forEach((f, i) => fs.writeFileSync(path.join(tmp, `f${String(i).padStart(3, "0")}.jpg`), f));
    const { stdout } = await run("ffmpeg", [
      "-v", "error", "-framerate", "1", "-i", path.join(tmp, "f%03d.jpg"),
      "-vf", `tile=${cols}x${rows}:padding=6:color=black`, "-frames:v", "1",
      "-f", "image2", "-c:v", "mjpeg", "-q:v", "4", "pipe:1",
    ]);
    return { image: stdout, times };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export async function detectSilences(file: string, noiseDb = -35, minDur = 0.7): Promise<{ start: number; end: number }[]> {
  const { stderr } = await run("ffmpeg", ["-v", "info", "-i", file, "-vn", "-af", `silencedetect=noise=${noiseDb}dB:d=${minDur}`, "-f", "null", "-"]);
  return parseSilences(stderr);
}

const hms = (h: string, m: string, s: string) => Number(h) * 3600 + Number(m) * 60 + Number(s);

/**
 * Silent ranges from ffmpeg's silencedetect log. silence_start can be slightly negative at the very start
 * (clamped to 0), and a silence that runs to the end of the file has no silence_end: it's closed at
 * `duration`, or at the input duration / last progress time ffmpeg printed.
 */
export function parseSilences(stderr: string, duration?: number): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let cur: number | null = null;
  // progress lines end in \r, so split on every kind of line ending
  for (const line of stderr.split(/\r\n|\r|\n/)) {
    const s = line.match(/silence_start: (-?[\d.]+)/);
    const e = line.match(/silence_end: (-?[\d.]+)/);
    if (s) cur = Math.max(0, parseFloat(s[1]));
    if (e && cur != null) {
      const end = Math.max(0, parseFloat(e[1]));
      if (end > cur) out.push({ start: +cur.toFixed(2), end: +end.toFixed(2) });
      cur = null;
    }
  }
  if (cur != null) {
    let end = duration;
    if (end == null) {
      const d = stderr.match(/Duration: (\d+):(\d+):([\d.]+)/);
      const times = [...stderr.matchAll(/time=(\d+):(\d+):([\d.]+)/g)];
      const last = times[times.length - 1];
      end = d ? hms(d[1], d[2], d[3]) : last ? hms(last[1], last[2], last[3]) : undefined;
    }
    if (end != null && end > cur) out.push({ start: +cur.toFixed(2), end: +end.toFixed(2) });
  }
  return out;
}

export async function detectScenes(file: string, threshold = 0.25): Promise<number[]> {
  const { stderr } = await run("ffmpeg", ["-v", "info", "-i", file, "-an", "-vf", `scale=320:-2,select='gt(scene,${threshold})',showinfo`, "-f", "null", "-"]);
  return parseScenes(stderr);
}

/** Scene-change times from ffmpeg's showinfo log (one pts_time per selected frame). */
export function parseScenes(stderr: string): number[] {
  return [...stderr.matchAll(/pts_time:\s*(-?[\d.]+)/g)].map((m) => +Math.max(0, parseFloat(m[1])).toFixed(2)).filter((t) => isFinite(t));
}

/** Real duration, even for MediaRecorder WebM files whose header has none: read the last packet time. */
export async function mediaDuration(file: string): Promise<number> {
  const { duration } = await probe(file);
  if (duration > 1) return duration;
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file]);
  // A loop, not Math.max(...times): spreading one argument per packet overflows the stack on long recordings.
  let max = 0;
  for (const line of stdout.toString().split("\n")) {
    const t = Number(line);
    if (line.trim() && isFinite(t) && t > max) max = t;
  }
  return max;
}

/**
 * Broadcast-style voice chain: rumble/noise cleanup, tone shaping, de-essing, smooth compression.
 * Loudness is set afterwards by a two-pass loudnorm on the full mix.
 */
export function voiceChain(volume: number, enhance: boolean): string[] {
  const v: string[] = ["pan=mono|c0=0.5*FL+0.5*FR"];
  if (volume !== 1) v.push(`volume=${volume.toFixed(2)}`);
  if (enhance) {
    v.push(
      "highpass=f=80:poles=2", // rumble, desk thumps
      "afftdn=nf=-30:tn=1", // gentle broadband noise reduction that tracks the noise floor
      "equalizer=f=250:t=q:w=1.0:g=-2.5", // boxiness / mud
      "equalizer=f=3500:t=q:w=1.2:g=2.0", // presence / intelligibility
      "highshelf=f=10000:g=1.5", // air
      "deesser=i=0.35:m=0.5:f=0.5", // tame sibilance after the presence lift
      "acompressor=threshold=-22dB:ratio=3:attack=8:release=140:knee=4:makeup=3", // even, forward voice
    );
  }
  return v;
}

/** Two-pass EBU R128 loudness: measure, then normalize linearly to the exact target. */
async function measureLoudness(args: string[], filter: string): Promise<Record<string, string> | null> {
  const { stderr } = await run("ffmpeg", [...args, "-filter_complex", `${filter},loudnorm=I=-14:TP=-1:LRA=9:print_format=json[o]`, "-map", "[o]", "-f", "null", "-"]);
  return parseLoudnorm(stderr);
}

/**
 * The JSON block loudnorm prints at the end of the log. Other log lines can contain braces, so take the
 * object around the last "input_i", and fall back to single-pass loudnorm (null) if it doesn't parse.
 */
export function parseLoudnorm(stderr: string): Record<string, string> | null {
  const key = stderr.lastIndexOf('"input_i"');
  if (key < 0) return null;
  const start = stderr.lastIndexOf("{", key);
  const end = stderr.indexOf("}", key);
  if (start < 0 || end < 0) return null;
  try {
    const j = JSON.parse(stderr.slice(start, end + 1));
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}

export async function encodeFinal(
  input: string,
  output: string,
  opts: { fps: number; enhance: boolean; volume: number; music?: { file: (seconds: number) => string; level: number } },
) {
  const { hasAudio } = await probe(input);
  const duration = await mediaDuration(input);
  const inputs = ["-y", "-v", "info", "-i", input];
  const video = ["-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p", "-r", String(opts.fps), "-movflags", "+faststart"];
  if (!hasAudio) {
    await run("ffmpeg", [...inputs, ...video, "-an", output]);
    return;
  }
  const voice = voiceChain(opts.volume, opts.enhance);
  let mix: string;
  if (opts.music) {
    inputs.push("-i", opts.music.file(duration + 4));
    const d = Math.max(1, duration);
    // short videos get a shorter fade so it never starts before 0
    const fadeOut = Math.min(3, d / 2);
    mix = [
      `[0:a]aresample=48000:async=1,${voice.join(",")},asplit=2[vo][sc]`,
      `[1:a]aresample=48000,volume=${opts.music.level.toFixed(1)}dB,afade=t=in:d=2.5,afade=t=out:st=${Math.max(0, d - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)},atrim=0:${d.toFixed(2)}[mu]`,
      // duck the bed ~10 dB under speech; slow release so it swells back gently between sentences
      `[mu][sc]sidechaincompress=threshold=0.02:ratio=8:attack=25:release=550:knee=3:makeup=1[duck]`,
      `[vo]pan=stereo|c0=c0|c1=c0[vs]`,
      `[vs][duck]amix=inputs=2:duration=first:normalize=0`,
    ].join(";");
  } else {
    // async=1: fill any hole in the exported audio with silence instead of closing it up
    mix = `[0:a]aresample=48000:async=1,${voice.join(",")},pan=stereo|c0=c0|c1=c0`;
  }
  const m = await measureLoudness(inputs, mix);
  const ln = m
    ? `loudnorm=I=-14:TP=-1:LRA=9:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`
    : "loudnorm=I=-14:TP=-1:LRA=9";
  // loudnorm works at 192 kHz internally; resample back and add a true-peak safety limiter
  const fc = `${mix},${ln},aresample=48000,alimiter=limit=0.89:attack=3:release=50:level=false[aout]`;
  await run("ffmpeg", [...inputs, "-filter_complex", fc, "-map", "0:v", "-map", "[aout]", ...video, "-c:a", "aac", "-b:a", "256k", "-ar", "48000", output]);
}
