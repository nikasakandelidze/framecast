// Unit tests (`npm test`): runs every `test/**/*.test.ts` file with Node's built-in test runner.
// Listing the files here (instead of a shell glob) keeps it working on every OS and every Node 20+.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(ROOT, "test");
const only = process.argv.slice(2);

const files = fs
  .readdirSync(dir, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".test.ts"))
  .filter((f) => !only.length || only.some((o) => f.includes(o)))
  .sort()
  .map((f) => path.join(dir, f));

if (!files.length) {
  console.error(only.length ? `No test files match ${only.join(", ")}` : "No test files found in test/");
  process.exit(1);
}

const r = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-reporter=spec", ...files], { stdio: "inherit", cwd: ROOT });
process.exit(r.status ?? 1);
