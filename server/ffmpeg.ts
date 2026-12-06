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
 * MediaRecorder WebM files have no duration/cues, so they can't be seeked reliably.
 * Remuxing with ffmpeg (no re-encode) fixes that.
 */
export async function remux(input: string, output: string) {
  await run("ffmpeg", ["-y", "-v", "error", "-fflags", "+genpts", "-i", input, "-c", "copy", output]);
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
  const out: { start: number; end: number }[] = [];
  let cur: number | null = null;
  for (const line of stderr.split("\n")) {
    const s = line.match(/silence_start: ([\d.]+)/);
    const e = line.match(/silence_end: ([\d.]+)/);
    if (s) cur = parseFloat(s[1]);
    if (e && cur != null) {
      out.push({ start: +cur.toFixed(2), end: +parseFloat(e[1]).toFixed(2) });
      cur = null;
    }
  }
  return out;
}

export async function detectScenes(file: string, threshold = 0.25): Promise<number[]> {
  const { stderr } = await run("ffmpeg", ["-v", "info", "-i", file, "-an", "-vf", `scale=320:-2,select='gt(scene,${threshold})',showinfo`, "-f", "null", "-"]);
  return [...stderr.matchAll(/pts_time:([\d.]+)/g)].map((m) => +parseFloat(m[1]).toFixed(2));
}

/** Real duration, even for MediaRecorder WebM files whose header has none: read the last packet time. */
export async function mediaDuration(file: string): Promise<number> {
  const { duration } = await probe(file);
  if (duration > 1) return duration;
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file]);
  const times = stdout.toString().trim().split("\n").map(Number).filter((x) => isFinite(x));
  return times.length ? Math.max(...times) : 0;
}

/**
 * Broadcast-style voice chain: rumble/noise cleanup, tone shaping, de-essing, smooth compression.
 * Loudness is set afterwards by a two-pass loudnorm on the full mix.
 */
function voiceChain(volume: number, enhance: boolean): string[] {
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
  const m = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
  return m ? JSON.parse(m[0]) : null;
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
    mix = [
      `[0:a]aresample=48000,${voice.join(",")},asplit=2[vo][sc]`,
      `[1:a]aresample=48000,volume=${opts.music.level.toFixed(1)}dB,afade=t=in:d=2.5,afade=t=out:st=${(d - 3).toFixed(2)}:d=3,atrim=0:${d.toFixed(2)}[mu]`,
      // duck the bed ~10 dB under speech; slow release so it swells back gently between sentences
      `[mu][sc]sidechaincompress=threshold=0.02:ratio=8:attack=25:release=550:knee=3:makeup=1[duck]`,
      `[vo]pan=stereo|c0=c0|c1=c0[vs]`,
      `[vs][duck]amix=inputs=2:duration=first:normalize=0`,
    ].join(";");
  } else {
    mix = `[0:a]aresample=48000,${voice.join(",")},pan=stereo|c0=c0|c1=c0`;
  }
  const m = await measureLoudness(inputs, mix);
  const ln = m
    ? `loudnorm=I=-14:TP=-1:LRA=9:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`
    : "loudnorm=I=-14:TP=-1:LRA=9";
  // loudnorm works at 192 kHz internally; resample back and add a true-peak safety limiter
  const fc = `${mix},${ln},aresample=48000,alimiter=limit=0.89:attack=3:release=50:level=false[aout]`;
  await run("ffmpeg", [...inputs, "-filter_complex", fc, "-map", "0:v", "-map", "[aout]", ...video, "-c:a", "aac", "-b:a", "256k", "-ar", "48000", output]);
}
