// Recordings whose audio has a hole (the mic stalled for a moment) must come out of remux() with the
// hole filled with silence, or everything after it plays early and the voice drifts off the video.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { audioHoles, parseAudioHoles, remux, run } from "../../server/ffmpeg";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

test("parseAudioHoles finds gaps between one packet's end and the next packet's start", () => {
  const csv = ["0.000,0.060", "0.060,0.060", "0.120,0.060", "1.380,0.060", "1.440,0.060", ""].join("\n");
  assert.deepEqual(parseAudioHoles(csv), [{ at: 0.18, size: 1.2 }]);
});

test("parseAudioHoles ignores jitter, unknown durations and junk lines", () => {
  const csv = ["0.000,0.060", "0.065,0.060", "N/A,0.060", "0.125,N/A", "3.000,0.060", "3.060,0.060"].join("\n");
  assert.deepEqual(parseAudioHoles(csv), []);
});

test("remux fills a hole in the audio so audio and video lengths match", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "framecast-remux-"));
  try {
    const src = path.join(dir, "in.webm");
    const out = path.join(dir, "out.webm");
    // 3 s of tone with a 1.2 s hole after the first second, under 4.2 s of video
    await run("ffmpeg", [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "testsrc=d=4.2:s=160x120:r=30",
      "-f", "lavfi", "-i", "sine=d=3:sample_rate=48000",
      "-filter_complex", "[1:a]asetpts='if(gte(T,1),PTS+1.2/TB,PTS)'[a]",
      "-map", "0:v", "-map", "[a]", "-c:v", "libvpx-vp9", "-deadline", "realtime", "-c:a", "libopus", src,
    ]);
    const before = await audioHoles(src);
    assert.equal(before.length, 1);
    assert.ok(Math.abs(before[0].size - 1.2) < 0.05, `hole of ${before[0].size}s`);

    await remux(src, out);
    assert.deepEqual(await audioHoles(out), []);
    const { stdout } = await run("ffmpeg", ["-v", "error", "-i", out, "-map", "0:a", "-f", "s16le", "-ac", "1", "-ar", "48000", "-"]);
    const seconds = stdout.length / 2 / 48000;
    assert.ok(Math.abs(seconds - 4.2) < 0.1, `decoded ${seconds}s of audio, expected ~4.2s`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
