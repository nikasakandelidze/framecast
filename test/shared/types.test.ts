import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  addCut,
  defaultCamera,
  defaultEdit,
  defaultStyle,
  feedbackPrompt,
  fmtTime,
  keptSegments,
  nextPlayable,
  voiceFileTime,
  voicesAt,
  outputDuration,
  planSegments,
  type Cut,
  type EditState,
  type Note,
  type Seg,
} from "../../shared/types";

const edit = (over: Partial<EditState> = {}, duration = 10): EditState => ({ ...defaultEdit(duration), ...over });
const cut = (start: number, end: number, id = `c${start}`, fade?: number): Cut => (fade == null ? { id, start, end } : { id, start, end, fade });

function assertSegsClose(actual: Seg[], expected: Seg[]) {
  assert.equal(actual.length, expected.length, `segments: ${JSON.stringify(actual)}`);
  actual.forEach((s, i) => {
    for (const k of ["start", "end", "xOut"] as const) {
      assert.ok(Math.abs(s[k] - expected[i][k]) < 1e-9, `seg ${i}.${k}: ${s[k]} != ${expected[i][k]}`);
    }
  });
}

describe("keptSegments", () => {
  const cases: { name: string; e: EditState; want: [number, number][] }[] = [
    { name: "no cuts", e: edit(), want: [[0, 10]] },
    { name: "overlapping cuts", e: edit({ cuts: [cut(1, 3), cut(2, 4)] }), want: [[0, 1], [4, 10]] },
    { name: "unsorted cuts", e: edit({ cuts: [cut(6, 7), cut(1, 2)] }), want: [[0, 1], [2, 6], [7, 10]] },
    { name: "cuts reaching outside the trim", e: edit({ trim: { start: 2, end: 8 }, cuts: [cut(0, 3), cut(7, 12), cut(9, 10)] }), want: [[3, 7]] },
    { name: "full cut", e: edit({ cuts: [cut(0, 10)] }), want: [] },
    { name: "sliver under 0.01 s is dropped", e: edit({ cuts: [cut(0, 5), cut(5.005, 10)] }), want: [] },
    { name: "zero-length cut is ignored", e: edit({ cuts: [cut(5, 5)] }), want: [[0, 10]] },
    { name: "reversed trim keeps nothing", e: edit({ trim: { start: 8, end: 2 } }), want: [] },
  ];
  for (const c of cases) test(c.name, () => assert.deepEqual(keptSegments(c.e), c.want));
});

test("outputDuration sums the kept segments", () => {
  assert.equal(outputDuration(edit()), 10);
  assert.equal(outputDuration(edit({ cuts: [cut(1, 3)], trim: { start: 0, end: 9 } })), 7);
  assert.equal(outputDuration(edit({ cuts: [cut(0, 10)] })), 0);
});

describe("nextPlayable", () => {
  const e = edit({ trim: { start: 1, end: 10 }, cuts: [cut(2, 4)] });
  const cases: [string, number, number | null][] = [
    ["negative time", -1, 1],
    ["before the trim", 0.5, 1],
    ["inside a kept segment", 1.5, 1.5],
    ["inside a cut", 3, 4],
    ["at the cut end", 4, 4],
    ["at the end", 10, null],
    ["past the end", 12, null],
  ];
  for (const [name, t, want] of cases) test(name, () => assert.equal(nextPlayable(e, t), want));
});

describe("addCut", () => {
  test("reversed arguments are normalized", () => {
    assert.deepEqual(addCut([], 3, 1, "x"), [{ id: "x", start: 1, end: 3 }]);
  });
  test("a cut touching within 0.01 s merges and keeps the existing id", () => {
    assert.deepEqual(addCut([cut(1, 2, "a")], 2.005, 3, "new"), [{ id: "a", start: 1, end: 3 }]);
  });
  test("a cut bridging two cuts merges all three", () => {
    const out = addCut([cut(1, 2, "a"), cut(3, 4, "b")], 1.5, 3.5, "new");
    assert.equal(out.length, 1);
    assert.equal(out[0].start, 1);
    assert.equal(out[0].end, 4);
    assert.ok(["a", "b"].includes(out[0].id));
  });
  test("a non-touching cut is kept separate", () => {
    assert.deepEqual(addCut([cut(1, 2, "a")], 2.02, 3, "new"), [
      { id: "a", start: 1, end: 2 },
      { id: "new", start: 2.02, end: 3 },
    ]);
  });
  test("times are rounded to 3 decimals", () => {
    assert.deepEqual(addCut([], 1.23456, 2.98765, "x"), [{ id: "x", start: 1.235, end: 2.988 }]);
  });
  test("output is sorted by start", () => {
    const out = addCut([cut(5, 6, "a"), cut(8, 9, "b")], 1, 2, "new");
    assert.deepEqual(out.map((c) => c.id), ["new", "a", "b"]);
  });
});

describe("fmtTime", () => {
  const cases: [number, string][] = [
    [0, "0:00.0"],
    [61.5, "1:01.5"],
    [NaN, "0:00"],
    [Infinity, "0:00"],
    [59.96, "1:00.0"],
    [119.95, "2:00.0"],
    [-5, "0:00.0"],
  ];
  for (const [t, want] of cases) test(`${t} -> ${want}`, () => assert.equal(fmtTime(t), want));
});

describe("feedbackPrompt", () => {
  const note = (id: string, time: number, text: string, author: Note["author"] = "user", done = false): Note => ({ id, time, text, author, done });
  const project = (notes: Note[]) => ({ id: "p1", name: "Demo", edit: edit({ notes }) });

  test("lists only open user notes with text, sorted, newlines joined", () => {
    const out = feedbackPrompt(
      project([
        note("n1", 5, "zoom here"),
        note("n2", 1, "cut this\n  and this"),
        note("n3", 2, "already done", "user", true),
        note("n4", 3, "from claude", "claude"),
        note("n5", 4, "   "),
      ]),
    );
    assert.match(out, /project id: p1/);
    assert.match(out, /I left 2 timestamped comments while/);
    const lines = out.split("\n").filter((l) => /^\d+\. /.test(l));
    assert.deepEqual(lines, ["1. [0:01.0 · 1.00s] cut this / and this", "2. [0:05.0 · 5.00s] zoom here"]);
  });

  test("uses the singular for one comment", () => {
    assert.match(feedbackPrompt(project([note("n1", 1, "one")])), /I left 1 timestamped comment while/);
  });
});

test("defaultEdit shape", () => {
  assert.deepEqual(defaultEdit(12), {
    trim: { start: 0, end: 12 },
    cuts: [],
    zooms: [],
    layouts: [],
    texts: [],
    notes: [],
    voices: [],
    defaultLayout: "pip",
    style: defaultStyle(),
    camera: defaultCamera(),
    audio: { enhance: true, volume: 1 },
  });
  assert.equal(defaultEdit(5, undefined, undefined, "camera").defaultLayout, "camera");
});

describe("planSegments", () => {
  const dissolve = (duration: number, cuts: Cut[]) => edit({ cuts, transition: { style: "dissolve", duration } });
  const cases: { name: string; e: EditState; want: Seg[] }[] = [
    { name: "no transition: kept segments, hard cuts", e: edit({ cuts: [cut(4, 5)] }), want: [{ start: 0, end: 4, xOut: 0 }, { start: 5, end: 10, xOut: 0 }] },
    { name: "explicit cut style", e: edit({ cuts: [cut(4, 5)], transition: { style: "cut", duration: 0.5 } }), want: [{ start: 0, end: 4, xOut: 0 }, { start: 5, end: 10, xOut: 0 }] },
    { name: "dissolve 0.5 centred on the cut", e: dissolve(0.5, [cut(4, 5)]), want: [{ start: 0, end: 4.25, xOut: 0.5 }, { start: 4.75, end: 10, xOut: 0 }] },
    { name: "per-cut fade 0 forces a hard cut", e: dissolve(0.5, [cut(4, 5, "c", 0)]), want: [{ start: 0, end: 4, xOut: 0 }, { start: 5, end: 10, xOut: 0 }] },
    { name: "per-cut fade 0.2", e: dissolve(0.5, [cut(4, 5, "c", 0.2)]), want: [{ start: 0, end: 4.1, xOut: 0.2 }, { start: 4.9, end: 10, xOut: 0 }] },
    { name: "short segments fall back to a hard cut", e: dissolve(0.5, [cut(0.5, 9.5)]), want: [{ start: 0, end: 0.5, xOut: 0 }, { start: 9.5, end: 10, xOut: 0 }] },
    { name: "duration clamped up to 0.1", e: dissolve(0.01, [cut(4, 5)]), want: [{ start: 0, end: 4.05, xOut: 0.1 }, { start: 4.95, end: 10, xOut: 0 }] },
    { name: "duration clamped down to 1", e: dissolve(5, [cut(4, 5)]), want: [{ start: 0, end: 4.5, xOut: 1 }, { start: 4.5, end: 10, xOut: 0 }] },
  ];
  for (const c of cases) test(c.name, () => assertSegsClose(planSegments(c.e, 10), c.want));

  test("total output length is unchanged by dissolves", () => {
    const e = dissolve(0.6, [cut(2, 3), cut(5, 6, "f", 0.3), cut(8, 8.5)]);
    const segs = planSegments(e, 10);
    const played = segs.reduce((a, s) => a + (s.end - s.start) - s.xOut, 0);
    assert.ok(Math.abs(played - outputDuration(e)) < 1e-9, `${played} vs ${outputDuration(e)}`);
    assert.ok(segs.some((s) => s.xOut > 0));
  });
});

describe("voice clips", () => {
  const clip = (id: string, start: number, end: number, mode: "replace" | "mix", offset = 0) => ({ id, start, end, offset, file: `voices/${id}.webm`, fileDuration: 10, gain: 1, mode });
  const edit = { voices: [clip("a", 2, 4, "replace"), clip("b", 3, 6, "mix", 1.5)] };

  test("voicesAt lists the clips under a time, end exclusive", () => {
    assert.deepEqual(voicesAt(edit, 1.9).clips, []);
    assert.deepEqual(voicesAt(edit, 2).clips.map((v) => v.id), ["a"]);
    assert.deepEqual(voicesAt(edit, 3.5).clips.map((v) => v.id), ["a", "b"]);
    assert.deepEqual(voicesAt(edit, 4).clips.map((v) => v.id), ["b"]);
    assert.deepEqual(voicesAt(edit, 6).clips, []);
  });

  test("voicesAt mutes the recording only under a replace clip", () => {
    assert.equal(voicesAt(edit, 3.5).replaced, true);
    assert.equal(voicesAt(edit, 5).replaced, false);
    assert.equal(voicesAt({ voices: undefined as any }, 5).replaced, false);
  });

  test("voiceFileTime counts from the clip's offset into its file", () => {
    assert.equal(voiceFileTime(edit.voices[0], 3), 1);
    assert.equal(voiceFileTime(edit.voices[1], 3), 1.5);
    assert.equal(voiceFileTime(edit.voices[1], 5), 3.5);
  });
});
