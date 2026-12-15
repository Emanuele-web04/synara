// Prepare and observe one owned native app. Only the system under test drives its controls.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const [command, directory, beforeFile, afterFile] = process.argv.slice(2);
if (command === "receipt") {
  const task = directory;
  assert(["open", "menu", "type", "scroll", "form"].includes(task), "Unknown task.");
  const [before, after] = await Promise.all(
    [beforeFile, afterFile].map(async (file) => JSON.parse(await readFile(file, "utf8"))),
  );
  assert(before.fixtureId && before.fixtureId === after.fixtureId, "Fixture identities differ.");
  assert(
    after.running &&
      after.pid > 0 &&
      after.windowId > 0 &&
      after.windowVisible &&
      !after.hidden &&
      after.sampleId,
    "No usable fixture window.",
  );
  if (task === "open") {
    assert.equal(before.running, false, "Open must begin with the fixture closed.");
  } else {
    assert(
      before.running &&
        before.windowVisible &&
        !before.hidden &&
        before.pid === after.pid &&
        before.windowId === after.windowId &&
        before.sampleId &&
        before.sampleId !== after.sampleId,
      "Need fresh observations of the same fixture window.",
    );
    assert(
      before.name === "" &&
        before.city === "" &&
        before.menuCount === 0 &&
        before.submissionCount === 0 &&
        before.scrollY === 0 &&
        before.visibleRows.includes("Row 1"),
      "Start each task with a fresh fixture.",
    );
    assert.equal(after.menuCount, task === "menu" ? 1 : 0);
    assert.equal(after.name, ["type", "form"].includes(task) ? "Aster" : "");
    assert.equal(after.city, task === "form" ? "Turin" : "");
    assert.equal(after.submissionCount, task === "form" ? 1 : 0);
    assert.deepEqual(after.submission, task === "form" ? ["Aster", "Turin"] : []);
    if (task === "scroll") {
      assert(
        !before.visibleRows.includes("Row 35") &&
          after.visibleRows.includes("Row 35") &&
          after.scrollY > before.scrollY,
        "Row 35 did not enter the viewport.",
      );
    } else {
      assert.equal(after.scrollY, before.scrollY, "Unexpected scroll.");
    }
  }
  console.log(
    JSON.stringify({ task, outcome: "verified", pid: after.pid, sampleId: after.sampleId }),
  );
  process.exit(0);
}
const prepare = command === "prepare";
assert(process.platform === "darwin", "The native benchmark needs macOS.");
assert(
  prepare || ["registration", "start", "observe", "stop"].includes(command),
  "Use prepare, registration, start, observe or stop.",
);
assert(prepare ? !directory : directory, "Use the directory printed by prepare.");
// LaunchServices may ignore bundles in macOS temporary directories.
const build = fileURLToPath(new URL("../../build", import.meta.url));
if (prepare) await mkdir(build, { recursive: true });
const root = prepare ? await mkdtemp(join(build, "cu-interaction-")) : await realpath(directory);
assert.equal(dirname(root), await realpath(build), "Select this checkout's benchmark fixture.");
const bundle = join(root, "Interaction Bench.app");
const plist = join(bundle, "Contents", "Info.plist");
const executable = join(bundle, "Contents", "MacOS", "fixture");
const execute = (program, args) =>
  execFileSync(program, args, { encoding: "utf8", timeout: 30_000 }).trim();
const checkRegistration = (id) => execute(executable, ["--registered", id, bundle]);
if (prepare) {
  const id = "app.synara.fixture.background-launch." + randomUUID();
  await mkdir(join(bundle, "Contents", "MacOS"), { recursive: true });
  execute("xcrun", [
    "clang",
    "-fobjc-arc",
    "-framework",
    "AppKit",
    "-framework",
    "CoreGraphics",
    fileURLToPath(new URL("BackgroundLaunchFixture.m", import.meta.url)),
    "-o",
    executable,
  ]);
  await writeFile(
    plist,
    `<?xml version="1.0"?><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleExecutable</key><string>fixture</string>
<key>CFBundleName</key><string>Interaction Bench</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSPrincipalClass</key><string>NSApplication</string>
<key>InteractionBenchmark</key><true/></dict></plist>`,
  );
  execute(
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
    ["-f", bundle],
  );
  checkRegistration(id);
  console.log(
    JSON.stringify({ directory: root, bundle, id, session: execute(executable, ["--session"]) }),
  );
} else {
  const id = execute("/usr/bin/plutil", [
    "-extract",
    "CFBundleIdentifier",
    "raw",
    "-o",
    "-",
    plist,
  ]);
  assert(
    /^app\.synara\.fixture\.background-launch\.[\da-f-]{36}$/.test(id),
    "Unknown fixture identity.",
  );
  if (command === "registration") {
    checkRegistration(id);
    console.log(JSON.stringify({ id, bundle }));
    process.exit(0);
  }
  const pids = () =>
    execute(executable, ["--lookup-bundle", id, bundle]).split(/\s+/).filter(Boolean);
  if (command === "stop") {
    execute(executable, ["--terminate-bundle", id, bundle]);
    for (let n = 0; n < 40 && pids().length; n++) await delay(50);
    assert.equal(pids().length, 0, "Fixture did not stop.");
  } else if (command === "start") {
    assert.equal(pids().length, 0, "Stop the previous fixture before setting up a new task.");
    // Fixture setup never drives a control. Behind the lock it enables refusal trials.
    execute("/usr/bin/open", ["-g", "-a", bundle]);
    for (let n = 0; n < 100 && !pids().length; n++) await delay(50);
  }
  const running = pids();
  if (!running.length) {
    assert.notEqual(command, "start", "Fixture failed to open.");
    console.log(
      JSON.stringify({
        fixtureId: id,
        session: execute(executable, ["--session"]),
        running: false,
      }),
    );
  } else {
    assert.equal(running.length, 1, "Ambiguous fixture process.");
    // Nonces bind each read to a new observation inside the exact process.
    let state;
    for (let attempt = 0; attempt < 10 && !state; attempt++) {
      const sampleId = execute(executable, ["--sample", running[0], bundle]);
      for (let i = 0; i < 10; i++) {
        await delay(30);
        const contents = await readFile(join(root, "state.json"), "utf8").catch((e) => {
          if (e.code !== "ENOENT") throw e;
          return null;
        });
        const sample = contents && JSON.parse(contents);
        if (sample && sample.pid === Number(running[0]) && sample.sampleId === sampleId) {
          state = sample;
          break;
        }
      }
    }
    assert(state, "Fixture did not acknowledge a fresh observation.");
    console.log(
      JSON.stringify({
        fixtureId: id,
        session: execute(executable, ["--session"]),
        running: true,
        ...state,
      }),
    );
  }
}
