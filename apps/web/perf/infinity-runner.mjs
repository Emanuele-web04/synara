import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const flag = (name, fallback) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const dists = args.filter((arg) => !arg.startsWith("--")).map((arg) => resolve(arg));
if (dists.length === 0) {
  console.error(
    "usage: infinity-runner.mjs <dist>... [--rounds=3] [--cpu=4] [--duration=2500] [--query=panes=12]",
  );
  process.exit(1);
}
const rounds = Number(flag("rounds", "3"));
const cpu = Number(flag("cpu", "4"));
const durationMs = Number(flag("duration", "2500"));
const query = flag("query", "");
const only = flag("only", "");
const profilePath = flag("profile", "");
const output = flag("out", "");
const TYPES = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
};
const CASES = [
  { scenario: "still", zoom: 1, streaming: true },
  { scenario: "pan", zoom: 1, streaming: false },
  { scenario: "pan", zoom: 1, streaming: true },
  { scenario: "pan", zoom: 0.5, streaming: true },
  { scenario: "zoom", zoom: 0.7, streaming: true },
  { scenario: "switchPanes", zoom: 0.8, streaming: true },
].filter((entry) => !only || only.split(",").includes(entry.scenario));

let activeDist = dists[0];
const server = createServer((req, res) => {
  const path = resolve(activeDist, `.${new URL(req.url, "http://localhost").pathname}`);
  if (!path.startsWith(`${activeDist}/`)) return void res.writeHead(403).end();
  try {
    const data = readFileSync(path);
    res.setHeader("Content-Type", TYPES[extname(path)] ?? "application/octet-stream");
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({
  channel: "chromium",
  headless: true,
  args: ["--use-angle=metal", "--enable-gpu"],
});
const median = (values) => values.toSorted((a, b) => a - b)[(values.length - 1) >> 1];
const results = [];
try {
  for (let round = 0; round < rounds; round += 1) {
    for (const dist of round % 2 ? dists.toReversed() : dists) {
      activeDist = dist;
      const context = await browser.newContext({
        viewport: { width: 1600, height: 1000 },
        deviceScaleFactor: 2,
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => console.error("pageerror", error.message));
      await page.goto(`http://127.0.0.1:${server.address().port}/perf/infinity.html?${query}`);
      await page.waitForFunction(
        () => window.__synaraInfinityPerf && document.querySelector("[data-infinity-pane]"),
      );
      await page.waitForTimeout(2500);
      const cdp = await context.newCDPSession(page);
      await cdp.send("Performance.enable");
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
      const read = async () =>
        Object.fromEntries(
          (await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]),
        );
      for (const entry of CASES) {
        if (profilePath && round === 0) {
          await cdp.send("Profiler.enable");
          await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
          await cdp.send("Profiler.start");
        }
        const before = await read();
        const report = await page.evaluate((input) => window.__synaraInfinityPerf.run(input), {
          ...entry,
          durationMs,
        });
        const after = await read();
        if (profilePath && round === 0) {
          const { profile } = await cdp.send("Profiler.stop");
          writeFileSync(
            `${profilePath}-${entry.scenario}-${entry.zoom}-${entry.streaming}.cpuprofile`,
            JSON.stringify(profile),
          );
        }
        const spent = (name) => (after[name] - before[name]) * 1000;
        results.push({
          dist,
          round,
          ...report,
          taskMs: spent("TaskDuration"),
          scriptMs: spent("ScriptDuration"),
          layoutMs: spent("LayoutDuration"),
          styleMs: spent("RecalcStyleDuration"),
          styles: after.RecalcStyleCount - before.RecalcStyleCount,
        });
      }
      if (flag("shot", "") && round === 0) await page.screenshot({ path: flag("shot", "") });
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
const rows = [];
for (const dist of dists)
  for (const entry of CASES) {
    const runs = results.filter(
      (r) =>
        r.dist === dist &&
        r.scenario === entry.scenario &&
        r.zoom === entry.zoom &&
        r.streaming === entry.streaming,
    );
    const m = (pick) => Math.round(median(runs.map(pick)) * 10) / 10;
    rows.push({
      build: dist.split("/").at(-1),
      case: `${entry.scenario}@${entry.zoom}${entry.streaming ? "+stream" : ""}`,
      live: m((r) => r.liveChats),
      meanMs: m((r) => r.frames.meanMs),
      p95Ms: m((r) => r.frames.p95Ms),
      maxMs: m((r) => r.frames.maxMs),
      dropped: m((r) => r.frames.droppedFrames),
      long: m((r) => r.longTasks.count),
      longMs: m((r) => r.longTasks.totalMs),
      commits: m((r) => r.commits),
      reactMs: m((r) => r.renderMs),
      task: m((r) => r.taskMs),
      script: m((r) => r.scriptMs),
      layout: m((r) => r.layoutMs),
      style: m((r) => r.styleMs),
    });
  }
console.table(rows);
if (output) writeFileSync(output, JSON.stringify(results, null, 2));
