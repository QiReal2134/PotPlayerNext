import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, testDesktop } from "./desktop-app.mjs";

const rounds = Number(process.env.PPN_ROUNDS || 20);
const video = process.env.PPN_BENCH_VIDEO === "1";
assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 30);
const folder = (temp, n) => join(temp, "样本 & " + n + " %1");

function fixtures(temp) {
  assert(process.env.PPN_FFMPEG, "Set PPN_FFMPEG to the path of a local FFmpeg executable");
  for (const n of [1000, 20001]) {
    mkdirSync(folder(temp, n));
    for (let i = 0; i < n; i++) {
      writeFileSync(join(folder(temp, n), "录音-" + String(i).padStart(5, "0") + ".wav"), "");
    }
  }
  const jpeg = join(temp, "12MP.jpg");
  execFileSync(process.env.PPN_FFMPEG, ["-v", "error", "-nostdin", "-f", "lavfi",
    "-i", "testsrc2=size=4000x3000:rate=1", "-threads", "2", "-q:v", "2", "-frames:v", "1", "-n", jpeg],
    { windowsHide: true });
  mkdirSync(folder(temp, 100));
  for (let i = 0; i < 100; i++) {
    copyFileSync(jpeg, join(folder(temp, 100), "风景-" + String(i).padStart(5, "0") + ".jpg"));
  }
  const files = { imageSha256: hash(jpeg) };
  if (video) {
    const clips = [
      ["remux", "640x360", "30", "10", "libx264", "-preset", "ultrafast"],
      ["transcode", "160x128", "25", "1", "mpeg2video"],
    ];
    for (const [key, size, rate, seconds, codec, ...options] of clips) {
      const path = join(temp, key + ".mp4");
      execFileSync(process.env.PPN_FFMPEG, ["-v", "error", "-nostdin", "-f", "lavfi",
        "-i", "testsrc2=size=" + size + ":rate=" + rate, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
        "-t", seconds, "-threads", "2", "-c:v", codec, ...options, "-c:a", "aac", "-n", path], { windowsHide: true });
      files[key + "Sha256"] = hash(path);
    }
  }
  return files;
}

async function measure({ small, large, photos, rounds }) {
  const { invoke } = window.__TAURI_INTERNALS__;
  const q = selector => document.querySelector(selector);
  const pane = q("#media-pane");
  const results = {};
  function log(key, start, size) {
    const sample = results[key] ??= { times: [], sizes: [] };
    sample.times.push(performance.now() - start);
    if (size !== undefined) sample.sizes.push(size);
  }
  const until = condition => new Promise((done, fail) => {
    const observer = new MutationObserver(() => {
      if (!condition()) return;
      observer.disconnect();
      clearTimeout(timer);
      done();
    });
    const timer = setTimeout(() => { observer.disconnect(); fail(Error("Missing library update")); }, 10000);
    observer.observe(q("#app"), { childList: true, subtree: true, attributes: true });
  });
  for (const [n, folder] of [[1000, small], [20001, large]]) {
    for (let i = 0; i <= rounds; i++) {
      const start = performance.now();
      const value = await invoke("scan_directory", { folder });
      if (i) log("scan" + n, start);
      if (value.items.length !== Math.min(n, 20000) || value.truncated !== (n > 20000)) throw Error("Scan mismatch");
      if (i === 1) results["scan" + n].sizes.push(new TextEncoder().encode(JSON.stringify(value)).length);
    }
  }

  const catalog = await invoke("scan_directory", { folder: photos });
  // Support the previous IPC shape for before/after comparisons.
  const legacy = !("prefix" in catalog);
  for (const key of ["thumbnail", "cached", "inspector"]) {
    const size = key === "inspector" ? "inspector" : "thumbnail";
    for (let i = key === "cached" ? -1 : 0; i < rounds; i++) {
      const index = key === "cached" ? 0 : i + (key === "thumbnail" ? 2 : 45);
      const path = photos + "\\风景-" + String(index).padStart(5, "0") + ".jpg";
      const start = performance.now();
      const raw = await invoke("decode_image", legacy ? { path, thumbnail: size === "thumbnail" } : { path, size });
      if (i >= 0) log(key, start, raw.byteLength);
      const header = new DataView(raw);
      if (header.getUint32(0, true) !== 4000 || header.getUint32(4, true) !== 3000) throw Error("Wrong dimensions");
    }
  }

  async function open(folder, n) {
    const title = folder.split("\\").pop();
    const ready = until(() => q("#header-title").textContent === title &&
      q(".selected")?.getAttribute("aria-setsize") === String(Math.min(n, 20000)));
    const start = performance.now();
    q("#btn-path").click();
    q("#input-path").value = folder;
    q("#input-path").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await ready;
    if (n !== 100) log("open" + n, start, pane.querySelectorAll("[role=option]").length);
  }
  for (let i = 0; i < rounds; i++) {
    await open(small, 1000);
    await open(large, 20001);
  }
  if (!q("#notice-text").textContent.includes("20,000")) throw Error("Missing truncation notice");
  const field = q("#input-search");
  for (let i = 0; i < rounds; i++) {
    const query = String(10000 + i * 101);
    const ready = until(() => q(".selected .row-name")?.textContent === "录音-" + query + ".wav");
    const start = performance.now();
    field.value = query;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await ready;
    log("search", start);
  }
  await open(photos, 100);
  return results;
}

async function measurePreviews(rounds) {
  const pane = document.querySelector("#media-pane");
  const firstPreview = { times: [] };
  const finalPreview = { times: [], sizes: [] };
  const decodedPreview = { times: [], sizes: [] };
  for (let i = 1; i <= rounds; i++) {
    const start = performance.now();
    await new Promise((done, fail) => {
      function onLoad(event) {
        const img = event.target;
        if (!img.matches(".inspect-stage img") || !img.naturalWidth) return;
        if (firstPreview.times.length < i) firstPreview.times.push(performance.now() - start);
        if (img.matches(".inspect-thumb")) return;
        document.removeEventListener("load", onLoad, true);
        finalPreview.times.push(performance.now() - start);
        finalPreview.sizes.push(img.naturalWidth);
        img.decode().then(() => {
          clearTimeout(timer);
          decodedPreview.times.push(performance.now() - start);
          decodedPreview.sizes.push(img.naturalWidth);
          done();
        }, fail);
      }
      const timer = setTimeout(() => fail(Error("Inspector timeout on image " + i)), 5000);
      document.addEventListener("load", onLoad, true);
      pane.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      if (document.querySelector(".selected").dataset.idx !== String(i)) fail(Error("Selection lost"));
    });
  }
  return { firstPreview, finalPreview, decodedPreview };
}

async function measureConversion({ temp, rounds }) {
  const { invoke } = window.__TAURI_INTERNALS__;
  const results = {};
  let id = 0;
  for (const key of ["remux", "transcode"]) {
    const path = temp + "\\" + key + ".mp4";
    await invoke("probe_media_file", { path });
    const times = [];
    for (let i = 0; i <= rounds; i++) {
      const start = performance.now();
      const output = await invoke("prepare_video", { path, id: ++id, transcode: key === "transcode" });
      if (i) times.push(performance.now() - start);
      await invoke("release_video", { id });
      if (!output.endsWith(".mp4")) throw Error("Unexpected conversion output");
    }
    results[key] = { times };
  }
  return results;
}

await testDesktop(fixtures, async ({ page, temp }) => {
  const results = await page.evaluate(measure, {
    small: folder(temp, 1000), large: folder(temp, 20001), photos: folder(temp, 100), rounds,
  });
  await page.waitForFunction(() => document.querySelector(".inspect-stage img:not(.inspect-thumb)")?.naturalWidth &&
    [...document.querySelectorAll(".row-thumb img")].every(img => img.naturalWidth));
  Object.assign(results, await page.evaluate(measurePreviews, rounds));
  if (video) {
    Object.assign(results, await page.evaluate(measureConversion, { temp, rounds }));
    assert.deepEqual(readdirSync(temp).filter(file => /^ppn-.*\.mp4$/i.test(file)), []);
  }
  const summary = {};
  for (const [key, { times, sizes }] of Object.entries(results)) {
    assert.equal(times.length, rounds);
    const sorted = times.toSorted((a, b) => a - b);
    const percentile = p => +sorted[Math.ceil(p * rounds) - 1].toFixed(2);
    summary[key] = { p50: percentile(.5), p95: percentile(.95), sizeOrRows: sizes?.[0] };
  }
  console.table(summary);
  return { rounds, summary, results };
});
