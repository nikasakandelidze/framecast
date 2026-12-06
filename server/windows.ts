// Window list + live window bounds for "crop to a window" recording (macOS only).
// The Swift helper is compiled once into the data dir and reused.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Router } from "express";
import { DATA_DIR } from "./store.js";
import { buildError } from "./prompter.js";

const exec = promisify(execFile);
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "window-helper.swift");
const BIN = path.join(path.dirname(DATA_DIR), "bin", "window-helper");

let building: Promise<string> | null = null;

function helper(): Promise<string> {
  if (process.platform !== "darwin") return Promise.reject(new Error("Cropping to a window needs macOS."));
  building ??= (async () => {
    const fresh = fs.existsSync(BIN) && fs.statSync(BIN).mtimeMs >= fs.statSync(SRC).mtimeMs;
    if (!fresh) {
      fs.mkdirSync(path.dirname(BIN), { recursive: true });
      // Build next to the binary and rename, so an interrupted build never leaves a "fresh" broken binary.
      const tmp = `${BIN}.${process.pid}.tmp`;
      try {
        await exec("swiftc", ["-O", SRC, "-o", tmp], { timeout: 180_000 });
        fs.renameSync(tmp, BIN);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    return BIN;
  })().catch((e) => {
    building = null;
    throw new Error(`Couldn't build the window helper: ${buildError(e)}`);
  });
  return building;
}

export function registerWindowRoutes(app: Router) {
  app.get("/windows", async (_req, res) => {
    try {
      const { stdout } = await exec(await helper(), ["list"], { timeout: 10_000 });
      res.type("json").send(stdout);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Server-sent events: one `data:` per change in the window's bounds, `{"gone":true}` when it closes.
  app.get("/windows/:id/bounds", async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Bad window id" });
    let bin: string;
    try {
      bin = await helper();
    } catch (e: any) {
      return res.status(500).json({ error: e.message });
    }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    const child = spawn(bin, ["watch", String(id)], { stdio: ["ignore", "pipe", "ignore"] });
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) res.write(`data: ${line}\n\n`);
      }
    });
    child.on("error", () => res.end()); // without a listener a spawn failure would crash the server
    child.on("exit", () => res.end());
    req.on("close", () => child.kill());
  });
}
