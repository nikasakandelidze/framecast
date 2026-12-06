import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { defaultEdit, type EditState, type LayoutSegment, type Zoom } from "../../shared/types";
import { layoutAt, modeAt, outputSize, safeCrop, zoomAt } from "../../src/render";

const zoom = (start: number, end: number, over: Partial<Zoom> = {}): Zoom => ({ id: `z${start}`, start, end, scale: 2, x: 0.3, y: 0.7, easing: "smooth", ...over });
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

/** Largest jump in scale / focus between t and t+0.002 over [from, to]. */
function maxJump(zooms: Zoom[], from: number, to: number) {
  let scale = 0;
  let focus = 0;
  for (let t = from; t < to; t += 0.001) {
    const a = zoomAt(zooms, t);
    const b = zoomAt(zooms, t + 0.002);
    scale = Math.max(scale, Math.abs(a.scale - b.scale));
    focus = Math.max(focus, Math.abs(a.cx - b.cx), Math.abs(a.cy - b.cy));
  }
  return { scale, focus };
}

describe("zoomAt", () => {
  test("no zooms is the full frame", () => assert.deepEqual(zoomAt([], 3), { scale: 1, cx: 0.5, cy: 0.5 }));

  const z = [zoom(2, 6)];
  test("before the zoom", () => assert.deepEqual(zoomAt(z, 1), { scale: 1, cx: 0.5, cy: 0.5 }));
  test("half way up the ramp", () => {
    // smooth ramp is 0.9 s and easeInOutCubic(0.5) = 0.5
    const s = zoomAt(z, 2.45);
    close(s.scale, 1.5);
    close(s.cx, 0.4);
    close(s.cy, 0.6);
  });
  test("holding", () => assert.deepEqual(zoomAt(z, 4), { scale: 2, cx: 0.3, cy: 0.7 }));
  test("after the zoom", () => assert.deepEqual(zoomAt(z, 7), { scale: 1, cx: 0.5, cy: 0.5 }));

  test("zero-length zoom stays finite", () => {
    for (const t of [2.999, 3, 3.001]) {
      const s = zoomAt([zoom(3, 3)], t);
      assert.ok([s.scale, s.cx, s.cy].every(Number.isFinite), JSON.stringify(s));
    }
  });

  test("linked zooms do not dip between them", () => {
    const zs = [zoom(0, 3), zoom(3.3, 6, { x: 0.6 })];
    for (let t = 0.9; t <= 5.1; t += 0.01) assert.ok(zoomAt(zs, t).scale >= 2 - 1e-9, `dip at ${t}`);
  });

  test("pan reaches its midpoint half way through the hold", () => {
    const s = zoomAt([zoom(0, 10, { x: 0.2, toX: 0.8, y: 0.5, toY: 0.5 })], 5);
    close(s.cx, 0.5);
  });

  test("overlapping zooms: the later one takes over without popping", () => {
    const zs = [zoom(0, 5), zoom(3, 8, { x: 0.6 })];
    close(zoomAt(zs, 4.999).scale, 2);
    close(zoomAt(zs, 5.001).scale, 2);
    close(zoomAt(zs, 4).cx, zoomAt([zoom(3, 8, { x: 0.6 })], 4).cx, 1e-9);
  });

  const continuity: [string, Zoom[]][] = [
    ["overlapping", [zoom(0, 5), zoom(3, 8, { x: 0.6, scale: 3 })]],
    ["overlapping mid-ramp", [zoom(0, 5), zoom(0.3, 8, { x: 0.9, scale: 3 })]],
    ["nested", [zoom(0, 10), zoom(3, 5, { scale: 3, x: 0.8 })]],
    ["same start", [zoom(1, 5), zoom(1, 8, { scale: 3, easing: "snappy" })]],
    ["adjacent", [zoom(0, 3), zoom(3, 6, { scale: 3, x: 0.1 })]],
    ["linked", [zoom(0, 3), zoom(3.3, 6, { scale: 1.5, toX: 0.9 })]],
    ["zero-length in a chain", [zoom(0, 3), zoom(3.2, 3.2, { scale: 4 }), zoom(3.5, 6)]],
    ["three overlapping", [zoom(0, 6), zoom(2, 7, { scale: 3 }), zoom(2.5, 9, { scale: 1.5, easing: "linear" })]],
  ];
  for (const [name, zs] of continuity) {
    test(`continuous: ${name}`, () => {
      const j = maxJump(zs, -1, 11);
      assert.ok(j.scale < 0.1, `scale jump ${j.scale}`);
      assert.ok(j.focus < 0.05, `focus jump ${j.focus}`);
    });
  }

  test("a nested zoom hands back to the zoom around it", () => {
    const outer = zoom(0, 10, { x: 0.2, toX: 0.8, y: 0.5 });
    const zs = [outer, zoom(3, 5, { id: "inner", scale: 3, x: 0.9 })];
    close(zoomAt(zs, 4).scale, 3);
    // after the inner zoom, the outer one is back in charge, at the same point of its pan as without the inner one
    assert.deepEqual(zoomAt(zs, 7), zoomAt([outer], 7));
    assert.equal(zoomAt(zs, 7).scale, 2);
  });

  test("an overlapping zoom doesn't speed up the earlier zoom's pan", () => {
    const first = zoom(0, 10, { x: 0.2, toX: 0.8, y: 0.5 });
    assert.deepEqual(zoomAt([first, zoom(3, 12)], 2.5), zoomAt([first], 2.5));
  });

  test("result does not depend on array order", () => {
    const zs = [zoom(0, 5), zoom(0, 5, { id: "other", scale: 3 }), zoom(3, 8)];
    for (let t = 0; t < 9; t += 0.25) assert.deepEqual(zoomAt(zs, t), zoomAt([...zs].reverse(), t));
  });
});

describe("outputSize", () => {
  const cases: [EditState["style"]["aspect"], number, { w: number; h: number }][] = [
    ["16:9", 1080, { w: 1920, h: 1080 }],
    ["9:16", 720, { w: 720, h: 1280 }],
    ["4:3", 720, { w: 960, h: 720 }],
    ["1:1", 1080, { w: 1080, h: 1080 }],
  ];
  for (const [aspect, h, want] of cases) test(`${aspect}@${h}`, () => assert.deepEqual(outputSize(aspect, h), want));
  test("odd height gives even dimensions", () => {
    for (const aspect of ["16:9", "9:16", "4:3", "1:1"] as const) {
      const s = outputSize(aspect, 721);
      assert.equal(s.w % 2, 0);
      assert.equal(s.h % 2, 0);
    }
  });
});

describe("safeCrop", () => {
  const full = { x: 0, y: 0, w: 1, h: 1 };
  const cases: [string, EditState["crop"], { x: number; y: number; w: number; h: number }][] = [
    ["missing", undefined, full],
    ["inside the frame", { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }],
    ["past the left edge", { x: -0.2, y: 0, w: 0.5, h: 1 }, { x: 0, y: 0, w: 0.3, h: 1 }],
    ["past the top edge", { x: 0, y: -0.5, w: 1, h: 0.75 }, { x: 0, y: 0, w: 1, h: 0.25 }],
    ["past the right edge", { x: 0.8, y: 0, w: 0.5, h: 1 }, { x: 0.8, y: 0, w: 0.2, h: 1 }],
    ["NaN", { x: NaN, y: 0, w: 1, h: 1 }, full],
    ["zero width", { x: 0.2, y: 0, w: 0, h: 1 }, full],
    ["entirely outside", { x: -2, y: 0, w: 1, h: 1 }, full],
  ];
  for (const [name, c, want] of cases) {
    test(name, () => {
      const r = safeCrop(c);
      for (const k of ["x", "y", "w", "h"] as const) close(r[k], want[k], 1e-9);
    });
  }
});

describe("layout", () => {
  const seg = (id: string, start: number, end: number, mode: LayoutSegment["mode"]): LayoutSegment => ({ id, start, end, mode });
  const withLayouts = (layouts: LayoutSegment[]): EditState => ({ ...defaultEdit(10), layouts });
  const at = (e: EditState, t: number) => layoutAt(e, t, 1920, 1080, 16 / 9, true, true, 0);

  test("modeAt: the latest-starting containing segment wins in either order", () => {
    const a = seg("a", 0, 10, "screen");
    const b = seg("b", 2, 4, "camera");
    for (const layouts of [[a, b], [b, a]]) {
      const e = withLayouts(layouts);
      assert.equal(modeAt(e, 3), "camera");
      assert.equal(modeAt(e, 5), "screen");
      assert.equal(modeAt(e, 11), "pip");
    }
  });

  test("layoutAt does not depend on array order with boundaries within the transition time", () => {
    const cam = seg("a", 0, 5, "camera");
    const split = seg("b", 5.3, 8, "split");
    const e1 = withLayouts([cam, split]);
    const e2 = withLayouts([split, cam]);
    for (let t = 0; t <= 9; t += 0.05) assert.deepEqual(at(e1, t), at(e2, t), `t=${t}`);
  });

  test("chained transitions do not snap", () => {
    const e = withLayouts([seg("a", 0, 5, "camera"), seg("b", 5.3, 8, "split")]);
    for (const b of [5, 5.3, 8]) {
      const before = at(e, b - 0.001);
      const after = at(e, b + 0.001);
      assert.ok(Math.abs(before.screen.x - after.screen.x) < 5, `screen.x jumps at ${b}`);
      assert.ok(Math.abs(before.cam.w - after.cam.w) < 5, `cam.w jumps at ${b}`);
      assert.ok(Math.abs(before.screenAlpha - after.screenAlpha) < 0.05, `screenAlpha jumps at ${b}`);
    }
  });
});
