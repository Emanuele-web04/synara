import { spawnSync } from "node:child_process";

import { CdpSession, listTargets, sleep, waitFor } from "./cdp.mjs";
import {
  SELECTORS,
  clickSelector,
  elementCenter,
  focusEmulation,
  openThreadFromSidebar,
  pressKey,
  screenshot,
  typeCharacter,
  wheel,
} from "./drive.mjs";
import {
  attachMainPage,
  classifyProcess,
  freePort,
  launchDesktop,
  processTree,
  quitDesktop,
} from "./launch.mjs";
import { resourceLaunchOptions, usageBinary } from "./resource-home.mjs";

const MB = 1024 * 1024;
const round = (value, digits = 1) => Number(value.toFixed(digits));
const isApp = (role) => !role.startsWith("provider:") && role !== "other";

export function appUsage(app) {
  const backendPid = app.backendState()?.pid;
  const roles = new Map(
    processTree(app.pid)
      .map((row) => [row.pid, classifyProcess(row, { rootPid: app.pid, backendPid })])
      .filter(([, role]) => isApp(role)),
  );
  const { stdout } = spawnSync(usageBinary(), [...roles.keys()].map(String), { encoding: "utf8" });
  return JSON.parse(stdout).map((usage) => ({ ...usage, role: roles.get(usage.pid) }));
}

export function memoryByRole(usage, field = "footprint") {
  const byRole = {};
  for (const entry of usage) byRole[entry.role] = (byRole[entry.role] ?? 0) + entry[field] / MB;
  const totalMb = Object.values(byRole).reduce((sum, value) => sum + value, 0);
  return {
    totalMb: round(totalMb),
    byRole: Object.fromEntries(Object.entries(byRole).map(([role, value]) => [role, round(value)])),
  };
}

function cpuMsByRole(app) {
  const byRole = {};
  for (const { role, cpuMs } of appUsage(app)) byRole[role] = (byRole[role] ?? 0) + cpuMs;
  return byRole;
}

function watchPeak(app, intervalMs = 250) {
  let peak = { totalMb: 0, byRole: {} };
  const marks = [];
  let label = "start";
  const sample = () => {
    try {
      const memory = memoryByRole(appUsage(app));
      if (memory.totalMb > peak.totalMb) peak = { ...memory, during: label };
      const mark = marks.at(-1);
      if (mark?.label === label) mark.peakMb = Math.max(mark.peakMb, memory.totalMb);
      else marks.push({ label, peakMb: memory.totalMb });
    } catch {}
  };
  const timer = setInterval(sample, intervalMs);
  return {
    phase: (name) => (label = name),
    stop: () => {
      clearInterval(timer);
      return { ...peak, phases: marks };
    },
  };
}

async function idleCpu(app, seconds) {
  const before = new Map(appUsage(app).map((entry) => [entry.pid, entry]));
  const startedAt = performance.now();
  await sleep(seconds * 1000);
  const after = appUsage(app);
  const elapsedMs = performance.now() - startedAt;
  const cpu = {};
  const wakeups = {};
  for (const entry of after) {
    const start = before.get(entry.pid);
    const add = (map, value) => (map[entry.role] = (map[entry.role] ?? 0) + value);
    add(cpu, ((entry.cpuMs - (start?.cpuMs ?? 0)) / elapsedMs) * 100);
    add(wakeups, ((entry.interruptWakeups - (start?.interruptWakeups ?? 0)) / elapsedMs) * 1000);
  }
  const sum = (map) => Object.values(map).reduce((total, value) => total + value, 0);
  const rounded = (map) =>
    Object.fromEntries(Object.entries(map).map(([role, value]) => [role, round(value, 3)]));
  return {
    seconds: round(elapsedMs / 1000),
    cpuPercent: round(sum(cpu), 3),
    wakeupsPerSecond: round(sum(wakeups), 1),
    cpuByRole: rounded(cpu),
    wakeupsByRole: rounded(wakeups),
  };
}

async function heapReading(session) {
  await session.send("HeapProfiler.collectGarbage");
  await session.send("HeapProfiler.collectGarbage");
  return session.send("Runtime.getHeapUsage");
}

async function connectNode(port) {
  const target = await waitFor(async () => (await listTargets(port))[0], {
    timeoutMs: 20_000,
    label: `inspector on ${port}`,
  });
  return CdpSession.connect(target.webSocketDebuggerUrl);
}

async function retainedReading({ app, session, main, backend }) {
  await sleep(4000);
  const renderer = await heapReading(session);
  const { metrics } = await session.send("Performance.getMetrics");
  const metric = (name) => metrics.find((entry) => entry.name === name)?.value ?? null;
  const mainHeap = await heapReading(main);
  const backendHeap = await heapReading(backend);
  await sleep(1500);
  return {
    rendererHeapMb: round(renderer.usedSize / MB, 2),
    mainHeapMb: round(mainHeap.usedSize / MB, 2),
    backendHeapMb: round(backendHeap.usedSize / MB, 2),
    domNodes: metric("Nodes"),
    listeners: metric("JSEventListeners"),
    footprint: memoryByRole(appUsage(app)),
  };
}

export async function launch({ build, paths }) {
  const [debugPort, backendPort, mainPort] = [await freePort(), await freePort(), await freePort()];
  const app = launchDesktop({
    buildDir: build.dir,
    home: paths.home,
    profile: paths.profile,
    debugPort,
    ...resourceLaunchOptions(paths, backendPort, mainPort),
  });
  try {
    const { session } = await attachMainPage(app);
    await session.send("Runtime.disable");
    await session.send("Performance.enable");
    await focusEmulation(session, true);
    await waitFor(
      () =>
        session.evaluate(
          `Boolean(document.querySelector(${JSON.stringify(SELECTORS.composer)})) && document.querySelectorAll(${JSON.stringify(SELECTORS.messageRow)}).length > 0`,
        ),
      { timeoutMs: 90_000, intervalMs: 50, label: "app ready" },
    );
    const main = await connectNode(mainPort);
    const backend = await connectNode(backendPort);
    return {
      app,
      session,
      main,
      backend,
      close: async () => {
        for (const connection of [session, main, backend]) connection.close();
        return quitDesktop(app);
      },
    };
  } catch (error) {
    await quitDesktop(app);
    throw new Error(`${error.message}\n${app.output().slice(-1500)}`);
  }
}

const ALT = 1;
const META = 4;
async function shortcut(session, key, modifiers = META) {
  const event = {
    key,
    code: `Key${key.toUpperCase()}`,
    windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
    modifiers,
  };
  await session.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
  await session.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}

// The app sends hash changes without its own history state back to "/", so the state travels along.
async function visit(session, route, dwellMs) {
  const target = JSON.stringify(`#/${route}`);
  await session.evaluate(
    `void history.pushState({ ...history.state, key: crypto.randomUUID() }, "", ${target})`,
  );
  await sleep(dwellMs);
  const hash = await session.evaluate("location.hash");
  if (!hash.startsWith(`#/${route}`)) throw new Error(`${route} was redirected to ${hash}`);
}

async function visitAndReturn(session, routes, dwellMs) {
  const thread = (await session.evaluate("location.hash")).slice(2);
  for (const route of routes) await visit(session, route, dwellMs);
  await visit(session, thread, dwellMs);
}

async function scrollTranscript(session, ticks) {
  const center = await waitFor(() => elementCenter(session, SELECTORS.scroller), {
    timeoutMs: 15_000,
    label: "transcript",
  });
  for (let index = 0; index < ticks; index += 1) {
    await wheel(session, { ...center, deltaY: index < ticks * 0.8 ? -900 : 3600 });
    await sleep(16);
  }
}

const visible = (selector) =>
  `[...document.querySelectorAll(${JSON.stringify(selector)})].some((element) => element.getBoundingClientRect().width > 0)`;
const expectView = (session, selector, shown, label) =>
  waitFor(async () => (await session.evaluate(visible(selector))) === shown, {
    timeoutMs: 15_000,
    intervalMs: 50,
    label,
  });

const VIEWS = { diff: "diffs-container", terminal: ".xterm" };

async function toggleDiff(session, shown) {
  await clickSelector(session, SELECTORS.composer);
  await shortcut(session, "d");
  await expectView(session, VIEWS.diff, shown, `diff ${shown ? "open" : "closed"}`);
}

async function toggleTerminal(session, shown) {
  await shortcut(session, "j");
  await expectView(session, VIEWS.terminal, shown, `terminal ${shown ? "open" : "closed"}`);
}

const LARGE_THREADS = [
  "seed-thread-large-01",
  "seed-thread-large-02",
  "seed-thread-large-03",
  "seed-thread-large-04",
  "real-thread-prose",
  "real-thread-agent-mid",
  "real-thread-agent-heavy",
];

async function startStream(session, projectThread) {
  await openThreadFromSidebar(session, projectThread);
  await sleep(500);
  await shortcut(session, "x", META | ALT);
  await waitFor(
    () =>
      session.evaluate(
        `document.querySelectorAll(${JSON.stringify(SELECTORS.messageRow)}).length === 0 && Boolean(document.querySelector(${JSON.stringify(SELECTORS.composer)}))`,
      ),
    { timeoutMs: 15_000, label: "empty draft" },
  );
  await sleep(400);
  await clickSelector(session, SELECTORS.composer);
  await session.send("Input.insertText", { text: `Benchmark stream after ${projectThread}` });
  await sleep(200);
  await pressKey(session, "Enter");
  await waitFor(() => isGenerating(session), {
    timeoutMs: 30_000,
    intervalMs: 50,
    label: `stream after ${projectThread}`,
  });
  return (await session.evaluate("location.href")).split("#/")[1].split("?")[0];
}

const isGenerating = (session) =>
  session.evaluate(`Boolean(document.querySelector('form button[aria-label="Stop generation"]'))`);

async function typeDuringStreams(session, keys) {
  await clickSelector(session, SELECTORS.composer);
  await session.evaluate(`void (() => {
    window.benchKeyToFrame = [];
    window.addEventListener("keydown", (event) => {
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () =>
          window.benchKeyToFrame.push(performance.now() - event.timeStamp);
        channel.port2.postMessage(0);
      });
    }, { capture: true, signal: (window.benchKeys = new AbortController()).signal });
  })()`);
  for (let index = 0; index < keys; index += 1) {
    await typeCharacter(session, "abcdefghij"[index % 10]);
    await sleep(60);
  }
  await sleep(500);
  const samples = await session.evaluate("window.benchKeys.abort(), window.benchKeyToFrame");
  samples.sort((a, b) => a - b);
  const percentile = (share) => round(samples[Math.ceil(samples.length * share) - 1]);
  return { p50: percentile(0.5), p95: percentile(0.95), samples: samples.length };
}

export async function heavySession(session, phase) {
  phase("open and scroll long threads");
  for (const threadId of LARGE_THREADS) {
    await openThreadFromSidebar(session, threadId);
    await sleep(1200);
    await scrollTranscript(session, 40);
  }
  phase("three streams");
  const streams = [];
  for (const thread of ["seed-thread-large-02", "seed-thread-large-03", "seed-thread-large-04"]) {
    streams.push(await startStream(session, thread));
  }
  const keyToFrameMs = await typeDuringStreams(session, 100);
  phase("diff during streams");
  await openThreadFromSidebar(session, "seed-thread-large-01");
  await toggleDiff(session, true);
  await sleep(4000);
  await toggleDiff(session, false);
  phase("terminal during streams");
  await toggleTerminal(session, true);
  await sleep(1500);
  await session.send("Input.insertText", { text: "seq 1 60000" });
  await pressKey(session, "Enter");
  await sleep(4000);
  await toggleTerminal(session, false);
  phase("settings and kanban");
  await visitAndReturn(session, ["settings", "kanban", "automations"], 1200);
  phase("streams finish");
  for (const threadId of streams) {
    await openThreadFromSidebar(session, threadId);
    await waitFor(async () => !(await isGenerating(session)), {
      timeoutMs: 120_000,
      intervalMs: 250,
      label: `stream ${threadId} to finish`,
    });
  }
  const streamCharacters = await session.evaluate(
    `document.querySelector(${JSON.stringify(SELECTORS.scroller)})?.innerText.length ?? 0`,
  );
  return { streamCharacters, keyToFrameMs };
}

export async function viewCycle(session, index) {
  const pair = [
    ["seed-thread-large-05", "seed-thread-large-06"],
    ["seed-thread-large-07", "seed-thread-large-08"],
  ][index % 2];
  for (const threadId of pair) {
    await openThreadFromSidebar(session, threadId);
    await sleep(250);
  }
  await openThreadFromSidebar(session, "seed-thread-large-05");
  await toggleTerminal(session, true);
  await toggleTerminal(session, false);
  await openThreadFromSidebar(session, "seed-thread-large-01");
  await toggleDiff(session, true);
  await toggleDiff(session, false);
  await visitAndReturn(session, ["settings", "kanban"], 300);
  await openThreadFromSidebar(session, "seed-thread-small-001");
}

async function withApp(input, measure) {
  const running = await launch(input);
  try {
    return await measure(running);
  } catch (error) {
    await screenshot(running.session, input.failureShot).catch(() => {});
    const where = await running.session.evaluate("location.hash").catch(() => "unknown route");
    throw new Error(`${error.message} (at ${where}, screenshot ${input.failureShot})`);
  } finally {
    await running.close();
  }
}

/** Startup memory, then CPU of an untouched visible window from 60 s after the app is ready. */
export const measureRest = (input) =>
  withApp(input, async ({ app }) => {
    await sleep(10_000);
    const startup = memoryByRole(appUsage(app));
    const processPeaks = memoryByRole(appUsage(app), "peak");
    await sleep(50_000);
    const idle = await idleCpu(app, input.windowSeconds);
    return { startup, processPeaks, idle, settled: memoryByRole(appUsage(app)) };
  });

/** Highest memory of the whole app during a heavy session, then CPU and memory 60 s after it. */
export const measurePeak = (input) =>
  withApp(input, async ({ app, session }) => {
    await sleep(3000);
    const watch = watchPeak(app);
    const cpuBefore = cpuMsByRole(app);
    let heavy;
    let peak;
    try {
      heavy = await heavySession(session, watch.phase);
    } finally {
      peak = watch.stop();
    }
    const cpuAfter = cpuMsByRole(app);
    const cpuSeconds = round(
      ["renderer", "backend"].reduce((sum, role) => sum + cpuAfter[role] - cpuBefore[role], 0) /
        1000,
    );
    const processPeaks = memoryByRole(appUsage(app), "peak");
    await sleep(60_000);
    const idle = await idleCpu(app, input.windowSeconds);
    return { ...heavy, cpuSeconds, peak, processPeaks, idle, settled: memoryByRole(appUsage(app)) };
  });

/** What stays after opening and closing the same views, once four cycles have filled the caches. */
export const measureLeaks = (input) =>
  withApp(input, async (running) => {
    await sleep(3000);
    for (let index = 0; index < 4; index += 1) await viewCycle(running.session, index);
    const before = await retainedReading(running);
    for (let index = 0; index < input.cycles; index += 1) await viewCycle(running.session, index);
    const after = await retainedReading(running);
    const growth = (key) => round(after[key] - before[key], 2);
    const heaps = ["rendererHeapMb", "mainHeapMb", "backendHeapMb"];
    const retained = Object.fromEntries(
      [...heaps, "domNodes", "listeners"].map((key) => [key, growth(key)]),
    );
    return {
      before,
      after,
      retained: {
        ...retained,
        jsHeapMb: round(
          heaps.reduce((sum, key) => sum + retained[key], 0),
          2,
        ),
        footprintMb: round(after.footprint.totalMb - before.footprint.totalMb),
      },
    };
  });
