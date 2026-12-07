// Integration tests against the real server, started like scripts/mcp-check.ts does: a spare port and a
// throwaway data folder. Covers upload validation and limits and the request checks.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TSX = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
// A range of its own: scripts/mcp-check.ts uses 43000-43999, and CI may run both.
const PORT = 45000 + Math.floor(Math.random() * 1000);
const API = `http://127.0.0.1:${PORT}/api`;
const MAX_IMPORT = 64 * 1024;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "framecast-api-"));
const DATA_DIR = path.join(tmp, "data", "projects");
const ASSETS_DIR = path.join(tmp, "data", "uploads");
let server: ChildProcess;

before(async () => {
  server = spawn(process.execPath, [TSX, path.join(ROOT, "server", "index.ts")], {
    env: { ...process.env, API_PORT: String(PORT), DATA_DIR, ASSETS_DIR, FRAMECAST_MAX_IMPORT_BYTES: String(MAX_IMPORT) },
    stdio: ["ignore", "ignore", "ignore"],
  });
  let exited = false;
  server.once("exit", () => (exited = true));
  for (let i = 0; i < 100 && !exited; i++) {
    // Only trust a server that's actually ours: it reports the data folder we gave it.
    const info = await fetch(`${API}/info`).then((r) => (r.ok ? (r.json() as Promise<{ dataDir?: string }>) : null), () => null);
    if (info?.dataDir === DATA_DIR) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(exited ? `server exited during startup (port ${PORT} in use?)` : "server didn't start");
});

after(async () => {
  if (server && server.exitCode === null) {
    const gone = new Promise((r) => server.once("exit", r));
    server.kill();
    await gone;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Send a body in chunks with no Content-Length (Transfer-Encoding: chunked). */
function chunked(url: string, headers: Record<string, string>, chunks: number, chunkSize: number) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = request(url, { method: "POST", headers }, (res) => {
      let data = "";
      res.on("data", (d) => (data += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data ? JSON.parse(data) : null }));
    });
    req.on("error", reject);
    const buf = Buffer.alloc(chunkSize, 1);
    let sent = 0;
    const write = () => {
      while (sent < chunks) {
        sent++;
        if (!req.write(buf)) return void req.once("drain", write);
      }
      req.end();
    };
    write();
  });
}

const projectCount = () => (fs.existsSync(DATA_DIR) ? fs.readdirSync(DATA_DIR).length : 0);

test("import rejects a path-traversal extension and touches nothing outside the project", async () => {
  // The old check let these through and wrote (then deleted) `source${ext}` relative to the project
  // folder, i.e. these files. Plant them and make sure they survive untouched.
  const sentinels = [path.join(DATA_DIR, "escape.mp4"), path.join(tmp, "data", "x.mp4")];
  const before = projectCount();
  for (const f of sentinels) fs.writeFileSync(f, "keep me");
  for (const ext of ["/../../escape.mp4", "/../../../x.mp4", "../escape.mp4", ".mp4/../x"]) {
    const r = await fetch(`${API}/import?ext=${encodeURIComponent(ext)}`, { method: "POST", body: Buffer.alloc(100) });
    assert.equal(r.status, 400, ext);
    assert.match(((await r.json()) as any).error, /must be a \.mp4/, ext);
  }
  for (const f of sentinels) assert.equal(fs.readFileSync(f, "utf8"), "keep me", f);
  for (const f of sentinels) fs.rmSync(f);
  assert.equal(projectCount(), before);
});

test("import rejects a chunked body over the limit and cleans up", async () => {
  const before = projectCount();
  const r = await chunked(`${API}/import?ext=.mp4`, { "Content-Type": "application/octet-stream" }, 32, 8 * 1024);
  assert.equal(r.status, 413);
  assert.match(r.body.error, /too large/);
  assert.equal(projectCount(), before);
});

test("import rejects a declared Content-Length over the limit", async () => {
  const r = await fetch(`${API}/import?ext=.mp4`, { method: "POST", body: Buffer.alloc(MAX_IMPORT + 1) });
  assert.equal(r.status, 413);
});

test("an oversized image upload leaves no file in the library", async () => {
  const r = await chunked(`${API}/uploads`, { "Content-Type": "image/png" }, 41, 1024 * 1024);
  assert.equal(r.status, 413);
  assert.match(r.body.error, /Image too large/);
  assert.deepEqual(fs.readdirSync(ASSETS_DIR), []);
  assert.deepEqual(await fetch(`${API}/uploads`).then((x) => x.json()), []);
});

test("a small image upload works", async () => {
  const r = await fetch(`${API}/uploads`, { method: "POST", headers: { "Content-Type": "image/png" }, body: Buffer.alloc(100) });
  assert.equal(r.status, 200);
  const { url } = (await r.json()) as { url: string };
  assert.equal(fs.statSync(path.join(ASSETS_DIR, path.basename(url))).size, 100);
});

test("POST /projects validates audioIn", async () => {
  const post = (body: unknown) => fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  for (const audioIn of ["../x", "screen/../../x", 5, "mic"]) assert.equal((await post({ name: "bad", audioIn })).status, 400, String(audioIn));
  for (const audioIn of ["screen", "camera", "none", undefined]) {
    const r = await post({ name: "ok", audioIn });
    assert.equal(r.status, 200, String(audioIn));
    assert.equal(((await r.json()) as any).audioIn, audioIn ?? "screen");
  }
});

test("export upload rejects an fps other than 30 or 60", async () => {
  const p = (await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((r) => r.json())) as any;
  const { id: xid } = (await fetch(`${API}/projects/${p.id}/exports`, { method: "POST" }).then((r) => r.json())) as any;
  const r = await fetch(`${API}/projects/${p.id}/exports/${xid}?fps=1e9`, { method: "PUT", body: Buffer.alloc(10) });
  assert.equal(r.status, 400);
  assert.equal(fs.existsSync(path.join(DATA_DIR, p.id, "exports", `${xid}.render.webm`)), false);
});

test("a POST from a foreign Origin is refused", async () => {
  const r = await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" });
  assert.equal(r.status, 403);
  const ok = await fetch(`${API}/projects`, { headers: { Origin: "http://localhost:5173" } });
  assert.equal(ok.status, 200);
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("voice upload: converts audio to a voice clip file, rejects what isn't audio", { skip: !hasFfmpeg && "ffmpeg not on PATH" }, async () => {
  const p = (await fetch(`${API}/projects`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((r) => r.json())) as any;
  const wav = path.join(tmp, "line.wav");
  spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=d=1.5", wav]);
  const r = await fetch(`${API}/projects/${p.id}/voices`, { method: "PUT", headers: { "Content-Type": "audio/wav" }, body: fs.readFileSync(wav) });
  assert.equal(r.status, 200);
  const body = (await r.json()) as { file: string; duration: number };
  assert.match(body.file, /^voices\/v_[a-z0-9]+\.webm$/);
  assert.ok(Math.abs(body.duration - 1.5) < 0.1, `duration ${body.duration}`);
  assert.ok(fs.existsSync(path.join(DATA_DIR, p.id, body.file)));

  const bad = await fetch(`${API}/projects/${p.id}/voices`, { method: "PUT", body: Buffer.from("not audio at all") });
  assert.equal(bad.status, 400);
  // only the good clip is left behind: no raw upload, no half-written output
  assert.deepEqual(fs.readdirSync(path.join(DATA_DIR, p.id, "voices")), [path.basename(body.file)]);
});
