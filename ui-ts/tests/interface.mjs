// Production UI, isolated browser profile and synthetic media. See docs/VALIDATION.md.
import assert from "node:assert/strict";
import { once } from "node:events";
import { testBrowser } from "./browser.mjs";

const touch = process.env.PPN_TOUCH === "1";

await testBrowser(async page => {
  page.setDefaultTimeout(10000);
  const $ = selector => page.locator(selector).first();
  const key = value => page.keyboard.press(value);
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  const checkLayout = async () => {
    const overflow = await page.evaluate(() => {
      const selectors = [".main", ".header-actions", ".home-actions", ".toolbar", ".empty-state", ".footer",
        ".setting-row", ".drawer[open]", ".chip", ".media-row", ".grid-card", ".inspect-caption",
        ".viewer-bar", ".viewer-transport", ".audio-track"];
      const issues = [...document.querySelectorAll(selectors.join(","))].filter(el =>
        el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className);
      if (matchMedia("(pointer: coarse)").matches) {
        const controls = [".icon-btn", ".viewer-ui button", ".live-bar button", ".chip", ".btn", ".layout-select",
          ".nav-item", ".filter-tabs button", ".filter-select", ".field", ".viewer-controls input"];
        for (const el of document.querySelectorAll(controls.join(","))) {
          const { width, height } = el.getBoundingClientRect();
          if (width && (height < 44 || width < 44)) issues.push([el.className, width, height]);
        }
      }
      return issues;
    });
    assert.deepEqual(overflow, [], JSON.stringify({ size: page.viewportSize(), overflow }));
  };
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), touch);
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, colorScheme);
    const weakest = await page.evaluate(() => {
      const theme = getComputedStyle(document.documentElement);
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      function luminance(token) {
        ctx.fillStyle = theme.getPropertyValue("--" + token);
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, byte => {
          const c = byte / 255;
          return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
        });
        return .2126 * r + .7152 * g + .0722 * b;
      }
      const pairs = [["accent-ink", "accent"]];
      for (const ink of ["ink", "ink-secondary", "ink-muted", "accent"]) {
        for (const bg of ["canvas", "sidebar", "surface-hover", "surface-selected", "badge-bg"]) pairs.push([ink, bg]);
      }
      return pairs.map(([ink, bg]) => {
        const a = luminance(ink), b = luminance(bg);
        return { ink, bg, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
      }).sort((a, b) => a.ratio - b.ratio)[0];
    });
    assert(weakest.ratio >= 4.5, JSON.stringify({ colorScheme, weakest }));
    console.log(colorScheme, "minimum text contrast", weakest.ratio.toFixed(2), weakest.ink, weakest.bg);
  }
  const sizes = [320, 375, 414, 420, 680, 681, 768, 800, 801, 900, 1120, 1440];
  for (const width of sizes) {
    await resize(width, 360);
    await checkLayout();
  }
  await $("#btn-settings").click();
  await $("#sw-tex").click();
  for (const width of [320, 420, 1120]) {
    await resize(width, 360);
    await checkLayout();
  }
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  for (const state of ["true", "false"]) {
    const visible = await $(`.switch[aria-checked="${state}"]`).evaluate(el =>
      getComputedStyle(el, "::after").backgroundColor !== getComputedStyle(el).backgroundColor);
    assert(visible, "Indistinguishable switch in forced colors");
  }
  await page.emulateMedia({ forcedColors: "none", reducedMotion: "no-preference" });
  await key("Escape");
  await resize(1120, 740);
  const workerLoaded = page.waitForEvent("worker");
  const first = await page.evaluate(() => {
    const names = ["照片-B.wav", "甲.wav", "照片-a.wav", "RÉSUMÉ.WAV", "第 1 首.wav"];
    const unique = names.map(name => new File([], name));
    const many = Array.from({ length: 5000 }, (_, i) => unique[i % unique.length]);
    window.dropAudio = files => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { files } });
      document.querySelector("#app").dispatchEvent(event);
    };
    window.importMany = () => window.dropAudio(many);
    window.importMany();
    return names.sort(new Intl.Collator("zh-CN").compare)[0];
  });
  const sorter = await workerLoaded;
  await $(".selected[aria-setsize='5000']").waitFor();
  assert.equal(await $(".selected .row-name").textContent(), first);
  await $("#input-search").fill("résumé");
  assert.equal(await $(".selected").getAttribute("aria-setsize"), "1000");
  await page.evaluate(() => {
    window.dropAudio([new File([], "单次选择.wav")]);
    window.importMany();
  });
  await $(".selected[aria-setsize='5000']").waitFor();
  assert.equal(await $(".selected .row-name").textContent(), first);
  assert.equal(page.workers().length, 1);
  assert.equal(page.workers()[0], sorter, "Repeated imports should reuse the idle worker");
  const cancelled = once(sorter, "close", { signal: AbortSignal.timeout(10000) });
  await page.evaluate(() => {
    window.importMany();
    window.dropAudio([new File([], "后来选择.wav")]);
  });
  await cancelled;
  await resize(900, 540);
  assert.equal(await $(".selected .row-name").textContent(), "后来选择.wav");
  assert.equal(await $("#media-pane").getAttribute("aria-busy"), "false");
  await page.evaluate(() => {
    const saved = window.Worker;
    window.Worker = class { constructor() { throw new Error("Workers blocked"); } };
    try { window.importMany(); } finally { window.Worker = saved; }
  });
  assert.equal(await $(".selected").getAttribute("aria-setsize"), "5000");
  assert.equal(await $(".selected .row-name").textContent(), first);
  await resize(1120, 740);
  await page.evaluate(() => {
    const data = new DataTransfer();
    for (let i = 0; i < 610; i++) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + (640 + i) + '" height="480"/>';
      const name = String(i).padStart(3, "0") + " 夏天的影像 & 长文件名测试 #1.svg";
      data.items.add(new File([svg], name, { type: "image/svg+xml" }));
    }
    document.querySelector("#app").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true }));
  });
  const selected = () => $(".selected").getAttribute("data-idx");
  await page.waitForFunction(() => document.querySelector(".inspect-stage img")?.naturalWidth === 640);
  await $(".selected").evaluate(el => { window.firstRow = el; });
  await $("#input-search").fill("  000 ");
  assert.equal(await page.evaluate(() => document.querySelector(".selected") === window.firstRow), true);
  assert.equal(await $(".selected").getAttribute("aria-setsize"), "1");
  await $("#input-search").evaluate(el => {
    el.value = "xia";
    el.dispatchEvent(new InputEvent("input", { isComposing: true }));
  });
  assert.equal(await selected(), "0");
  await $("#input-search").evaluate(el => {
    el.value = "夏天";
    el.dispatchEvent(new CompositionEvent("compositionend"));
  });
  assert.equal(await $(".selected").getAttribute("aria-setsize"), "610");
  await $("#input-search").fill("不存在的文件名");
  await $("#reset-filter").click();
  for (const style of ["compact", "workbench", "cinema", "standard"]) {
    await $("#btn-style").selectOption(style);
    await $("#media-pane").focus();
    for (const width of sizes) {
      await resize(width, 510);
      await checkLayout();
    }
    // The same file moves between two indices. Reuse its row and update the
    // active descendant and position rather than recreating the thumbnail.
    await $("#media-5").evaluate(row => { window.chosenRow = row; row.click(); });
    for (const [query, index, count] of [["005", 0, 1], ["", 5, 610]]) {
      await $("#input-search").fill(query);
      assert.deepEqual(await $(".selected").evaluate(row => [
        row === window.chosenRow, row.id, row.ariaPosInSet, row.ariaSetSize,
        document.querySelector("#media-pane").getAttribute("aria-activedescendant"),
      ]), [true, "media-" + index, String(index + 1), String(count), "media-" + index]);
    }
    await $("#media-pane").focus();
    await key("End");
    assert.equal(await selected(), "609");
    await key("ArrowLeft");
    assert.equal(await selected(), "608");
    assert.equal(await $("#media-pane").getAttribute("aria-activedescendant"), "media-608");
    await key("Home");
    assert.equal(await selected(), "0");
    await key("PageDown");
    assert(Number(await selected()) > 0);
    await key("PageUp");
    assert.equal(await selected(), "0");
    await $("#media-pane").evaluate(el => { el.scrollTop = el.scrollHeight; });
    await $("#media-609").waitFor();
    assert.equal(await $("#media-pane").getAttribute("aria-activedescendant"), null);
    assert(await page.locator("[role=option]").count() < 100);
    const columns = style === "cinema"
      ? await $(".media-grid").evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length)
      : 1;
    await key("ArrowDown");
    assert.equal(await selected(), String(columns));
    await key("Home");
  }
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.evaluate(() => {
    for (let i = 0; i < 25; i++) document.querySelector("#media-pane").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => document.querySelector(".inspect-stage img")?.naturalWidth === 665);
  await key("Space");
  await key("PageDown");
  await page.waitForFunction(() => document.querySelector(".preview-media")?.naturalWidth === 666);
  await key("Escape");
  assert.equal(await selected(), "26");
  assert(await $("#media-pane").evaluate(el => document.activeElement === el));
  if (process.env.PPN_VIDEO_FIXTURE) {
    await $("input[type=file]:not([webkitdirectory])").setInputFiles(process.env.PPN_VIDEO_FIXTURE);
    await page.waitForFunction(() => document.querySelector(".preview-stage video")?.currentTime > 0);
    await key("Space");
    const video = $(".preview-stage video");
    assert(await video.evaluate(el => el.paused && el.duration > 1));
    await $(".viewer-seek").evaluate(slider => {
      for (const n of [8000, 1000, 3500]) {
        slider.value = String(n);
        slider.dispatchEvent(new Event("input"));
      }
      slider.dispatchEvent(new Event("change"));
    });
    assert(await video.evaluate(el => Math.abs(el.currentTime / el.duration - .35) < .01));
    await key("m");
    assert(await video.evaluate(el => el.muted));
    await key("Space");
    await page.keyboard.down("d");
    await page.waitForFunction(() => document.querySelector(".preview-stage video").playbackRate === 2);
    await page.keyboard.up("d");
    assert.equal(await video.evaluate(el => el.playbackRate), 1);
    await key("Space");
    for (const width of [320, 420, 768, 1120]) {
      await resize(width, 360);
      await checkLayout();
      assert.equal(await page.locator(".inspect-stage video").count(), 0);
    }
    await key("Escape");
    assert.equal(await page.locator(".preview-stage video").count(), 0);
    await page.waitForFunction(() => document.querySelector(".inspect-stage video")?.videoWidth > 0);
    await page.waitForSelector(".row-thumb canvas");
    assert.equal(await $(".row-thumb canvas").evaluate(el => Math.max(el.width, el.height) <= 320), true);
    await resize(1120, 740);
    await $("#btn-style").selectOption("cinema");
    await page.waitForSelector(".grid-thumb canvas");
    assert.equal(await page.locator("#media-pane video").count(), 0);
    assert(await $(".duration").textContent());
    await $("#btn-style").selectOption("compact");
    assert(await $(".duration").evaluate(tag => {
      tag.textContent = "12:34:56";
      return tag.getBoundingClientRect().left >= tag.parentElement.getBoundingClientRect().left;
    }));
  }
  // A duration label or a correctly sized canvas alone doesn't guarantee
  // there's an actual video frame. Generate a known green frame locally.
  await resize(1120, 740);
  await $("#btn-style").selectOption("cinema");
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 72;
    const ctx = canvas.getContext("2d");
    const stream = canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
    const clip = new Promise((resolve, reject) => {
      recorder.ondataavailable = e => resolve(e.data);
      recorder.onerror = reject;
    });
    recorder.start();
    for (let i = 0; i < 12; i++) {
      ctx.fillStyle = i % 2 ? "#20de70" : "#23db72";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await new Promise(done => setTimeout(done, 32));
    }
    recorder.stop();
    const blob = await clip;
    stream.getTracks().forEach(t => t.stop());
    const data = new DataTransfer();
    for (let i = 0; i < 100; i++) {
      data.items.add(new File([blob], String(i).padStart(2, "0") + ".webm", { type: blob.type }));
    }
    document.querySelector("#app").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true }));
  });
  const expectGreen = async index => {
    const frame = $("#media-" + index + " canvas");
    await frame.waitFor();
    const [r, g, b] = await frame.evaluate(el =>
      [...el.getContext("2d").getImageData(el.width >> 1, el.height >> 1, 1, 1).data]);
    assert(g > 170 && r < 90 && b < 150, "Unexpected video poster " + [r, g, b]);
  };
  await expectGreen(0);
  await $("#media-pane").focus();
  await key("End");
  await expectGreen(99);
  await key("Home");
  await expectGreen(0);
  await $("#btn-style").selectOption("compact");
  await expectGreen(0);
  assert.equal(await page.locator("#media-pane video").count(), 0);
  console.log("PASS: layout, background sorting, replacement, selection, IME, virtualization, inspector, preview, video posters" +
    (process.env.PPN_VIDEO_FIXTURE ? ", playback and scrubbing" : ""));
}, touch ? { hasTouch: true, deviceScaleFactor: 1.25 } : {});
