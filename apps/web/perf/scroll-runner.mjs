import { deflateSync } from "node:zlib";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const flag = (name, fallback) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const [origin] = args.filter((arg) => !arg.startsWith("--"));
if (!origin) {
  console.error(
    "usage: scroll-runner.mjs <origin> [--turns=60] [--speed=2400] [--delay=250] [--only=name] [--trace=1] [--cpu=4] [--headed=1]",
  );
  process.exit(1);
}
const TURNS = Number(flag("turns", "60"));
const SPEED_PX_PER_S = Number(flag("speed", "2400"));
const IMAGE_DELAY_MS = Number(flag("delay", "250"));
const ONLY = flag("only", "");
const CPU_THROTTLE = Number(flag("cpu", "1"));
const TRACE = flag("trace", "0") === "1";
const JUMP_PX = 3;

function crc32(buffer) {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}
function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
}
function png(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const line = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 150)]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => line));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const percentile = (values, fraction) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
    : 0;
};

/** Direction: -1 reads up, 1 reads down, 0 expects rows to stay put or move up with the live tail. */
function analyze(samples, direction) {
  const intervals = [];
  let reverseMoves = 0;
  let reversePx = 0;
  let splitFrames = 0;
  let splitPx = 0;
  let worst = 0;
  const steps = [];
  for (let index = 1; index < samples.length; index += 1) {
    const before = samples[index - 1];
    const after = samples[index];
    intervals.push(after.time - before.time);
    const moves = Object.keys(after.rows)
      .filter((id) => id in before.rows)
      .map((id) => after.rows[id] - before.rows[id]);
    if (moves.length === 0) continue;
    const low = Math.min(...moves);
    const high = Math.max(...moves);
    steps.push(Math.abs((low + high) / 2));
    if (high - low > JUMP_PX) {
      splitFrames += 1;
      splitPx += high - low;
      worst = Math.max(worst, high - low);
    }
    const reverse = direction < 0 ? -low : direction > 0 ? high : Math.max(high, 0);
    const typical = 3 * (SPEED_PX_PER_S / 120);
    if (TRACE && (reverse > JUMP_PX || high - low > JUMP_PX || Math.abs(high) > typical)) {
      const at = Math.round(after.time - samples[0].time);
      const scrolled = Math.round(after.scrollTop - before.scrollTop);
      const grew = Math.round(after.scrollHeight - before.scrollHeight);
      console.log(
        `frame ${index} at ${at}ms: rows moved ${Math.round(low)}..${Math.round(high)}px, scrollTop ${scrolled}, scrollHeight ${grew}, visible ${Object.keys(after.rows).join(",")}`,
      );
    }
    if (reverse > JUMP_PX) {
      reverseMoves += 1;
      reversePx += reverse;
      worst = Math.max(worst, reverse);
    }
  }
  const blank = samples.map((sample) => sample.blankPx);
  return {
    frames: samples.length,
    p95FrameMs: Math.round(percentile(intervals, 0.95) * 10) / 10,
    maxFrameMs: Math.round(Math.max(0, ...intervals)),
    slowFrames: intervals.filter((value) => value > 20).length,
    reverseJumps: reverseMoves,
    reversePx: Math.round(reversePx),
    splitFrames,
    splitPx: Math.round(splitPx),
    worstJumpPx: Math.round(worst),
    stepP50: Math.round(percentile(steps, 0.5)),
    stepMax: Math.round(Math.max(0, ...steps)),
    blankFrames: blank.filter((value) => value > 60).length,
    maxBlankPx: Math.max(0, ...blank),
  };
}

const browser = await chromium.launch({ headless: flag("headed", "0") !== "1" });

async function openHarness(query = "") {
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("pageerror", error.message));
  await page.route(/perf-image|local-image|shot-/, async (route) => {
    const seed = Number(/(\d+)\.png/.exec(decodeURIComponent(route.request().url()))?.[1] ?? 0);
    await new Promise((resolve) => setTimeout(resolve, IMAGE_DELAY_MS));
    await route
      .fulfill({
        contentType: "image/png",
        headers: { "cache-control": "max-age=3600" },
        body: png(400 + (seed % 4) * 150, 300 + (seed % 5) * 120),
      })
      .catch(() => {});
  });
  await page.goto(`${origin}/perf/scroll.html?turns=${TURNS}${query}`);
  await page.waitForFunction(() => {
    const node = document.querySelector("[data-chat-scroll-container='true']");
    return node && node.scrollHeight > node.clientHeight && node.scrollTop > 0;
  });
  await page.waitForTimeout(1_200);
  const cdp = await context.newCDPSession(page);
  if (CPU_THROTTLE > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE });
  await page.mouse.move(500, 400);
  return { page, cdp, close: () => context.close() };
}

const wheel = (cdp, distance) =>
  cdp.send("Input.synthesizeScrollGesture", {
    x: 500,
    y: 400,
    yDistance: distance,
    speed: SPEED_PX_PER_S,
    gestureSourceType: "mouse",
    preventFling: true,
  });
const start = (page) => page.evaluate(() => window.__synaraScroll.startSampling());
const stop = (page) => page.evaluate(() => window.__synaraScroll.stopSampling());

const scenarios = {
  "idle, first read up": async () => {
    const { page, cdp, close } = await openHarness();
    await start(page);
    await wheel(cdp, 9_000);
    const result = analyze(await stop(page), -1);
    await close();
    return result;
  },
  "idle, back down": async () => {
    const { page, cdp, close } = await openHarness();
    await wheel(cdp, 9_000);
    await page.waitForTimeout(600);
    await start(page);
    await wheel(cdp, -8_000);
    const result = analyze(await stop(page), 1);
    await close();
    return result;
  },
  "idle, second read up": async () => {
    const { page, cdp, close } = await openHarness();
    await wheel(cdp, 9_000);
    await page.waitForTimeout(600);
    await wheel(cdp, -8_000);
    await page.waitForTimeout(600);
    await start(page);
    await wheel(cdp, 8_000);
    const result = analyze(await stop(page), -1);
    await close();
    return result;
  },
  "streaming, read up": async () => {
    const { page, cdp, close } = await openHarness();
    await page.evaluate(() => window.__synaraScroll.setStreaming(true));
    await page.waitForTimeout(1_500);
    await start(page);
    await wheel(cdp, 9_000);
    const result = analyze(await stop(page), -1);
    await close();
    return result;
  },
  "streaming, follow end": async () => {
    const { page, close } = await openHarness();
    await page.evaluate(() => window.__synaraScroll.setStreaming(true));
    await page.waitForTimeout(1_000);
    await start(page);
    await page.waitForTimeout(6_000);
    const samples = await stop(page);
    const result = analyze(samples, 0);
    result.endGapPx = await page.evaluate(() => {
      const node = window.__synaraScroll.scroller();
      return Math.round(node.scrollHeight - node.clientHeight - node.scrollTop);
    });
    await close();
    return result;
  },
  "resting while images load": async () => {
    const { page, cdp, close } = await openHarness();
    await wheel(cdp, 5_000);
    await start(page);
    await page.waitForTimeout(1_500);
    const result = analyze(await stop(page), 0);
    await close();
    return result;
  },
};

const table = {};
for (const [name, run] of Object.entries(scenarios)) {
  if (ONLY && !name.includes(ONLY)) continue;
  table[name] = await run();
}
console.table(table);
await browser.close();
