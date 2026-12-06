// Teleprompter (macOS only): Notch Prompter's prompter panel as a helper process the web app
// controls. The panel is hidden from all screen capture, so it never appears in recordings.
// The Swift sources in ./prompter are compiled once into the data dir's bin/ and reused.
//
//   GET  /api/prompter          -> { supported, running, status }
//   GET  /api/prompter/events   -> server-sent events: one `data:` per status change
//   POST /api/prompter          -> { cmd, text?, settings?, countdown?, index? }, forwarded to the helper
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Response, Router } from "express";
import { DATA_DIR } from "./store.js";

const exec = promisify(execFile);
const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "prompter");
const BIN = path.join(path.dirname(DATA_DIR), "bin", "framecast-prompter");
const supported = process.platform === "darwin";

let building: Promise<string> | null = null;
function binary(): Promise<string> {
  if (!supported) return Promise.reject(new Error("The teleprompter needs macOS."));
  building ??= (async () => {
    const sources = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith(".swift")).map((f) => path.join(SRC_DIR, f));
    const newest = Math.max(...sources.map((f) => fs.statSync(f).mtimeMs));
    if (!(fs.existsSync(BIN) && fs.statSync(BIN).mtimeMs >= newest)) {
      fs.mkdirSync(path.dirname(BIN), { recursive: true });
      // Build next to the binary and rename, so an interrupted build never leaves a "fresh" broken binary.
      const tmp = `${BIN}.${process.pid}.tmp`;
      try {
        await exec("swiftc", ["-O", ...sources, "-o", tmp], { timeout: 300_000 });
        fs.renameSync(tmp, BIN);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    return BIN;
  })().catch((e) => {
    building = null;
    throw new Error(`Couldn't build the teleprompter: ${buildError(e)}`);
  });
  return building;
}

/** A short, actionable reason for a failed `swiftc` run (missing tools vs. a compile error). */
export function buildError(e: any): string {
  const out = `${e?.stderr ?? ""}`.trim();
  if (e?.code === "ENOENT" || /xcrun: error|xcode-select|developer tools/i.test(out))
    return "Swift isn't installed. Install the Xcode command line tools (run `xcode-select --install`) and try again.";
  if (e?.killed) return "swiftc timed out.";
  return out.split("\n").filter((l) => /^\S.*\berror:/.test(l)).slice(0, 5).join("\n") || out.slice(0, 800) || e?.message;
}

let child: ChildProcessWithoutNullStreams | null = null;
let status: Record<string, unknown> | null = null;
const listeners = new Set<Response>();

function broadcast() {
  const msg = `data: ${JSON.stringify({ running: !!child, status })}\n\n`;
  for (const res of listeners) res.write(msg);
}

async function ensureRunning() {
  if (child) return child;
  const bin = await binary();
  if (child) return child; // started while we were building
  const c = spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"] });
  child = c;
  let buf = "";
  c.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const ev = JSON.parse(line);
        if (ev.event === "status") {
          delete ev.event;
          status = ev;
          broadcast();
        }
      } catch {
        /* ignore */
      }
    }
  });
  c.stderr.on("data", (d) => process.stderr.write(d));
  c.stdin.on("error", () => {});
  // e.g. the cached binary isn't executable; without a listener this would crash the server.
  c.on("error", (e) => process.stderr.write(`[prompter] ${e.message}\n`));
  c.on("exit", () => {
    if (child === c) {
      child = null;
      status = null;
      broadcast();
    }
  });
  return c;
}

// The helper also quits when its stdin closes (i.e. whenever this process dies, even on SIGKILL).
process.on("exit", () => child?.kill());

export function registerPrompterRoutes(app: Router) {
  app.get("/prompter", (_req, res) => res.json({ supported, running: !!child, status }));

  app.get("/prompter/events", (req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write(`data: ${JSON.stringify({ running: !!child, status })}\n\n`);
    listeners.add(res);
    req.on("close", () => listeners.delete(res));
  });

  app.post("/prompter", async (req, res) => {
    const { cmd, text, settings, countdown, index } = req.body ?? {};
    if (typeof cmd !== "string") return res.status(400).json({ error: "cmd is required" });
    // Nothing to stop or update when the helper isn't running; don't start it just for that.
    if (!child && cmd !== "start" && cmd !== "toggle") return res.json({ running: false, status });
    try {
      const c = await ensureRunning();
      c.stdin.write(JSON.stringify({ cmd, text, settings, countdown, index }) + "\n");
      res.json({ running: true, status });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });
}

