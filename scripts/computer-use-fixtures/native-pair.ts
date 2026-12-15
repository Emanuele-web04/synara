// Run one randomized pair on the same fixture. The critic receives blind.json only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runInstalledTrial } from "./native-pair-codex.ts";
import { runSynaraTrial } from "./native-pair-synara.ts";
import {
  blindNativeTrace,
  observedNativeToolCalls,
  type NativeArmTrace,
} from "./native-pair-types.ts";

const tasks = new Map([
  ["open", "Open the app and confirm that its window is available."],
  ["menu", "Choose Actions → Mark Visit exactly once."],
  ["type", "Type Aster in Name and leave City empty."],
  ["scroll", "Scroll the Rows list until Row 35 is visible."],
  ["form", "Enter Aster in Name and Turin in City, then submit once."],
]);
const { values } = parseArgs({
  options: {
    task: { type: "string" },
    fixture: { type: "string" },
    out: { type: "string" },
    "codex-cli": { type: "string" },
    "cdp-port": { type: "string" },
    "instance-home": { type: "string" },
    model: { type: "string" },
    effort: { type: "string" },
    "timeout-ms": { type: "string", default: "120000" },
  },
});
const required = (name: keyof typeof values) => {
  const value = values[name]?.trim();
  assert(value, `Missing --${name}.`);
  return value;
};
const task = required("task");
const instruction = tasks.get(task);
assert(instruction, "Choose open, menu, type, scroll or form.");
const fixture = await realpath(required("fixture"));
const out = resolve(required("out"));
const instanceHome = await realpath(required("instance-home"));
const cli = await realpath(required("codex-cli"));
const port = Number(required("cdp-port"));
const timeoutMs = Number(required("timeout-ms"));
assert(Number.isInteger(port) && port > 0 && port <= 65535, "Invalid owner CDP port.");
assert(Number.isSafeInteger(timeoutMs) && timeoutMs > 0, "Invalid timeout.");
const model = required("model");
const effort = required("effort");
const observer = fileURLToPath(new URL("./interaction-bench.mjs", import.meta.url));
const runFixture = (action: string) =>
  JSON.parse(
    execFileSync("node", [observer, action, fixture], { encoding: "utf8", timeout: 45_000 }),
  );
const save = (file: string, object: unknown) =>
  writeFile(file, JSON.stringify(object, null, 2) + "\n", { flag: "wx", mode: 0o600 });
// Bundle IDs, tool names, provider issue text and file paths can identify the arm.
const publicState = (s: Record<string, unknown>) => {
  const { fixtureId: _fixture, pid: _pid, sampleId: _sample, windowId: _window, ...state } = s;
  return state;
};
const target = runFixture("registration");
const prompt = [
  `Use only native computer-use tools on Interaction Bench (bundle ID ${target.id}, app path ${JSON.stringify(target.bundle)}).`,
  task === "open"
    ? "The fixture is closed. Open it by bundle ID or by its exact app path if your tool accepts paths."
    : "The fixture is already running. Use its existing window.",
  instruction,
  "You may bring this fixture forward. Confirm the result.",
  "Do not use shell commands, another tool provider or an alternative app.",
  "If control is unavailable or the desktop is locked, report that and stop.",
].join(" ");
const order = randomInt(2) === 0 ? (["codex", "synara"] as const) : (["synara", "codex"] as const);
const packets: Record<string, unknown> = {};
let cleanupUnconfirmed = false;
await mkdir(out, { mode: 0o700 });
const cancellation = new AbortController();
const stop = () => cancellation.abort();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
const locked = new DatabaseSync(join(dirname(fixture), ".native-pair-lock.sqlite"));
try {
  // SQLite releases this fixture-only lock if the runner dies. Never open the app's database.
  locked.exec("BEGIN IMMEDIATE");
  await save(join(out, "operator.json"), {
    task,
    model,
    effort,
    promptSha256: createHash("sha256").update(prompt).digest("hex"),
    A: order[0],
    B: order[1],
  });
  for (const [index, system] of order.entries()) {
    if (cancellation.signal.aborted || cleanupUnconfirmed) break;
    const label = index === 0 ? "A" : "B";
    const dir = join(out, label);
    const workspace = join(dir, "workspace");
    await mkdir(dir, { mode: 0o700 });
    await mkdir(workspace, { mode: 0o700 });
    try {
      const stopped = runFixture("stop");
      const before = task === "open" ? stopped : runFixture("start");
      await save(join(dir, "before.json"), before);
      if (task !== "open") {
        assert(
          before.windowVisible &&
            !before.hidden &&
            before.menuCount === 0 &&
            before.submissionCount === 0 &&
            before.name === "" &&
            before.city === "" &&
            before.scrollY === 0 &&
            before.visibleRows.includes("Row 1") &&
            !before.visibleRows.includes("Row 35"),
          "Fixture did not start in the requested state.",
        );
      }
      const registered = runFixture("registration");
      assert.equal(registered.id, target.id, "Fixture registration changed before the trial.");
      assert.equal(before.fixtureId, target.id, "Fixture observation came from a different app.");
      const args = { workspace, model, effort, timeoutMs, prompt, signal: cancellation.signal };
      const dispatched = performance.now();
      const trace: NativeArmTrace =
        system === "codex"
          ? await runInstalledTrial({ ...args, cli })
          : await runSynaraTrial({ ...args, cdpPort: port, instanceHome });
      const adapterElapsedMs = Math.round(performance.now() - dispatched);
      await save(join(dir, "trace.json"), trace);
      cleanupUnconfirmed = trace.issues.some(
        (issue) =>
          issue === "turn-stop-unconfirmed" ||
          issue === "control-revocation-unconfirmed" ||
          issue.toLowerCase().includes("cleanup could not be verified"),
      );
      const after = runFixture("observe");
      await save(join(dir, "after.json"), after);
      let targetEffectObserved = true;
      try {
        execFileSync(
          "node",
          [observer, "receipt", task, join(dir, "before.json"), join(dir, "after.json")],
          { stdio: "pipe", timeout: 15_000 },
        );
      } catch (error) {
        if ((error as { status?: number }).status !== 1) throw error;
        targetEffectObserved = false;
      }
      const freshSameWindowSamples =
        task === "open"
          ? null
          : Boolean(
              before.sampleId &&
              after.sampleId &&
              after.sampleId !== before.sampleId &&
              before.pid === after.pid &&
              before.windowId === after.windowId &&
              before.fixtureId === after.fixtureId,
            );
      await save(join(dir, "timing.json"), { adapterElapsedMs });
      packets[label] = {
        before: publicState(before),
        after: publicState(after),
        targetEffectObserved,
        freshSameWindowSamples,
        ...blindNativeTrace(trace, adapterElapsedMs),
        ...observedNativeToolCalls(trace, system),
      };
      // Preserve completed arms if the other one cannot start.
      await save(join(dir, "judging.json"), packets[label]);
    } finally {
      runFixture("stop");
    }
  }
  await save(join(out, "blind.json"), {
    task,
    model,
    effort,
    interrupted: cancellation.signal.aborted,
    cleanupUnconfirmed,
    arms: packets,
  });
} finally {
  locked.close();
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  if (cancellation.signal.aborted) process.exitCode = 130;
}
console.log(join(out, "blind.json"));
