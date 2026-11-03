// Screenshots of the running app using the installed Edge (no browser download).
// Usage: node scripts/shot.mjs <url> <out.png> [width] [height] [clickSelector]
import { chromium } from "playwright-core";

const [url, out, w = "1440", h = "900", click] = process.argv.slice(2);
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) } });
page.on("pageerror", (e) => console.error("PAGE ERROR:", e.message));
await page.goto(url, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(5000);
if (click) {
  await page.click(click).catch((e) => console.error("click failed:", e.message));
  await page.waitForTimeout(1500);
}
await page.screenshot({ path: out });
await browser.close();
console.log("saved", out);
