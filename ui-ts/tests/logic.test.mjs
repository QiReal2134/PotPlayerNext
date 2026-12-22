import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { effectiveStyle, itemIndex, SettingsQueue, useOriginalJpeg, windowRange } from "../src/logic.ts";
import { DEFAULT_OPTIONS } from "../src/types.ts";
import { mediaAccept, mediaKind } from "../src/formats.ts";
import formats from "../../formats/media-formats.json" with { type: "json" };

test("browser picker and import cover every catalog group exactly once", () => {
  const accepted = new Set(mediaAccept.split(","));
  for (const [group, kind] of [[formats.images, "image"], [formats.platformImages, "image"],
                              [formats.videos, "video"], [formats.audios, "audio"]]) {
    for (const ext of group) {
      assert.ok(accepted.delete(ext), ext);
      assert.equal(mediaKind("文件" + ext.toUpperCase()), kind, ext);
    }
  }
  assert.equal(accepted.size, 0);
  for (const name of [".aac", "hidden.mp3.exe", "track.wav ", "invalid.dvr--ms", "a.mр3"]) {
    assert.equal(mediaKind(name), undefined);
  }
});

test("audio/video extension counts exceed the published PotPlayer baselines", () => {
  // ExeAtlas, PotPlayer 26.10.21.0: 110 file types including subtitles and playlists.
  assert.ok(new Set([...formats.videos, ...formats.audios]).size > 110);
  // gHacks 2020-12-26, published extension list (not decoder capabilities); see docs/FORMATS.md.
  assert.ok(new Set(formats.videos).size > 53);
  assert.ok(new Set(formats.audios).size > 29);
  for (const name of ["music.MP3", "track.MKA", "sound.AIFF", "voice.OPUS", "mix.W64", "album.M4B"]) {
    assert.equal(mediaKind(name), "audio");
  }
  for (const name of ["broadcast.DVR-MS", "movie.MKV", "take.MXF", "capture.NUT"]) {
    assert.equal(mediaKind(name), "video");
  }
});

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
  const lazy = { path: "same.jpg", file: new File([], "same.jpg") };
  assert.equal(itemIndex([lazy], { ...lazy }), -1);
});
test("an original JPEG preview requires measured, bounded dimensions and file size", () => {
  const item = { name: "街景.JPEG", bytes: 8 << 20 };
  assert(useOriginalJpeg(item, 4000, 4000));
  assert(useOriginalJpeg({ ...item, name: "旋转.jfif" }, 3024, 4032));
  assert(!useOriginalJpeg(item, 0, 3000));
  assert(!useOriginalJpeg(item, 4001, 4000));
  assert(!useOriginalJpeg(item, 12000, 400));
  assert(!useOriginalJpeg({ ...item, bytes: item.bytes + 1 }, 640, 480));
  assert(!useOriginalJpeg({ ...item, name: "1.jpg.webp" }, 640, 480));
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
