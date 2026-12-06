// Unit tests for the server's pure helpers: request checks, upload limits, extension validation and
// ffmpeg log parsing.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";

// store.ts creates its folders at import time, so point it at a throwaway one before importing anything.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "framecast-helpers-"));
process.env.DATA_DIR = path.join(tmp, "projects");
process.env.ASSETS_DIR = path.join(tmp, "uploads");
const { allowedHosts, checkRequest, writeBody, formatBytes } = await import("../../server/http");
const { normalizeVideoExt } = await import("../../server/importer");
const { parseSilences, parseScenes, parseLoudnorm, voiceChain } = await import("../../server/ffmpeg");
const { HttpError } = await import("../../server/store");

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("normalizeVideoExt accepts only a dot and a known extension", () => {
  for (const e of [".mp4", ".MOV", ".m4v", ".webm", ".mkv"]) assert.equal(normalizeVideoExt(e), e.toLowerCase());
  for (const e of [
    "/../../../x.mp4",
    "/../../escape.mp4",
    "../x.mp4",
    ".mp4/../../x",
    "x.mp4",
    "mp4",
    ".mp4.exe",
    ".mp4\0",
    "\\..\\x.mp4",
    ".avi",
    "",
    undefined,
    null,
  ]) {
    assert.equal(normalizeVideoExt(e), null, String(e));
  }
});

test("checkRequest allows loopback hosts with or without a port", () => {
  const allowed = allowedHosts("");
  for (const host of ["localhost", "localhost:4317", "127.0.0.1:5173", "[::1]", "[::1]:4317", "LOCALHOST:4317"]) {
    assert.equal(checkRequest({ host, method: "POST" }, allowed), null, host);
  }
});

test("checkRequest rejects other and missing hosts", () => {
  const allowed = allowedHosts("");
  for (const host of ["localhost.evil.com", "evil.com", "127.0.0.2", "0.0.0.0:4317", "", undefined]) {
    assert.match(checkRequest({ host, method: "GET" }, allowed) ?? "", /not allowed/, String(host));
  }
});

test("checkRequest checks the Origin", () => {
  const allowed = allowedHosts("");
  const req = (origin: string, method = "POST") => checkRequest({ host: "localhost:4317", origin, method }, allowed);
  assert.equal(req("http://localhost:5173"), null);
  assert.equal(req("http://127.0.0.1:4317"), null);
  assert.match(req("https://evil.com") ?? "", /Origin/);
  assert.match(req("http://localhost.evil.com") ?? "", /Origin/);
  assert.match(req("not a url") ?? "", /Origin/);
  // "null" (sandboxed iframes, file://) is fine for reads only
  assert.equal(req("null", "GET"), null);
  assert.equal(req("null", "HEAD"), null);
  assert.match(req("null", "POST") ?? "", /Origin/);
  assert.match(req("null", "PUT") ?? "", /Origin/);
});

test("an empty ALLOWED_HOSTS entry doesn't allow a missing Host", () => {
  assert.notEqual(checkRequest({ method: "GET" }, allowedHosts("")), null);
  assert.notEqual(checkRequest({ method: "GET" }, allowedHosts("a,,b")), null);
  assert.notEqual(checkRequest({ method: "GET" }, allowedHosts(undefined)), null);
});

test("allowedHosts adds ALLOWED_HOSTS entries, trimmed and lowercased", () => {
  const allowed = allowedHosts(" MyBox.local ,other");
  assert.equal(checkRequest({ host: "mybox.local:4317", origin: "http://MyBox.local:5173", method: "POST" }, allowed), null);
  assert.equal(checkRequest({ host: "other", method: "GET" }, allowed), null);
  assert.notEqual(checkRequest({ host: "third", method: "GET" }, allowed), null);
});

const fakeReq = (chunks: Buffer[], headers: Record<string, string> = {}) => {
  const r = Readable.from(chunks) as unknown as IncomingMessage;
  Object.assign(r, { headers, complete: false });
  r.on("end", () => Object.assign(r, { complete: true }));
  return r;
};

test("writeBody writes a body under the limit", async () => {
  const dest = path.join(tmp, "ok.bin");
  const n = await writeBody(fakeReq([Buffer.alloc(10), Buffer.alloc(5)]), dest, 100);
  assert.equal(n, 15);
  assert.equal(fs.statSync(dest).size, 15);
});

test("writeBody rejects an oversized body with 413 and removes the partial file", async () => {
  const dest = path.join(tmp, "big.bin");
  const err = await writeBody(fakeReq([Buffer.alloc(60), Buffer.alloc(60)]), dest, 100, "Image").catch((e) => e);
  assert.ok(err instanceof HttpError);
  assert.equal(err.status, 413);
  assert.match(err.message, /Image too large/);
  assert.equal(fs.existsSync(dest), false);
});

test("writeBody rejects early on a too-large Content-Length", async () => {
  const dest = path.join(tmp, "declared.bin");
  const err = await writeBody(fakeReq([], { "content-length": "1000" }), dest, 100).catch((e) => e);
  assert.equal(err.status, 413);
  assert.equal(fs.existsSync(dest), false);
});

test("writeBody removes the partial file when the client aborts", async () => {
  const dest = path.join(tmp, "aborted.bin");
  const r = new Readable({ read() {} }) as unknown as IncomingMessage;
  Object.assign(r, { headers: {}, complete: false });
  const p = writeBody(r, dest, 1000);
  r.push(Buffer.alloc(10));
  setTimeout(() => r.destroy(), 20);
  await assert.rejects(p);
  assert.equal(fs.existsSync(dest), false);
});

test("formatBytes", () => {
  assert.equal(formatBytes(8 * 1024 ** 3), "8 GB");
  assert.equal(formatBytes(40 * 1024 * 1024), "40 MB");
  assert.equal(formatBytes(512), "512 bytes");
});

test("parseSilences pairs starts and ends", () => {
  const log = "[silencedetect @ 0x1] silence_start: 1.5\n[silencedetect @ 0x1] silence_end: 3.25 | silence_duration: 1.75\n";
  assert.deepEqual(parseSilences(log), [{ start: 1.5, end: 3.25 }]);
});

test("parseSilences clamps a negative start to 0", () => {
  const log = "silence_start: -0.02\nsilence_end: 1.2 | silence_duration: 1.22\n";
  assert.deepEqual(parseSilences(log), [{ start: 0, end: 1.2 }]);
});

test("parseSilences handles \\r line endings", () => {
  const log = "size=N/A time=00:00:01.00 bitrate=N/A\rsilence_start: 2\r\nsize=N/A time=00:00:03.00\rsilence_end: 4.5 | silence_duration: 2.5\r";
  assert.deepEqual(parseSilences(log), [{ start: 2, end: 4.5 }]);
});

test("parseSilences closes a trailing silence at the duration", () => {
  const log = "silence_start: 1\nsilence_end: 2\nsilence_start: 8.5\n";
  assert.deepEqual(parseSilences(log, 10), [
    { start: 1, end: 2 },
    { start: 8.5, end: 10 },
  ]);
  // no duration given: use the input's Duration line, else the last progress time
  assert.deepEqual(parseSilences("  Duration: 00:01:02.50, start: 0\nsilence_start: 60\n"), [{ start: 60, end: 62.5 }]);
  assert.deepEqual(parseSilences("Duration: N/A\nsilence_start: 5\nsize=N/A time=00:00:07.25 bitrate\r"), [{ start: 5, end: 7.25 }]);
  // nothing to close it with: dropped rather than invented
  assert.deepEqual(parseSilences("silence_start: 5\n"), []);
});

test("parseSilences ignores an end without a start", () => {
  assert.deepEqual(parseSilences("silence_end: 2 | silence_duration: 1\n"), []);
});

test("parseScenes reads pts_time values", () => {
  const log = "[Parsed_showinfo_2 @ 0x1] n:   0 pts:  12 pts_time:1.2345 duration\r\n[Parsed_showinfo_2 @ 0x1] n:   1 pts:  40 pts_time:4 dur\npts_time:-0.01\n";
  assert.deepEqual(parseScenes(log), [1.23, 4, 0]);
  assert.deepEqual(parseScenes(""), []);
});

test("parseLoudnorm tolerates stray braces", () => {
  const json = '{\n\t"input_i" : "-20.1",\n\t"input_tp" : "-3.0",\n\t"target_offset" : "0.2"\n}';
  assert.equal(parseLoudnorm(`[Parsed_loudnorm_0 @ 0x1] \n${json}\n`)?.input_i, "-20.1");
  assert.equal(parseLoudnorm(`Metadata: { weird } {\n${json}`)?.input_tp, "-3.0");
  assert.equal(parseLoudnorm('{ "input_i" : broken }'), null);
  assert.equal(parseLoudnorm("no stats here"), null);
});

test("voiceChain", () => {
  assert.deepEqual(voiceChain(1, false), ["pan=mono|c0=0.5*FL+0.5*FR"]);
  assert.ok(voiceChain(1.5, false).includes("volume=1.50"));
  assert.ok(voiceChain(1, true).some((f) => f.startsWith("acompressor")));
});
