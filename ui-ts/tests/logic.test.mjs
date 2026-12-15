import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { effectiveStyle, itemIndex, SettingsQueue, windowRange } from "../src/logic.ts";
import { DEFAULT_OPTIONS } from "../src/types.ts";

test("legacy style opt-out overrides saved cinema choice", () => {
  assert.equal(effectiveStyle({ ...DEFAULT_OPTIONS, uiStyle: "cinema" }), "standard");
  assert.equal(effectiveStyle({ ...DEFAULT_OPTIONS, experimentalUiEnabled: true, uiStyle: "cinema" }), "cinema");
  assert.equal(DEFAULT_OPTIONS.experimentalThemeEnabled, false);
});
test("duplicate basenames retain their file identity", () => {
  const files = ["blob:first", "blob:second"].map(objectUrl => ({ path: "same.jpg", objectUrl }));
  assert.equal(itemIndex(files, files[1]), 1);
  assert.equal(itemIndex(files, { ...files[1] }), -1);
  assert.equal(itemIndex([{ path: "local" }], { path: "local" }), 0);
});
test("deep selection mounts a window, not a prefix", () => {
  for (const cols of [1, 3, 7]) {
    for (const i of [0, 5000, 19999]) {
      const range = windowRange(20000, cols, 68, 720, Math.floor(i / cols) * 68);
      assert.ok(range.start <= i && range.end > i);
      assert.ok(range.end - range.start <= 18 * cols);
      assert.equal(range.before + range.after + Math.ceil((range.end - range.start) / cols) * 68, Math.ceil(20000 / cols) * 68);
    }
  }
});
test("pending patches merge and persist in order", async () => {
  let actual = DEFAULT_OPTIONS, view = actual;
  const writes = [];
  const queue = new SettingsQueue(actual, async patch => {
    writes.push(patch); await setImmediate(); return actual = { ...actual, ...patch };
  }, next => view = next, assert.fail);
  queue.push({ seekSeconds: 2 });
  queue.push({ holdDoubleSpeed: false });
  queue.push({ seekSeconds: view.seekSeconds + .5 });
  assert.equal(view.seekSeconds, 2.5);
  assert.equal(writes.length, 1);
  for (let i = 0; i < 4; ++i) await setImmediate();
  assert.deepEqual(view, actual);
  assert.equal(actual.holdDoubleSpeed, false);
  assert.equal(actual.seekSeconds, 2.5);
});
test("save rejection rolls back without losing a later patch", async () => {
  let view = DEFAULT_OPTIONS, failed = 0;
  const queue = new SettingsQueue(view, async patch => {
    if (patch.seekSeconds) throw Error("disk");
    return { ...DEFAULT_OPTIONS, ...patch };
  }, next => view = next, () => failed++);
  queue.push({ seekSeconds: 3 });
  queue.push({ showPreviewControls: true });
  await setImmediate();
  assert.equal(failed, 1);
  assert.equal(view.seekSeconds, DEFAULT_OPTIONS.seekSeconds);
  assert.equal(view.showPreviewControls, true);
});
test("windowRange handles empty list and out-of-bounds scroll", () => {
  const empty = windowRange(0, 4, 68, 720, 0);
  assert.deepEqual(empty, { start: 0, end: 0, before: 0, after: 0 });
  const negative = windowRange(100, 4, 68, 720, -500);
  assert.equal(negative.start, 0);
  assert.ok(negative.end > 0);
  const overscroll = windowRange(10, 5, 68, 720, 99999);
  assert.equal(overscroll.end, 10);
  assert.ok(overscroll.start <= overscroll.end);
});
test("SettingsQueue same-key failure rolls back cleanly", async () => {
  let view = DEFAULT_OPTIONS, failed = 0;
  const queue = new SettingsQueue(view, async () => {
    throw Error("denied");
  }, next => view = next, () => failed++);
  queue.push({ seekSeconds: 5 });
  assert.equal(view.seekSeconds, 5);
  await setImmediate();
  assert.equal(failed, 1);
  assert.equal(view.seekSeconds, DEFAULT_OPTIONS.seekSeconds);
});
