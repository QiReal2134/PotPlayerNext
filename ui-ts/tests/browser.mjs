import { createRequire } from "node:module";
import { resolve } from "node:path";

// Optional test driver. Load only the supplied production bundle, in a fresh
// browser profile. No local HTTP server, external page or user data is needed.
export async function testBrowser(run, context = {}) {
  const { chromium } = createRequire(import.meta.url)(process.env.PW_CORE || "playwright-core");
  const dist = resolve(process.argv[2] || "dist");
  const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--mute-audio"] });
  const errors = [];
  try {
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1120, height: 740 }, ...context });
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const { host, pathname } = new URL(route.request().url());
      if (host !== "127.0.0.1" || !/^\/(assets\/[\w.-]+|[\w-]+\.svg)?$/.test(pathname)) return route.abort();
      return route.fulfill({ path: resolve(dist, pathname.slice(1) || "index.html") });
    });
    await page.goto("http://127.0.0.1/");
    await page.waitForSelector(".drop-target");
    await page.evaluate(() => document.fonts.ready);
    await run(page, browser.version());
    if (errors.length) throw new Error(errors.join("\n"));
  } finally {
    await browser.close();
  }
}
