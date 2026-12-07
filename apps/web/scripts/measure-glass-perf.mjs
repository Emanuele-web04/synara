#!/usr/bin/env node
// FILE: scripts/measure-glass-perf.mjs
// Purpose: Measures what the liquid-glass material costs while content moves behind it.
//          Prints JSON: backdrop-filter layer census, composer typing frames, and a
//          synthetic media-heavy transcript scrolling under an open popover.
// Layer: dev tooling
// Usage: node scripts/measure-glass-perf.mjs [url]   (dev or preview server running)

import { chromium } from "playwright";

const url = process.argv[2] ?? "http://localhost:5733/";

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
});
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForTimeout(2500);

// First-run dialogs would sit over every surface being measured.
for (let attempt = 0; attempt < 10; attempt += 1) {
  const dialogs = await page.evaluate(
    () =>
      document.querySelectorAll('[role="dialog"][data-open], [data-slot="dialog-backdrop"]').length,
  );
  if (dialogs === 0) break;
  const closed = await page.evaluate(() => {
    const button = [...document.querySelectorAll("button")].find((candidate) =>
      /close tour|skip|not now|got it|dismiss|^close$/i.test(
        `${candidate.textContent ?? ""} ${candidate.getAttribute("aria-label") ?? ""}`.trim(),
      ),
    );
    button?.click();
    return Boolean(button);
  });
  if (!closed) await page.keyboard.press("Escape");
  await page.waitForTimeout(600);
}

const census = await page.evaluate(() => {
  let count = 0;
  let area = 0;
  const filters = new Set();
  for (const element of document.querySelectorAll("*")) {
    for (const pseudo of [null, "::before", "::after"]) {
      const filter = getComputedStyle(element, pseudo).backdropFilter;
      if (filter && filter !== "none") {
        const rect = element.getBoundingClientRect();
        count += 1;
        area += Math.max(0, Math.round(rect.width * rect.height));
        filters.add(filter);
      }
    }
  }
  return { count, area, filters: [...filters] };
});

const sampleFrames = (page, durationMs) =>
  page.evaluate(async (duration) => {
    const deltas = [];
    let last = performance.now();
    let stop = false;
    const tick = (time) => {
      deltas.push(time - last);
      last = time;
      if (!stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    await new Promise((resolve) => setTimeout(resolve, duration));
    stop = true;
    const sorted = deltas.slice(2).sort((a, b) => a - b);
    const pct = (p) => sorted[Math.floor(sorted.length * p)] ?? 0;
    return {
      frames: sorted.length,
      p50: +pct(0.5).toFixed(2),
      p95: +pct(0.95).toFixed(2),
      max: +(sorted.at(-1) ?? 0).toFixed(2),
      dropped: sorted.filter((delta) => delta > 25).length,
    };
  }, durationMs);

// 1. Typing into the composer: each keystroke repaints the text over the blurred backdrop.
const editor = page.locator('[data-testid="composer-editor"], [contenteditable="true"]').first();
await editor.click({ force: true });
const typing = [];
for (let run = 0; run < 3; run += 1) {
  const measuring = sampleFrames(page, 1600);
  await page.keyboard.type("Streaming probe: the glass composer repaints for every token. ", {
    delay: 18,
  });
  typing.push(await measuring);
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(250);
}

// 2. The stack a real transcript creates: a long, media-heavy column scrolling behind the
//    composer with a popover open over it. Injected into the page so the measurement does
//    not depend on seeded chat data; scrolled by wheel at ~60 events/s.
await page.evaluate(() => {
  const host = document.createElement("div");
  host.id = "glass-perf-transcript";
  host.style.cssText =
    "position:fixed;inset:0;z-index:1;overflow-y:auto;padding:24px 200px 260px;pointer-events:auto;";
  for (let index = 0; index < 240; index += 1) {
    const block = document.createElement("div");
    block.style.cssText = `margin:8px 0;padding:10px;border-radius:10px;height:${
      40 + (index % 5) * 24
    }px;background:linear-gradient(${140 + (index % 40)}deg,rgba(20,20,20,0.9),rgba(240,240,240,0.9));color:#fff;font:14px/1.4 system-ui;`;
    block.textContent = `Transcript row ${index} — media-heavy content scrolling under the glass.`;
    host.append(block);
  }
  document.body.append(host);
});
await page.evaluate(() =>
  document.querySelector('[aria-label="Change model and reasoning"]')?.click(),
);
await page.waitForTimeout(600);
const transcriptFrames = await (async () => {
  const measuring = sampleFrames(page, 2000);
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    await page.mouse.wheel(0, 160);
    await page.waitForTimeout(16);
  }
  return measuring;
})();

console.log(
  JSON.stringify(
    {
      url,
      userAgent: await page.evaluate(() => navigator.userAgent),
      census,
      typingRuns: typing,
      transcriptWithPopover: transcriptFrames,
    },
    null,
    1,
  ),
);
await browser.close();
