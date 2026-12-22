// Optional end-to-end measurements for a production build. No server or network.
// Run with node tests/performance.mjs [dist] [results.json] from ui-ts.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { testBrowser } from "./browser.mjs";

const rounds = Number(process.env.PPN_ROUNDS || 5);
assert(Number.isInteger(rounds) && rounds > 0);
await testBrowser(async (page, engine) => {
  const samples = {};
  for (let round = 0; round < rounds; round++) {
    const result = await page.evaluate(async () => {
      const q = selector => document.querySelector(selector);
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const now = () => performance.now();
      const timings = {};
      const log = (key, value) => (timings[key] ??= []).push(value);
      const pane = q("#media-pane");
      const input = q("#input-search");
      const key = key => pane.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      const until = check => new Promise((done, fail) => {
        const observer = new MutationObserver(checkNow);
        const timeout = setTimeout(() => {
          observer.disconnect();
          fail(new Error("No UI update for " + check.toString()));
        }, 5000);
        function checkNow() {
          if (!check()) return;
          observer.disconnect();
          clearTimeout(timeout);
          done();
        }
        observer.observe(q(".workspace"), { childList: true, subtree: true, attributes: true });
        checkNow();
      });
      // Real File objects. Fixture construction, file chooser and disk access are excluded.
      const drop = async (files, expected) => {
        const event = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: { files } });
        // A burst of synthetic File constructors leaves asynchronous Blob
        // registrations in Edge. Let the fixture settle before timing either build.
        if (files.length >= 1000) await new Promise(done => setTimeout(done, 350));
        await frame();
        const start = now();
        let previous = start, longestGap = 0, tick;
        const sampleFrame = () => {
          const time = now();
          longestGap = Math.max(longestGap, time - previous);
          previous = time;
          tick = requestAnimationFrame(sampleFrame);
        };
        tick = requestAnimationFrame(sampleFrame);
        q("#app").dispatchEvent(event);
        log("dropHandler" + files.length + "Ms", now() - start);
        await until(() => q(".selected .row-name")?.textContent === expected);
        log("import" + files.length + "Ms", now() - start);
        await frame();
        cancelAnimationFrame(tick);
        log("maxFrameGap" + files.length + "Ms", longestGap);
      };
      const created = new Set();
      const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
      URL.createObjectURL = file => {
        const url = create(file);
        created.add(url);
        return url;
      };
      URL.revokeObjectURL = url => { created.delete(url); revoke(url); };
      try {
        const audio = Array.from({ length: 20000 }, (_, i) =>
          new File([], "曲目" + String((i * 17431) % 20000).padStart(5, "0") + ".wav"));
        await drop(audio, "曲目00000.wav");
        log("audioObjectUrls", created.size);
        if (q(".selected").ariaSetSize !== "20000") throw Error("Incorrect library size");
        const search = async (query, first) => {
          await frame();
          const start = now();
          input.value = query;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          await until(() => q('[data-idx="0"] .row-name')?.textContent === first &&
            (query || q(".selected")?.ariaSetSize === "20000"));
          log("searchDomMs", now() - start);
          await frame();
          log("searchNextFrameMs", now() - start);
        };
        for (let i = 1; i <= 10; i++) {
          const n = String(10000 + i * 337);
          await search(n, "曲目" + n + ".wav");
          await search("0000", "曲目00000.wav");
        }
        await search("", "曲目00000.wav");
        for (let i = 1; i <= 40; i++) {
          await frame();
          const start = now();
          key("ArrowDown");
          if (q(".selected")?.dataset.idx !== String(i)) throw Error("Selection lost");
          log("arrowHandlerMs", now() - start);
        }
        pane.scrollTop = pane.scrollHeight;
        await until(() => q('[data-idx="19999"]'));
        log("mountedAtEnd", pane.querySelectorAll('[role="option"]').length);
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="teal"/></svg>';
        const images = Array.from({ length: 1000 }, (_, i) =>
          new File([svg], String(i).padStart(4, "0") + ".svg", { type: "image/svg+xml" }));
        await drop(images, "0000.svg");
        log("imageObjectUrls", created.size);
        for (let i = 1; i <= 12; i++) {
          await frame();
          const start = now();
          key("ArrowDown");
          const name = images[i].name;
          await until(() => q(".inspect-caption .row-name")?.textContent === name && q(".inspect-stage img")?.src);
          const img = q(".inspect-stage img");
          if (!img.complete) await new Promise((done, fail) => { img.onload = done; img.onerror = fail; });
          if (img.naturalWidth !== 640 || q(".selected .row-name").textContent !== name) throw Error("Unexpected preview");
          log("inspectLoadedMs", now() - start);
        }
        for (let i = 0; i < 20; i++) {
          await frame();
          const start = now();
          key(" ");
          const img = q(".preview-backdrop.open img.preview-media");
          if (!img) throw Error("Missing preview");
          if (!img.complete) await new Promise((done, fail) => { img.onload = done; img.onerror = fail; });
          if (!img.naturalWidth) throw Error("Empty preview");
          log("quickLoadedMs", now() - start);
          key("Escape");
          if (q(".preview-backdrop.open")) throw Error("Preview did not close");
        }
        await drop([new File([], "最后.wav")], "最后.wav");
        log("remainingObjectUrls", created.size);
        return timings;
      } finally {
        URL.createObjectURL = create;
        URL.revokeObjectURL = revoke;
      }
    });
    for (const [key, values] of Object.entries(result)) (samples[key] ??= []).push(...values);
  }
  const summary = {};
  for (const [key, values] of Object.entries(samples)) {
    const sorted = values.slice().sort((a, b) => a - b);
    const percentile = p => +sorted[Math.ceil(p * values.length) - 1].toFixed(2);
    summary[key] = { n: values.length, p50: percentile(.5), p95: percentile(.95) };
  }
  console.table(summary);
  if (process.argv[3]) await writeFile(process.argv[3],
    JSON.stringify({ engine, rounds, summary, samples }, null, 2) + "\n");
});
