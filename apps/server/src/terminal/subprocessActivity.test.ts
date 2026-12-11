import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as processRunner from "../processRunner";

import {
  captureLinuxProcChildrenMap,
  captureProcessChildrenMap,
  inspectSubprocessActivity,
  type LinuxProcFileSystem,
} from "./subprocessActivity";
import type { ProcessChildrenMap } from "./processTreeKiller";

function buildChildrenMap(
  entries: Array<{ ppid: number; pid: number; command: string }>,
): ProcessChildrenMap {
  const map: ProcessChildrenMap = new Map();
  for (const { ppid, pid, command } of entries) {
    const siblings = map.get(ppid) ?? [];
    siblings.push({ pid, command });
    map.set(ppid, siblings);
  }
  return map;
}

describe("inspectSubprocessActivity", () => {
  it("reports no activity for an idle shell with no children", () => {
    const map = buildChildrenMap([]);
    expect(inspectSubprocessActivity(100, map)).toEqual({
      cliKind: null,
      hasNonProviderSubprocess: false,
      hasProviderDescendant: false,
      hasRunningSubprocess: false,
    });
  });

  it("treats nested shell-only descendants as not running", () => {
    const map = buildChildrenMap([
      { ppid: 100, pid: 200, command: "zsh" },
      { ppid: 200, pid: 300, command: "bash" },
    ]);
    expect(inspectSubprocessActivity(100, map)).toEqual({
      cliKind: null,
      hasNonProviderSubprocess: false,
      hasProviderDescendant: false,
      hasRunningSubprocess: false,
    });
  });

  it("flags a non-provider subprocess as running", () => {
    const map = buildChildrenMap([{ ppid: 100, pid: 200, command: "node build.js" }]);
    expect(inspectSubprocessActivity(100, map)).toEqual({
      cliKind: null,
      hasNonProviderSubprocess: true,
      hasProviderDescendant: false,
      hasRunningSubprocess: true,
    });
  });

  it("detects a provider descendant nested under a wrapper shell", () => {
    const map = buildChildrenMap([
      { ppid: 100, pid: 200, command: "zsh" },
      { ppid: 200, pid: 300, command: "codex" },
    ]);
    expect(inspectSubprocessActivity(100, map)).toEqual({
      cliKind: "codex",
      hasNonProviderSubprocess: false,
      hasProviderDescendant: true,
      hasRunningSubprocess: true,
    });
  });

  it("combines provider and non-provider activity across sibling branches", () => {
    const map = buildChildrenMap([
      { ppid: 100, pid: 200, command: "zsh" },
      { ppid: 200, pid: 300, command: "codex" },
      { ppid: 100, pid: 400, command: "node build.js" },
    ]);

    expect(inspectSubprocessActivity(100, map)).toEqual({
      cliKind: "codex",
      hasNonProviderSubprocess: true,
      hasProviderDescendant: true,
      hasRunningSubprocess: true,
    });
  });

  it("preserves provider and shell semantics for Windows executable names", () => {
    const map = buildChildrenMap([
      {
        ppid: 100,
        pid: 200,
        command: '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo',
      },
      { ppid: 200, pid: 300, command: "C:\\tools\\codex.exe" },
    ]);

    expect(inspectSubprocessActivity(100, map)).toEqual({
      cliKind: "codex",
      hasNonProviderSubprocess: false,
      hasProviderDescendant: true,
      hasRunningSubprocess: true,
    });
  });

  it("inspects multiple terminals against one shared snapshot", () => {
    // A single captured snapshot must yield independent, correct results per
    // terminal — this is the property the per-cycle batching relies on.
    const map = buildChildrenMap([
      { ppid: 100, pid: 200, command: "codex" },
      { ppid: 400, pid: 500, command: "zsh" },
    ]);

    expect(inspectSubprocessActivity(100, map).hasProviderDescendant).toBe(true);
    expect(inspectSubprocessActivity(100, map).cliKind).toBe("codex");
    expect(inspectSubprocessActivity(400, map)).toEqual({
      cliKind: null,
      hasNonProviderSubprocess: false,
      hasProviderDescendant: false,
      hasRunningSubprocess: false,
    });
  });
});

// Real child output makes the snapshot owner enforce its normal capture budget.
describe("captureProcessChildrenMap", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { bytes: 300_000, complete: true },
    { bytes: 9 * 1024 * 1024, complete: false },
  ])(
    "keeps tail activity only for a complete $bytes-byte process table",
    async ({ bytes, complete }) => {
      const runProcess = processRunner.runProcess;
      vi.spyOn(processRunner, "runProcess").mockImplementation((_command, _args, options) =>
        runProcess(
          process.execPath,
          [
            "-e",
            `const row = '100 1 node unrelated.js\\n'; process.stdout.write(row.repeat(Math.ceil(${bytes} / row.length)) + '300 200 node active-build.js\\n')`,
          ],
          options,
        ),
      );

      const snapshot = await captureProcessChildrenMap();
      if (!complete) {
        expect(snapshot).toBeNull();
        return;
      }
      expect(snapshot).not.toBeNull();
      expect(inspectSubprocessActivity(200, snapshot!)).toMatchObject({
        hasRunningSubprocess: true,
        hasNonProviderSubprocess: true,
      });
    },
  );
});

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

// In-memory /proc: `files` maps "<pid>/<file>" to contents; missing entries
// behave like a process that exited mid-scan (ENOENT).
function fakeProc(files: Record<string, string | Error>): LinuxProcFileSystem & {
  reads: string[];
} {
  const reads: string[] = [];
  const pids = new Set(Object.keys(files).map((key) => key.split("/")[0]!));
  return {
    reads,
    readdir: async () => ["self", "sys", ...pids],
    readFile: async (filePath) => {
      const key = filePath.split("/").slice(-2).join("/");
      reads.push(key);
      const value = files[key];
      if (value === undefined) throw errnoError("ENOENT");
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

describe("captureLinuxProcChildrenMap", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads parents from stat and command lines only below the polled terminals", async () => {
    const procRoot = await fs.mkdtemp(path.join(os.tmpdir(), "synara-proc-test-"));
    try {
      const writeProc = async (pid: number, stat: string, cmdline: string) => {
        await fs.mkdir(path.join(procRoot, String(pid)));
        await fs.writeFile(path.join(procRoot, String(pid), "stat"), stat);
        await fs.writeFile(path.join(procRoot, String(pid), "cmdline"), cmdline);
      };
      await writeProc(100, "100 (zsh) S 1 100 100", "zsh\u0000-l\u0000");
      await writeProc(200, "200 (bash) S 1 200 200", "bash\u0000");
      // Comm with spaces and parentheses must still parse ppid=200.
      await writeProc(201, "201 (node (worker)) S 200 200 200", "node\u0000build.js\u0000");
      // A zombie has an empty cmdline; its comm stands in.
      await writeProc(202, "202 (sleep) Z 201 200 200", "");
      await writeProc(300, "300 (unrelated) S 1 300 300", "unrelated\u0000");

      const childrenMap = await captureLinuxProcChildrenMap([100, 200], { procRoot });

      expect(childrenMap).toEqual(
        new Map([
          [200, [{ pid: 201, command: "node build.js" }]],
          [201, [{ pid: 202, command: "sleep" }]],
        ]),
      );
      expect(inspectSubprocessActivity(100, childrenMap!).hasRunningSubprocess).toBe(false);
      expect(inspectSubprocessActivity(200, childrenMap!)).toMatchObject({
        hasRunningSubprocess: true,
        hasNonProviderSubprocess: true,
      });
    } finally {
      await fs.rm(procRoot, { recursive: true, force: true });
    }
  });

  it("does not read command lines of processes outside the polled terminals", async () => {
    const proc = fakeProc({
      "100/stat": "100 (zsh) S 1 100 100",
      "101/stat": "101 (node) S 100 100 100",
      "101/cmdline": "node\u0000codex.js\u0000",
      "300/stat": "300 (other) S 1 300 300",
      "300/cmdline": "other\u0000",
    });

    const childrenMap = await captureLinuxProcChildrenMap([100], { fileSystem: proc });

    expect(childrenMap).toEqual(new Map([[100, [{ pid: 101, command: "node codex.js" }]]]));
    expect(proc.reads.filter((read) => read.endsWith("/cmdline"))).toEqual(["101/cmdline"]);
  });

  it("skips processes that exit between listing and reading", async () => {
    const proc = fakeProc({
      "100/stat": "100 (zsh) S 1 100 100",
      "101/stat": "101 (node) S 100 100 100",
      "102/stat": "102 (vim) S 100 100 100",
      "102/cmdline": "vim\u0000",
      "103/stat": errnoError("ESRCH"),
    });

    // 101 loses its cmdline (ENOENT) and 103 its stat (ESRCH): both are gone.
    expect(await captureLinuxProcChildrenMap([100], { fileSystem: proc })).toEqual(
      new Map([[100, [{ pid: 102, command: "vim" }]]]),
    );
  });

  it.each([
    ["stat", errnoError("EACCES")],
    ["cmdline", errnoError("EIO")],
  ])("returns null instead of a partial tree when %s cannot be read", async (file, error) => {
    const proc = fakeProc({
      "100/stat": "100 (zsh) S 1 100 100",
      "101/stat": "101 (node) S 100 100 100",
      "101/cmdline": "node\u0000build.js\u0000",
      [`101/${file}`]: error,
    });

    expect(await captureLinuxProcChildrenMap([100], { fileSystem: proc })).toBeNull();
  });

  it("returns null for an unrecognized stat line", async () => {
    const proc = fakeProc({ "100/stat": "garbage" });

    expect(await captureLinuxProcChildrenMap([100], { fileSystem: proc })).toBeNull();
  });

  it("returns null and aborts outstanding reads when the deadline passes", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const proc: LinuxProcFileSystem = {
      readdir: async () => ["100", "101"],
      readFile: (_filePath, signal) => {
        signals.push(signal);
        return new Promise<string>(() => {});
      },
    };

    const capture = captureLinuxProcChildrenMap([100], { fileSystem: proc });
    await vi.advanceTimersByTimeAsync(999);
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    expect(await capture).toBeNull();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("caps the number of /proc reads in flight", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const pids = Array.from({ length: 40 }, (_, index) => String(1000 + index));
    const proc: LinuxProcFileSystem = {
      readdir: async () => pids,
      readFile: async (filePath) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        inFlight -= 1;
        const pid = filePath.split("/").at(-2)!;
        return `${pid} (sh) S 1 ${pid} ${pid}`;
      },
    };

    expect(await captureLinuxProcChildrenMap([1000], { fileSystem: proc, concurrency: 8 })).toEqual(
      new Map(),
    );
    expect(maxInFlight).toBe(8);
  });
});
