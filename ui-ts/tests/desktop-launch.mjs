import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testDesktop } from "./desktop-app.mjs";

const launch = temp => join(temp, "直开目录 & #1");
const fixtures = temp => {
  mkdirSync(launch(temp));
  writeFileSync(join(launch(temp), "录音.wav"), "");
};

await testDesktop(fixtures, async ({ page }) => {
  assert.equal(await page.locator(".selected .row-name").textContent(), "录音.wav");
  assert.equal(await page.locator(".drop-target").count(), 0);
  const requestedHome = await page.evaluate(() =>
    performance.getEntriesByType("resource").some(entry => entry.name.endsWith("/film.svg")));
  assert.equal(requestedHome, false, "Opening a folder should skip the home illustration");
}, { launch, ready: ".media-row.selected" });

// On an invalid command-line path the user can still open a different folder.
await testDesktop(fixtures, async ({ page, temp }) => {
  await page.waitForSelector("#notice-bar");
  assert.match(await page.locator("#notice-text").textContent(), /打开失败/);
  await page.waitForSelector(".home-actions button[data-open=folder]");
  await page.evaluate(folder => {
    document.querySelector("#btn-path").click();
    const field = document.querySelector("#input-path");
    field.value = folder;
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  }, launch(temp));
  await page.waitForSelector(".media-row.selected");
  assert.equal(await page.locator(".selected .row-name").textContent(), "录音.wav");
  assert.equal(await page.isVisible("#notice-bar"), false);
}, { launch: temp => join(temp, "不存在的目录") });

console.log("PASS: direct folder launch and recovery from missing path");
