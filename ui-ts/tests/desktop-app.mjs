// Optional Windows Release benchmark. Only connect to our own hidden test
// process, with a unique profile and loopback port chosen by WebView2.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const { chromium } = createRequire(import.meta.url)(process.env.PW_CORE || "playwright-core");
const artifacts = resolve(import.meta.dirname, "../../artifacts");
const exe = realpathSync(process.argv[2] || join(artifacts, "tauri-app/PotPlayerNext.exe"));
assert.equal(basename(exe), "PotPlayerNext.exe");
export const hash = name => createHash("sha256").update(readFileSync(name)).digest("hex");

export async function testDesktop(fixtures, run, { launch, ready = ".drop-target" } = {}) {
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, "desktop-bench-"));
  let child, browser;
  try {
    const hashes = fixtures(temp);
    const profile = join(temp, "app-data");
    child = spawn(exe, launch ? ["--", launch(temp)] : [], {
      windowsHide: true, stdio: "ignore",
      env: { ...process.env, TEMP: temp, TMP: temp, LOCALAPPDATA: temp, WEBVIEW2_USER_DATA_FOLDER: profile,
        PPN_SMOKE_MEDIA: "any",
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --disable-background-networking --mute-audio" },
    });
    const file = join(profile, "EBWebView", "DevToolsActivePort");
    for (let i = 0; !existsSync(file) && i < 300; i++) {
      assert.equal(child.exitCode, null, "Test application exited");
      await delay(50);
    }
    const [port, endpoint] = readFileSync(file, "utf8").trim().split(/\r?\n/);
    assert.match(port, /^\d+$/);
    assert.match(endpoint, /^\/devtools\/browser\/[\w-]+$/);
    browser = await chromium.connectOverCDP("ws://127.0.0.1:" + port + endpoint, { timeout: 10000 });
    let page;
    for (let i = 0; i < 300; i++) {
      page = browser.contexts()[0]?.pages().find(p => /^https?:\/\/tauri\.localhost\//.test(p.url()));
      if (page) break;
      await delay(50);
    }
    assert(page, "Missing test webview");
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.waitForSelector(ready, { state: "attached" });
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio }));
    assert(viewport.width >= 900, "Use a desktop large enough for the side preview");
    const metrics = await run({ page, browser, pid: child.pid, temp });
    assert.deepEqual(errors, []);
    if (process.argv[3]) {
      const report = { version: browser.version(), viewport, exeSha256: hash(exe), ...hashes, ...metrics };
      writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + "\n");
    }
    await page.evaluate(() => { void window.__TAURI_INTERNALS__.invoke("close_viewer"); }).catch(() => {});
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (child) {
      for (let i = 0; i < 50 && child.exitCode === null; i++) await delay(50);
      if (child.exitCode === null) child.kill();
    }
    const created = realpathSync(temp);
    assert.equal(dirname(created), realpathSync(artifacts));
    assert.match(basename(created), /^desktop-bench-[\w-]+$/);
    rmSync(created, { recursive: true, maxRetries: 8, retryDelay: 200 });
  }
}
