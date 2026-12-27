import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  LAST_ROUTE_THREAD,
  WORKSPACES_DIR,
  ensureWorkspaces,
  seed,
  writeWindowState,
} from "./builds.mjs";
import { sleep } from "./cdp.mjs";
import { dismissAnnouncements, openThreadFromSidebar } from "./drive.mjs";
import {
  BENCH_ROOT,
  assertIsolatedHome,
  attachMainPage,
  freePort,
  launchDesktop,
  quitDesktop,
} from "./launch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RESOURCE_ROOT = join(BENCH_ROOT, "resources");
export const DIFF_WORKSPACE = join(WORKSPACES_DIR, "proj-01");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed\n${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

const clone = (from, to) => run("cp", ["-c", "-R", from, to]);

export function usageBinary() {
  const source = join(HERE, "proc-usage.c");
  const binary = join(RESOURCE_ROOT, "proc-usage");
  if (!existsSync(binary) || statSync(binary).mtimeMs < statSync(source).mtimeMs) {
    mkdirSync(RESOURCE_ROOT, { recursive: true });
    run("xcrun", ["clang", "-O2", "-o", binary, source]);
  }
  return binary;
}

const held = new Set();
process.on("exit", () => {
  for (const lock of held) rmSync(lock, { force: true });
});

/** Runs `use` in one of `slots` machine-wide measuring slots; a crashed holder's slot is taken over. */
export async function withSlot(slots, log, use) {
  const { slot, lock } = await acquireSlot(slots, log);
  held.add(lock);
  try {
    return await use(slot);
  } finally {
    held.delete(lock);
    rmSync(lock, { force: true });
  }
}

async function acquireSlot(slots, log) {
  mkdirSync(RESOURCE_ROOT, { recursive: true });
  let announced = false;
  while (true) {
    for (let slot = 1; slot <= slots; slot += 1) {
      const lock = join(RESOURCE_ROOT, `slot-${slot}.lock`);
      try {
        const file = openSync(lock, "wx");
        writeFileSync(file, String(process.pid));
        closeSync(file);
        return { slot, lock };
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const owner = Number(readFileSync(lock, "utf8"));
        try {
          if (owner > 0) process.kill(owner, 0);
        } catch {
          rmSync(lock, { force: true });
        }
      }
    }
    if (!announced) log("waiting for a free measuring slot");
    announced = true;
    await sleep(2000);
  }
}

const slotPaths = (slot, part) => {
  const root = join(RESOURCE_ROOT, `slot-${slot}`, part);
  return { root, home: join(root, "home"), profile: join(root, "profile") };
};

/** HOME is inside the data root, so provider transcripts and shell profiles of this Mac never change a reading. */
export function resourceLaunchOptions(paths, backendInspectPort, mainInspectPort) {
  const userHome = join(paths.root, "user-home");
  return {
    extraEnv: {
      HOME: userHome,
      PATH: `${join(paths.root, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      SHELL: "/bin/zsh",
      BENCH_BACKEND_INSPECT_PORT: String(backendInspectPort),
    },
    extraArgs: [
      `--inspect=127.0.0.1:${mainInspectPort}`,
      "--use-mock-keychain",
      "--disable-backgrounding-occluded-windows",
      "-r",
      join(HERE, "bench-preload.cjs"),
    ],
  };
}

function writeProviderSettings(paths) {
  const file = join(paths.home, "userdata/settings.json");
  mkdirSync(dirname(file), { recursive: true });
  const current = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const disabled = Object.fromEntries(
    ["claudeAgent", "antigravity", "grok", "droid", "cursor", "opencode", "pi", "omp", "devin"].map(
      (provider) => [provider, { enabled: false }],
    ),
  );
  const codex = {
    enabled: true,
    binaryPath: join(paths.root, "bin/codex"),
    homePath: join(paths.root, "user-home/codex-home"),
  };
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        ...current,
        onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
        providers: { ...current.providers, ...disabled, codex },
      },
      null,
      2,
    )}\n`,
  );
}

function prepareDiffWorkspace() {
  const marker = join(DIFF_WORKSPACE, ".bench-diff-ready");
  if (existsSync(marker)) return;
  const line = (file, index, version) =>
    `export const item_${file}_${index} = { id: ${index}, version: ${version}, label: "row ${file}-${index}" };\n`;
  const body = (file, version) =>
    Array.from({ length: 400 }, (_, index) =>
      line(file, index, version && index % 4 === 0 ? version : 0),
    ).join("");
  const write = (version) => {
    for (let file = 0; file < 60; file += 1) {
      writeFileSync(join(DIFF_WORKSPACE, `src/module-${file}.ts`), body(file, version));
    }
  };
  write(0);
  run("git", ["-C", DIFF_WORKSPACE, "add", "-A"]);
  run("git", [
    "-C",
    DIFF_WORKSPACE,
    "-c",
    "user.name=bench",
    "-c",
    "user.email=bench@example.invalid",
    "commit",
    "-qm",
    "modules",
  ]);
  write(1);
  writeFileSync(marker, "");
}

async function settleLaunch(build, paths, drive) {
  writeWindowState(paths.home);
  const app = launchDesktop({
    buildDir: build.dir,
    home: paths.home,
    profile: paths.profile,
    debugPort: await freePort(),
    ...resourceLaunchOptions(paths, await freePort(), await freePort()),
  });
  try {
    const { session } = await attachMainPage(app);
    await sleep(5000);
    const dismissed = await dismissAnnouncements(session, { quietMs: 5000 });
    if (drive) await drive(session);
    await sleep(1500);
    session.close();
    return dismissed.length;
  } finally {
    await quitDesktop(app);
  }
}

/** First-run state is keyed by the data home's path, so every slot has its own template. */
export async function resourceHome(build, slot, log) {
  const template = slotPaths(slot, "template");
  const active = slotPaths(slot, "active");
  assertIsolatedHome(active.root);
  if (!existsSync(join(template.root, "ready"))) {
    log(`slot ${slot}: creating the seeded data home`);
    rmSync(template.root, { recursive: true, force: true });
    rmSync(active.root, { recursive: true, force: true });
    ensureWorkspaces(12);
    prepareDiffWorkspace();
    for (const part of ["bin", "user-home/codex-home"]) {
      mkdirSync(join(active.root, part), { recursive: true });
    }
    const provider = join(active.root, "bin/codex");
    copyFileSync(join(HERE, "resource-codex-fixture.mjs"), provider);
    chmodSync(provider, 0o755);
    writeFileSync(join(active.root, "user-home/.zshrc"), "");
    writeProviderSettings(active);
    await settleLaunch(build, active);
    seed(build, active.home, { realisticThreads: true });
    writeProviderSettings(active);
    await settleLaunch(build, active, (session) =>
      openThreadFromSidebar(session, LAST_ROUTE_THREAD),
    );
    for (let launch = 0; launch < 5; launch += 1) {
      if ((await settleLaunch(build, active)) === 0) break;
    }
    clone(active.root, template.root);
    writeFileSync(join(template.root, "ready"), "");
  }
  rmSync(active.root, { recursive: true, force: true });
  clone(template.root, active.root);
  writeWindowState(active.home);
  return active;
}
