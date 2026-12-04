import fs from "node:fs";
import path from "node:path";
import { uid } from "../shared/types.js";
import { ASSETS_DIR } from "./store.js";

const EXT = /\.(jpe?g|png|webp|gif|avif)$/i;

export function listUploads(): { url: string; file: string; addedAt: number }[] {
  return fs
    .readdirSync(ASSETS_DIR)
    .filter((f) => EXT.test(f))
    .map((f) => ({ file: f, url: `/uploads/${f}`, addedAt: fs.statSync(path.join(ASSETS_DIR, f)).mtimeMs }))
    .sort((a, b) => b.addedAt - a.addedAt);
}

/** Copy a local image file (e.g. one Claude found on disk) into the upload library. */
export function importLocalImage(src: string): string {
  const abs = path.resolve(src);
  if (!EXT.test(abs)) throw new Error("Background image must be a .jpg, .png, .webp, .gif or .avif file");
  const st = fs.statSync(abs);
  if (!st.isFile()) throw new Error(`${abs} is not a file`);
  if (st.size > 40 * 1024 * 1024) throw new Error("Image too large (max 40 MB)");
  const file = `${uid("img_")}${path.extname(abs).toLowerCase().replace(".jpeg", ".jpg")}`;
  fs.copyFileSync(abs, path.join(ASSETS_DIR, file));
  return `/uploads/${file}`;
}

export function isUploadUrl(url: string): boolean {
  const m = url.match(/^\/uploads\/([\w.-]+)$/);
  return !!m && fs.existsSync(path.join(ASSETS_DIR, m[1]));
}
