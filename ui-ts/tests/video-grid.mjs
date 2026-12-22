// Optional Windows memory check. A fresh app instance avoids carrying over
// the JPEG or conversion caches from the latency benchmark.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { hash, testDesktop } from "./desktop-app.mjs";

function fixtures(temp) {
  assert(process.env.PPN_FFMPEG, "Set PPN_FFMPEG to the path of a local FFmpeg executable");
  const folder = join(temp, "视频");
  mkdirSync(folder);
  const path = join(folder, "100.mp4");
  execFileSync(process.env.PPN_FFMPEG, ["-v", "error", "-nostdin", "-f", "lavfi",
    "-i", "testsrc2=size=640x480:rate=30", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
    "-t", "3", "-threads", "2", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-n", path],
    { windowsHide: true });
  for (let i = 1; i < 100; i++) copyFileSync(path, join(folder, String(i).padStart(3, "0") + ".mp4"));
  return { clipSha256: hash(path) };
}

async function memory(session, pid) {
  // Only include our process and the children reported by this WebView.
  // A short-lived utility process may exit between enumeration and sampling.
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  const ids = [...new Set([pid, ...processInfo.map(p => p.id)])].filter(n => Number.isSafeInteger(n) && n > 0);
  const command = "$p = @(Get-Process -Id " + ids.join(",") +
    " -ErrorAction SilentlyContinue | Select-Object Id,PrivateMemorySize64); ConvertTo-Json -InputObject $p -Compress";
  const processes = JSON.parse(execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", command],
    { windowsHide: true, encoding: "utf8" }));
  assert(processes.length > 1 && processes.some(p => p.Id === pid), "Missing host or WebView");
  const bytes = processes.reduce((sum, p) => sum + p.PrivateMemorySize64, 0);
  return { processes: processes.length, privateMiB: +(bytes / 1048576).toFixed(1) };
}

function covers() {
  const pane = document.querySelector("#media-pane");
  const bounds = pane.getBoundingClientRect();
  const visible = [...pane.querySelectorAll(".row-thumb, .grid-thumb")].filter(slot => {
    const rect = slot.getBoundingClientRect();
    return rect.top < bounds.bottom && rect.bottom > bounds.top;
  });
  const ready = visible.filter(slot => slot.querySelector("canvas") || slot.querySelector("video")?.readyState >= 2);
  return {
    visible: visible.length, ready: ready.length, canvases: pane.querySelectorAll("canvas").length,
    videosWithSource: pane.querySelectorAll("video[src]").length, scrollTop: Math.round(pane.scrollTop),
  };
}

await testDesktop(fixtures, async ({ page, browser, pid, temp }) => {
  const session = await browser.newBrowserCDPSession();
  // A mounted home screen can precede the first paint. Let the same startup
  // work complete on both builds before comparing their video resources.
  await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0);
  await delay(2000);
  const samples = {};
  const sample = async (stage, ms) => {
    await delay(ms);
    const state = await page.evaluate(covers);
    assert(state.visible > 0 && state.ready === state.visible, "Missing visible thumbnails at " + stage);
    samples[stage] = { ...state, ...await memory(session, pid) };
  };
  await page.evaluate(folder => {
    document.querySelector("#btn-path").click();
    const field = document.querySelector("#input-path");
    field.value = folder;
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  }, join(temp, "视频"));
  await page.waitForSelector('.media-row[aria-setsize="100"]');
  await sample("list", 3000);
  await page.selectOption("#btn-style", "cinema");
  await page.waitForSelector('.grid-card[aria-setsize="100"]');
  await sample("grid", 4000);
  for (let i = 0; i < 6; i++) {
    await page.locator("#media-pane").evaluate(el => { el.scrollTop += el.clientHeight; });
    await delay(1000);
  }
  await sample("scrolled", 3000);
  assert(samples.scrolled.scrollTop > samples.grid.scrollTop);
  await sample("idle", 60000);
  console.table(samples);
  return { samples };
});
