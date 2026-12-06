import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HttpError } from "./store.js";

/**
 * Loopback names, plus any extra hosts the user opted into with ALLOWED_HOSTS (comma-separated).
 * Empty entries are dropped: `ALLOWED_HOSTS=` would otherwise allow requests with no Host header.
 */
export function allowedHosts(extra = process.env.ALLOWED_HOSTS): Set<string> {
  const more = extra?.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean) ?? [];
  return new Set(["localhost", "127.0.0.1", "[::1]", ...more]);
}

const hostname = (hostPort: string) => hostPort.replace(/:\d+$/, "").toLowerCase();

/**
 * Only answer requests addressed to this machine (blocks DNS rebinding) and, when a browser sends an
 * Origin, only from a local page (blocks other websites posting to the API or MCP endpoint).
 * Returns the reason to reject the request, or null to let it through.
 */
export function checkRequest(req: { host?: string; origin?: string; method: string }, allowed: Set<string>): string | null {
  const host = hostname(req.host ?? "");
  if (!allowed.has(host)) return `Host "${host}" not allowed. Add it to ALLOWED_HOSTS to permit it.`;
  const origin = req.origin;
  // "null" comes from sandboxed iframes and file:// pages, which any website can create: allow it for reads only.
  if (origin && (origin !== "null" || (req.method !== "GET" && req.method !== "HEAD"))) {
    let ok = false;
    try {
      ok = allowed.has(hostname(new URL(origin).host));
    } catch {}
    if (!ok) return `Origin "${origin}" not allowed.`;
  }
  return null;
}

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${+(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${+(n / 1024 ** 2).toFixed(1)} MB`;
  return `${n} bytes`;
}

/**
 * Stream a request body to `dest`, counting bytes as they arrive: Content-Length alone can't be trusted
 * (chunked bodies have none). Over `maxBytes` it rejects with a 413, and on any failure (too large, client
 * aborted, disk error) the partial file is removed so it never shows up as a half-written recording or image.
 */
export async function writeBody(req: IncomingMessage, dest: string, maxBytes: number, what = "Upload"): Promise<number> {
  const tooLarge = () => new HttpError(413, `${what} too large (max ${formatBytes(maxBytes)}).`);
  if (Number(req.headers["content-length"]) > maxBytes) throw tooLarge();
  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) cb(tooLarge());
      else cb(null, chunk);
    },
  });
  const out = fs.createWriteStream(dest);
  // req is piped by hand instead of handed to pipeline(): pipeline would destroy the request (and with it the
  // socket) on a 413, and the client would see a connection reset instead of the error message.
  const abort = () => {
    if (!req.complete) limit.destroy(new Error("Upload aborted"));
  };
  req.on("error", abort);
  req.on("close", abort);
  req.pipe(limit);
  try {
    await pipeline(limit, out);
    return size;
  } catch (e) {
    req.unpipe(limit);
    // the file is opened asynchronously, so wait for it to close or the removal could race its creation
    if (!out.closed) await new Promise((r) => out.once("close", r));
    fs.rmSync(dest, { force: true });
    throw e;
  } finally {
    req.off("error", abort);
    req.off("close", abort);
  }
}
