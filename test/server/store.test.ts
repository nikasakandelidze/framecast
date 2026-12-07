import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultEdit, type EditState, type Note, type Zoom } from "../../shared/types";

// store.ts creates its data folders at import time, so point it at a throwaway one first.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "framecast-store-"));
process.env.DATA_DIR = path.join(tmp, "projects");
process.env.ASSETS_DIR = path.join(tmp, "uploads");
const store = await import("../../server/store");

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A project with a known source duration, as if a recording had been finalized. */
function recording(duration = 10) {
  const p = store.createProject({ name: "test" });
  p.duration = duration;
  p.edit = defaultEdit(duration);
  return store.saveProject(p);
}

/** Zooms and notes as a hand-written REST call might send them: optional fields left out. */
const zoom = (z: Omit<Zoom, "easing"> & Partial<Zoom>) => z as Zoom;
const note = (n: Omit<Note, "author"> & Partial<Note>) => n as Note;

const edit = (id: string, fn: (e: EditState) => void, message = "edit") => store.updateEdit(id, fn, { source: "user", message });

describe("projectDir", () => {
  test("accepts plain ids", () => {
    assert.equal(path.basename(store.projectDir("abc_12-x")), "abc_12-x");
  });
  for (const bad of ["", "..", "../x", "a/b", "a\\b", "a b", "é"]) {
    test(`rejects ${JSON.stringify(bad)}`, () => {
      assert.throws(() => store.projectDir(bad), (e: unknown) => e instanceof store.HttpError && e.status === 400);
    });
  }
});

describe("getProject / findProject", () => {
  test("unknown id is a 404", () => {
    assert.throws(() => store.getProject("nope"), (e: unknown) => e instanceof store.HttpError && e.status === 404);
  });

  test("findProject falls back to an exact, case-insensitive name", () => {
    const p = store.createProject({ name: "My Demo Video" });
    assert.equal(store.findProject("my demo video").id, p.id);
    assert.throws(() => store.findProject("My Demo"), /not found/);
  });

  test("a corrupt project.json is reported as itself, not as not-found", () => {
    const dir = path.join(process.env.DATA_DIR!, "corrupt1");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "project.json"), "{ not json");
    assert.throws(() => store.findProject("corrupt1"), SyntaxError);
    // ...and doesn't break listing the healthy ones
    assert.ok(store.listProjects().every((p) => p.id !== "corrupt1"));
  });
});

describe("saveProject", () => {
  test("bumps the version and writes atomically", () => {
    const p = recording();
    const v = p.version;
    const saved = store.saveProject(structuredClone(p));
    assert.equal(saved.version, v + 1);
    const dir = store.projectDir(p.id);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["project.json"]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "project.json"), "utf8")).version, v + 1);
  });

  test("emits a project event for live sync", () => {
    const p = recording();
    let seen: unknown;
    const on = (ev: unknown) => (seen = ev);
    store.bus.on("event", on);
    try {
      edit(p.id, (e) => void (e.style.padding = 0.1));
    } finally {
      store.bus.off("event", on);
    }
    assert.equal((seen as { type: string; project: { id: string } }).type, "project");
    assert.equal((seen as { project: { id: string } }).project.id, p.id);
  });
});

describe("updateEdit", () => {
  test("applies the change, logs activity and enables undo", () => {
    const p = recording();
    const out = edit(p.id, (e) => void e.zooms.push(zoom({ id: "z1", start: 1, end: 3, scale: 2, x: 0.5, y: 0.5 })), "Added a zoom");
    assert.equal(out.edit.zooms.length, 1);
    assert.equal(out.activity[0]?.message, "Added a zoom");
    assert.equal(out.activity[0]?.source, "user");
    assert.deepEqual(store.historyInfo(p.id), { canUndo: true, canRedo: false });
  });

  test("the mutate callback gets a copy: a throwing edit changes nothing", () => {
    const p = recording();
    const beforeEdit = structuredClone(store.getProject(p.id).edit);
    assert.throws(() =>
      edit(p.id, (e) => {
        e.zooms.push(zoom({ id: "z", start: 1, end: 2, scale: 2, x: 0.5, y: 0.5 }));
        throw new Error("bad input");
      }),
    );
    assert.deepEqual(store.getProject(p.id).edit, beforeEdit);
    assert.equal(store.historyInfo(p.id).canUndo, false);
  });

  test("may return a replacement edit instead of mutating", () => {
    const p = recording();
    const next = defaultEdit(10);
    next.style.padding = 0.2;
    const out = store.updateEdit(p.id, () => next, { source: "user", message: "" });
    assert.equal(out.edit.style.padding, 0.2);
    assert.equal(out.activity.length, 0, "an empty message logs no activity");
  });
});

describe("undo / redo", () => {
  test("round-trips exact states", () => {
    const p = recording();
    const s0 = structuredClone(store.getProject(p.id).edit);
    const s1 = structuredClone(edit(p.id, (e) => void (e.style.padding = 0.1)).edit);
    edit(p.id, (e) => void (e.style.padding = 0.2));
    assert.deepEqual(store.undo(p.id, "user").edit, s1);
    assert.deepEqual(store.undo(p.id, "user").edit, s0);
    assert.deepEqual(store.historyInfo(p.id), { canUndo: false, canRedo: true });
    assert.equal(store.redo(p.id, "claude").edit.style.padding, 0.1);
    assert.equal(store.getProject(p.id).activity[0]?.source, "claude");
  });

  test("a new edit clears redo", () => {
    const p = recording();
    edit(p.id, (e) => void (e.style.padding = 0.1));
    store.undo(p.id, "user");
    edit(p.id, (e) => void (e.style.padding = 0.15));
    assert.equal(store.historyInfo(p.id).canRedo, false);
    assert.throws(() => store.redo(p.id, "user"), /Nothing to redo/);
  });

  test("empty stacks are a 400", () => {
    const p = recording();
    assert.throws(() => store.undo(p.id, "user"), (e: unknown) => e instanceof store.HttpError && e.status === 400);
    assert.throws(() => store.redo(p.id, "user"), (e: unknown) => e instanceof store.HttpError && e.status === 400);
  });

  test("history is capped at 200 entries in both directions", () => {
    const p = recording();
    for (let i = 0; i < 210; i++) edit(p.id, (e) => void (e.style.radius = i % 80), "");
    let undos = 0;
    while (store.historyInfo(p.id).canUndo) {
      store.undo(p.id, "user");
      undos++;
    }
    assert.equal(undos, 200);
    let redos = 0;
    while (store.historyInfo(p.id).canRedo) {
      store.redo(p.id, "user");
      redos++;
    }
    assert.equal(redos, 200);
  });

  test("deleting a project drops its history", () => {
    const p = recording();
    edit(p.id, (e) => void (e.style.padding = 0.1));
    store.deleteProject(p.id);
    assert.deepEqual(store.historyInfo(p.id), { canUndo: false, canRedo: false });
    assert.throws(() => store.undo(p.id, "user"), /not found/);
  });
});

describe("sanitize", () => {
  const clean = (fn: (e: EditState) => void, duration = 10) => {
    const e = defaultEdit(duration);
    fn(e);
    store.sanitize(e, duration);
    return e;
  };
  const NaNish = Number("x");

  test("leaves a default edit unchanged", () => {
    assert.deepEqual(clean(() => {}), defaultEdit(10));
  });

  test("trim: clamped into the recording, at least 0.1 s long", () => {
    assert.deepEqual(clean((e) => (e.trim = { start: -5, end: 99 })).trim, { start: 0, end: 10 });
    assert.deepEqual(clean((e) => (e.trim = { start: 4, end: 4 })).trim, { start: 4, end: 4.1 });
    // a start at (or past) the end used to collapse to a zero-length video
    const late = clean((e) => (e.trim = { start: 10, end: 10 })).trim;
    assert.ok(late.end - late.start >= 0.1 - 1e-9, JSON.stringify(late));
    assert.equal(late.end, 10);
  });

  test("voice clips: only uploaded voice files, never played past the file's end", () => {
    const v = (over: Record<string, unknown>) => ({ id: "v", start: 1, end: 4, offset: 0, file: "voices/v_abc123.webm", fileDuration: 3, gain: 1, mode: "replace", ...over });
    const e = clean((x) => {
      x.voices = [
        v({ id: "ok" }),
        v({ id: "escape", file: "../../etc/passwd" }),
        v({ id: "abs", file: "/tmp/x.webm" }),
        v({ id: "long", start: 5, end: 9.5 }), // 3 s file: ends at 8
        v({ id: "trimmed", start: 2, end: 9, offset: 2 }), // 1 s left in the file: ends at 3
        v({ id: "loud", start: 6, end: 7, gain: 9, mode: "weird" }),
      ] as any;
    });
    assert.deepEqual(e.voices.map((x) => x.id), ["ok", "trimmed", "long", "loud"]);
    assert.equal(e.voices.find((x) => x.id === "long")!.end, 8);
    assert.equal(e.voices.find((x) => x.id === "trimmed")!.end, 3);
    const loud = e.voices.find((x) => x.id === "loud")!;
    assert.equal(loud.gain, 2);
    assert.equal(loud.mode, "replace");
  });

  test("voice clips: an edit without the field gets an empty list", () => {
    assert.deepEqual(clean((x) => delete (x as Partial<EditState>).voices).voices, []);
  });

  test("trim: an unset end means the whole recording", () => {
    assert.deepEqual(clean((e) => (e.trim = { start: 2, end: 0 })).trim, { start: 2, end: 10 });
  });

  test("trim: before the recording is probed, nothing is invented", () => {
    const e = clean(() => {}, 0);
    assert.deepEqual(e.trim, { start: 0, end: 0 });
    assert.deepEqual(clean((x) => (x.trim = { start: 1, end: 3 }), 0).trim, { start: 1, end: 3 });
  });

  test("ranges: clamped, sorted, and too-short or reversed ones dropped", () => {
    const e = clean((x) => {
      x.cuts = [
        { id: "late", start: 8, end: 12 },
        { id: "reversed", start: 5, end: 4 },
        { id: "tiny", start: 2, end: 2.01 },
        { id: "early", start: -1, end: 1 },
      ];
    });
    assert.deepEqual(
      e.cuts.map((c) => [c.id, c.start, c.end]),
      [
        ["early", 0, 1],
        ["late", 8, 10],
      ],
    );
  });

  test("zooms: scale and focus clamped, easing defaulted", () => {
    const [z] = clean((e) => (e.zooms = [zoom({ id: "z", start: 1, end: 3, scale: 9, x: -1, y: 2, toX: 1.5 })])).zooms;
    assert.deepEqual(z, zoom({ id: "z", start: 1, end: 3, scale: 4, x: 0, y: 1, toX: 1, toY: undefined, easing: "smooth" }));
    assert.equal(clean((e) => (e.zooms = [zoom({ id: "z", start: 1, end: 3, scale: 0.5, x: 0.5, y: 0.5 })])).zooms[0]?.scale, 1.1);
  });

  test("non-numbers from a hand-written PUT don't become NaN on disk", () => {
    const e = clean((x) => {
      x.style.padding = NaNish;
      x.audio.volume = "loud" as unknown as number;
      x.camera.size = null as unknown as number;
      x.zooms = [zoom({ id: "z", start: 1, end: 3, scale: NaNish, x: NaNish, y: 0.5 })];
      x.audio.music = { enabled: true, level: NaNish };
    });
    assert.equal(e.style.padding, 0.07);
    assert.equal(e.audio.volume, 1);
    assert.equal(e.camera.size, 0.26);
    assert.equal(e.zooms[0]?.scale, 1.8);
    assert.equal(e.zooms[0]?.x, 0.5);
    assert.equal(e.audio.music?.level, -26);
    assert.doesNotMatch(JSON.stringify(e), /null/);
  });

  test("notes: kept sorted and clamped; malformed ones dropped", () => {
    const e = clean((x) => {
      x.notes = [
        note({ id: "b", time: 50, text: "late" }),
        note({ id: "a", time: 1, text: "early", author: "claude" }),
        note({ id: "c", time: 2, text: 5 as unknown as string }),
        null as unknown as EditState["notes"][number],
      ];
    });
    assert.deepEqual(
      e.notes.map((n) => [n.id, n.time, n.author]),
      [
        ["a", 1, "claude"],
        ["b", 10, "user"],
      ],
    );
  });

  test("background image must be an /uploads URL", () => {
    assert.equal(clean((e) => (e.style.background.image = "/uploads/img_1.png")).style.background.image, "/uploads/img_1.png");
    for (const bad of ["/etc/passwd", "/uploads/../x.png", "http://x/y.png", "/uploads/a/b.png"]) {
      assert.equal(clean((e) => (e.style.background.image = bad)).style.background.image, undefined, bad);
    }
  });

  test("style and camera bounds", () => {
    const e = clean((x) => {
      x.style.padding = 1;
      x.style.radius = -3;
      x.style.shadow = 2;
      x.camera.size = 5;
      x.audio.volume = 9;
      x.style.background.blur = 100;
      x.style.background.dim = 1;
    });
    assert.deepEqual(
      [e.style.padding, e.style.radius, e.style.shadow, e.camera.size, e.audio.volume, e.style.background.blur, e.style.background.dim],
      [0.25, 0, 1, 0.6, 2, 40, 0.8],
    );
  });
});

describe("listProjects", () => {
  let dir: string;
  before(() => {
    dir = path.join(process.env.DATA_DIR!, ".DS_Store");
    fs.writeFileSync(dir, "");
  });
  test("skips stray files and sorts newest first", () => {
    const list = store.listProjects();
    assert.ok(list.length > 0);
    for (let i = 1; i < list.length; i++) assert.ok(list[i - 1]!.createdAt >= list[i]!.createdAt);
  });
});
