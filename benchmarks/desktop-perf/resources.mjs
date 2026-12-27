#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { machineIdentity, machineState } from "./lib/metrics.mjs";
import { resourceHome, withSlot } from "./lib/resource-home.mjs";
import { summarize } from "./lib/stats.mjs";
import { measureLeaks, measurePeak, measureRest } from "./lib/tests-resources.mjs";

const args = process.argv.slice(2);
const values = (name) =>
  args.flatMap((arg, index) => (arg === `--${name}` ? [args[index + 1]] : []));
const builds = values("dir").map((entry) => {
  const [name, dir] = entry.includes("=") ? entry.split("=") : [basename(entry), entry];
  return { name, dir: resolve(dir) };
});
if (builds.length === 0) {
  console.error(
    "usage: resources.mjs --dir [name=]<built checkout> [--dir ...] [--runs 1] [--scenarios rest,peak,leaks] [--cycles 20] [--window 30] [--slots 3] [--label x]",
  );
  process.exit(1);
}
const number = (name, fallback) => Number(values(name)[0] ?? fallback);
const runs = number("runs", 1);
const cycles = number("cycles", 20);
const windowSeconds = number("window", 30);
const scenarios = (values("scenarios")[0] ?? "rest,peak,leaks").split(",");
const log = (message) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);

const METRICS = [
  ["startup RAM", "MB", (r) => r.rest?.startup.totalMb],
  ["peak RAM, heavy session", "MB", (r) => r.peak?.peak.totalMb],
  ["RAM 60 s after the session", "MB", (r) => r.peak?.settled.totalMb],
  ["CPU of renderer and backend, heavy session", "s", (r) => r.peak?.cpuSeconds],
  ["key to frame during streams, p50", "ms", (r) => r.peak?.keyToFrameMs.p50],
  ["key to frame during streams, p95", "ms", (r) => r.peak?.keyToFrameMs.p95],
  ["idle CPU after 60 s", "% of one core", (r) => r.rest?.idle.cpuPercent],
  ["idle CPU 60 s after the session", "% of one core", (r) => r.peak?.idle.cpuPercent],
  ["idle wake-ups", "per second", (r) => r.rest?.idle.wakeupsPerSecond],
  [`JS heap retained, ${cycles} cycles`, "MB", (r) => r.leaks?.retained.jsHeapMb],
  [`DOM nodes retained, ${cycles} cycles`, "nodes", (r) => r.leaks?.retained.domNodes],
  [`listeners retained, ${cycles} cycles`, "listeners", (r) => r.leaks?.retained.listeners],
  [`footprint growth, ${cycles} cycles`, "MB", (r) => r.leaks?.retained.footprintMb],
];

const MEASURES = { rest: measureRest, peak: measurePeak, leaks: measureLeaks };
const slots = number("slots", 3);
const outDir = join(dirname(fileURLToPath(import.meta.url)), "results");
mkdirSync(outDir, { recursive: true });
const runName = `resources-${new Date().toISOString().replace(/[:.]/g, "-")}-${values("label")[0] ?? "run"}`;

async function runScenario(build, scenario, record) {
  await withSlot(slots, log, async (slot) => {
    const failureShot = join(outDir, `${runName}-${build.name}-${scenario}.jpg`);
    try {
      const paths = await resourceHome(build, slot, log);
      record[scenario] = await MEASURES[scenario]({
        build,
        paths,
        windowSeconds,
        cycles,
        failureShot,
      });
      log(`${build.name} #${record.sample + 1} ${scenario} done`);
    } catch (error) {
      record.failures.push(`${scenario}: ${error.message}`);
      log(`${build.name} #${record.sample + 1} ${scenario} FAILED: ${error.message}`);
    }
  });
}

const raw = Object.fromEntries(builds.map((build) => [build.name, []]));
for (let sample = 0; sample < runs; sample += 1) {
  for (const build of sample % 2 === 0 ? builds : builds.toReversed()) {
    const record = { sample, machine: machineState(), failures: [] };
    raw[build.name].push(record);
    await Promise.all(scenarios.map((scenario) => runScenario(build, scenario, record)));
  }
}

const results = Object.fromEntries(
  builds.map((build) => [
    build.name,
    Object.fromEntries(
      METRICS.map(([name, unit, read]) => [name, summarize(raw[build.name].map(read), unit)]),
    ),
  ]),
);
const cell = (value) =>
  value.runs === 0 ? "not measured" : `${value.median} [${value.samples.join(", ")}]`;
console.log(`\n| Metric | Unit | ${builds.map((build) => build.name).join(" | ")} |`);
console.log(`| --- | --- | ${builds.map(() => "---").join(" | ")} |`);
for (const [name, unit] of METRICS) {
  console.log(
    `| ${name} | ${unit} | ${builds.map((build) => cell(results[build.name][name])).join(" | ")} |`,
  );
}
const outFile = join(outDir, `${runName}.json`);
writeFileSync(
  outFile,
  `${JSON.stringify({ machine: machineIdentity(), builds, cycles, windowSeconds, results, raw }, null, 1)}\n`,
);
log(`results: ${outFile}`);
process.exit(
  Object.values(raw)
    .flat()
    .some((record) => record.failures.length > 0)
    ? 1
    : 0,
);
