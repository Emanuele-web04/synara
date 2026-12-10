import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Effect } from "effect";

import { ThreadId, type CodeModeRun, type CodeModeStreamEvent } from "@synara/contracts";

import { CodeModeService } from "./service.ts";
import {
  CODE_MODE_HOST_FUNCTIONS,
  fullCommandForApproval,
  type CodeModeHostDeps,
} from "./hostFunctions.ts";
import { CodeModeHostCallError } from "./errors.ts";
import { CodeModeRunStore } from "./runStore.ts";
import { codeModeTerminalJobId, CodeModeTerminalJobs } from "./terminalJob.ts";
import { makeCodeModeHostDeps } from "./hostDeps.ts";

interface FakeFiles {
  [relativePath: string]: string;
}

interface FakeDeps {
  readonly deps: Omit<CodeModeHostDeps, "terminal">;
  readonly files: FakeFiles;
  readonly writes: Array<string>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeDeps(input?: {
  readDelayMs?: number;
  initialFiles?: FakeFiles;
  versions?: Record<string, string>;
}): FakeDeps {
  const files: FakeFiles = { ...(input?.initialFiles ?? { "notes.txt": "hello from disk" }) };
  const versions: Record<string, string> = { ...input?.versions };
  const writes: Array<string> = [];
  const deps: Omit<CodeModeHostDeps, "terminal"> = {
    files: {
      read: async ({ relativePath }) => {
        if (input?.readDelayMs) await sleep(input.readDelayMs);
        const contents = files[relativePath];
        if (contents === undefined) throw new Error(`No file ${relativePath}.`);
        return {
          contents,
          bytes: contents.length,
          truncated: false,
          version: versions[relativePath] ?? `v:${contents}`,
        };
      },
      write: async ({ relativePath, contents, expectedVersion }) => {
        if (relativePath.startsWith("..")) throw new Error("outside the workspace");
        if (expectedVersion !== undefined) {
          const current = versions[relativePath] ?? `v:${files[relativePath] ?? ""}`;
          if (files[relativePath] === undefined || current !== expectedVersion) {
            throw new CodeModeHostCallError(
              "Conflict",
              `${relativePath} changed after it was read; read it again.`,
            );
          }
        }
        files[relativePath] = contents;
        versions[relativePath] = `v:${contents}`;
        writes.push(relativePath);
        return { relativePath, bytes: contents.length };
      },
      list: async () =>
        Object.keys(files).map((name) => ({ name, kind: "file" as const, bytes: null })),
    },
    git: {
      run: async ({ args }) =>
        args.includes("--abbrev-ref")
          ? { code: 0, stdout: "main\n", stderr: "" }
          : { code: 0, stdout: " M notes.txt\n", stderr: "" },
    },
    threads: {
      list: async () => [
        { id: "thread_1", title: "First", status: "idle", updatedAt: "2026-01-01T00:00:00.000Z" },
      ],
      get: async (threadId) =>
        threadId === "thread_1"
          ? {
              id: "thread_1",
              title: "First",
              status: "idle",
              updatedAt: "2026-01-01T00:00:00.000Z",
              messageCount: 4,
            }
          : null,
      create: async ({ title }) => ({ id: "thread_new", title }),
    },
  };
  return { deps, files, writes };
}

async function waitFor<T>(
  what: string,
  probe: () => Promise<T | null | undefined | false>,
  timeoutMs = 5_000,
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await probe();
    if (value) return value;
    await sleep(10);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

describe("code mode service", () => {
  const stateDirs: Array<string> = [];
  const services: Array<CodeModeService> = [];

  const makeService = async (
    deps: FakeDeps,
    reuse?: {
      readonly stateDir?: string;
      readonly workspace?: string;
      readonly suspendMaxBytes?: number;
    },
  ) => {
    const stateDir =
      reuse?.stateDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), "synara-codemode-")));
    if (!reuse?.stateDir) stateDirs.push(stateDir);
    const workspace =
      reuse?.workspace ?? (await fs.mkdtemp(path.join(os.tmpdir(), "synara-codemode-ws-")));
    if (!reuse?.workspace) stateDirs.push(workspace);
    const service = new CodeModeService({
      stateDir,
      hostDeps: deps.deps,
      resolveWorkspaceRoot: async () => workspace,
      ...(reuse?.suspendMaxBytes !== undefined ? { suspendMaxBytes: reuse.suspendMaxBytes } : {}),
    });
    services.push(service);
    await service.initialize();
    return { service, stateDir, workspace };
  };

  afterEach(async () => {
    for (const service of services.splice(0)) {
      await service.shutdown().catch(() => undefined);
    }
    for (const dir of stateDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects new programs that exceed the UTF-8 byte budget", async () => {
    const { service } = await makeService(fakeDeps());
    const prefix = "/*";
    const suffix = "*/\nreturn 1;";
    const maxBytes = service.catalog().programMaxBytes;
    const smallEnough =
      prefix + "é".repeat(Math.floor((maxBytes - prefix.length - suffix.length) / 2));
    const allowed =
      smallEnough + "a".repeat(maxBytes - Buffer.byteLength(smallEnough + suffix)) + suffix;
    const oversized = prefix + "é" + allowed.slice(prefix.length);

    expect(Buffer.byteLength(allowed)).toBe(maxBytes);
    expect(oversized.length).toBeLessThan(maxBytes);
    const request = { clientRunId: "byte-limited-run", code: oversized };
    await expect(service.start(request)).rejects.toThrow(/program.*bytes/i);
    expect(await service.list(1)).toEqual([]);

    const allowedRequest = { ...request, code: allowed };
    const started = await service.start(allowedRequest);
    expect((await service.start(allowedRequest)).id).toBe(started.id);
  });

  it("runs a program to completion, streaming console logs and a structured value", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const events: Array<CodeModeStreamEvent> = [];
    service.subscribe((event) => events.push(event));

    const started = await service.start({
      code: `
        console.log("reading notes");
        const notes = await files.read("notes.txt");
        const status = await git.status();
        console.log("status", status.branch);
        return { text: notes.contents, bytes: notes.bytes, branch: status.branch };
      `,
    });

    const finished = await waitFor("the run to finish", async () => {
      const run = await service.get(started.id);
      return run.status === "completed" || run.status === "failed" ? run : null;
    });

    expect(finished.error).toBeNull();
    expect(finished.value).toEqual({
      kind: "object",
      json: { text: "hello from disk", bytes: 15, branch: "main" },
      preview: "{3 keys}",
    });
    expect(finished.logs.map((entry) => entry.text)).toEqual(["reading notes", "status main"]);
    const logEvents = events.filter((event) => event.type === "log");
    expect(logEvents.length).toBe(2);
    const hostCalls = events.filter(
      (event) => event.type === "host-call" && event.call.status === "finished",
    );
    expect(hostCalls.map((event) => (event.type === "host-call" ? event.call.name : ""))).toEqual([
      "files.read",
      "git.status",
    ]);
  });

  it("holds a mutating call for approval, then resumes the parked run in a new process", async () => {
    const deps = fakeDeps();
    const first = await makeService(deps);
    const started = await first.service.start({
      code: `await files.write("out.txt", "written by the program"); return "done";`,
    });

    const waiting = await waitFor("the approval prompt", async () => {
      const run = await first.service.get(started.id);
      return run.approvals.some((entry) => entry.status === "pending") ? run : null;
    });
    const pending = waiting.approvals.find((entry) => entry.status === "pending");
    expect(pending?.name).toBe("files.write");
    expect(pending?.summary).toContain("out.txt");
    // Nothing ran before consent.
    expect(deps.files["out.txt"]).toBeUndefined();

    // The server goes away while the run waits on the host function.
    await first.service.shutdown();
    const interrupted = await first.service.get(started.id);
    expect(interrupted.status).toBe("interrupted");
    expect(interrupted.resumable).toBe(true);

    // A fresh process over the same state directory picks the run back up.
    const second = await makeService(deps, { stateDir: first.stateDir });
    const resumed = await second.service.resume(started.id);
    expect(resumed.status).toBe("running");

    const answered = await waitFor("the approval to be re-asked", async () => {
      const run = await second.service.get(started.id);
      const request = run.approvals.find((entry) => entry.status === "pending");
      return request ?? null;
    });
    await second.service.approve(started.id, answered.requestId, "accept");

    const finished = await waitFor("the resumed run to finish", async () => {
      const run = await second.service.get(started.id);
      return run.status === "completed" || run.status === "failed" ? run : null;
    });
    expect(finished.error).toBeNull();
    expect(finished.value?.json).toBe("done");
    expect(deps.files["out.txt"]).toBe("written by the program");
    // The call ran exactly once despite the restart.
    expect(deps.writes).toEqual(["out.txt"]);
  });

  it("suspends mid host call, survives a restart, and resumes to the same result", async () => {
    const deps = fakeDeps({ readDelayMs: 400, initialFiles: { "notes.txt": "durable text" } });
    const first = await makeService(deps);
    const started = await first.service.start({
      code: `
        const first = await git.status();
        const notes = await files.read("notes.txt");
        return { branch: first.branch, text: notes.contents, total: first.branch.length + notes.bytes };
      `,
    });

    await waitFor("the slow host call to start", async () => {
      const run = await first.service.get(started.id);
      return run.pendingHostCall?.name === "files.read" ? run : null;
    });

    // Shutdown suspends the interpreter while the read is in flight.
    await first.service.shutdown();
    const parked = await first.service.get(started.id);
    expect(parked.status).toBe("interrupted");
    expect(parked.resumable).toBe(true);

    const second = await makeService(deps, { stateDir: first.stateDir });
    await second.service.resume(started.id);
    const finished = await waitFor("the resumed run to finish", async () => {
      const run = await second.service.get(started.id);
      return run.status === "completed" || run.status === "failed" ? run : null;
    });

    expect(finished.error).toBeNull();
    expect(finished.value).toEqual({
      kind: "object",
      json: { branch: "main", text: "durable text", total: 16 },
      preview: "{3 keys}",
    });
  });

  it("refuses a declined call to the program without running it", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const started = await service.start({
      code: `await files.write("blocked.txt", "nope"); return "unreachable";`,
    });
    const waiting = await waitFor("the approval prompt", async () => {
      const run = await service.get(started.id);
      return run.approvals.find((entry) => entry.status === "pending") ?? null;
    });
    await service.approve(started.id, waiting.requestId, "decline");
    const failed = await waitFor("the run to fail", async () => {
      const run = await service.get(started.id);
      return run.status === "failed" ? run : null;
    });
    expect(failed.error?.kind).toBe("Declined");
    expect(deps.files["blocked.txt"]).toBeUndefined();
  });

  it("cancels a waiting run and does not leave it resumable", async () => {
    const deps = fakeDeps({ readDelayMs: 5_000 });
    const { service } = await makeService(deps);
    const started = await service.start({ code: `await files.read("notes.txt"); return 1;` });
    await waitFor("the read to start", async () => {
      const run = await service.get(started.id);
      return run.pendingHostCall ? run : null;
    });
    const cancelled = await service.cancel(started.id);
    expect(cancelled.status).toBe("cancelled");
    const settled = await waitFor("the cancel to settle", async () => {
      const run = await service.get(started.id);
      return run.status === "cancelled" ? run : null;
    });
    expect(settled.resumable).toBe(false);
  });

  it("persists cancellation before acknowledging a retry queued behind a failed write", async () => {
    const { service, stateDir } = await makeService(fakeDeps({ readDelayMs: 5_000 }));
    const started = await service.start({ code: `await files.read("notes.txt");` });
    await waitFor(
      "the file read to start",
      async () => (await service.get(started.id)).pendingHostCall,
    );

    const originalWrite = CodeModeRunStore.prototype.writeRun;
    const writeFailure = new Error("Could not write the cancelled run.");
    let cancellationWrites = 0;
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const write = vi
      .spyOn(CodeModeRunStore.prototype, "writeRun")
      .mockImplementation(async function (this: CodeModeRunStore, record) {
        if (record.id === started.id && record.status === "cancelled") {
          cancellationWrites += 1;
          if (cancellationWrites === 1) throw writeFailure;
          await writeGate;
        }
        await originalWrite.call(this, record);
      });
    let retryFinished = false;
    const first = service.cancel(started.id);
    const retry = service.cancel(started.id).then((run) => {
      retryFinished = true;
      return run;
    });
    try {
      await expect(first).rejects.toBe(writeFailure);
      await waitFor("the next cancelled record write", async () => cancellationWrites >= 2);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(retryFinished).toBe(false);
      releaseWrite();
      expect(await retry).toMatchObject({ status: "cancelled", resumable: false });
      expect(await new CodeModeRunStore(stateDir).readRun(started.id)).toMatchObject({
        status: "cancelled",
      });
    } finally {
      releaseWrite();
      await Promise.allSettled([first, retry]);
      write.mockRestore();
    }
  });

  it("cancels only the approval owned by the exact run id", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const first = await service.start({
      clientRunId: "job",
      code: `await files.write("first.txt", "first");`,
    });
    const second = await service.start({
      clientRunId: "job:other",
      code: `await files.write("second.txt", "second");`,
    });
    await waitFor("the first approval", async () =>
      (await service.get(first.id)).approvals.find((entry) => entry.status === "pending"),
    );
    const approval = await waitFor("the second approval", async () =>
      (await service.get(second.id)).approvals.find((entry) => entry.status === "pending"),
    );

    expect((await service.cancel(first.id)).status).toBe("cancelled");
    await service.approve(second.id, approval.requestId, "accept");
    await waitFor("the second run to finish", async () => {
      const run = await service.get(second.id);
      return run.status === "completed" || run.status === "failed" ? run : null;
    });
    expect((await service.get(second.id)).status).toBe("completed");
    expect(deps.writes).toEqual(["second.txt"]);
  });

  it("reports a syntax error at once and never starts a run", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const run: CodeModeRun = await service.start({ code: "return (" });
    expect(run.status).toBe("failed");
    expect(run.error?.kind).toBeTruthy();
    expect(run.logs).toEqual([]);
  });

  it("starts the same request once under concurrent calls and keeps its identity after restart", async () => {
    const deps = fakeDeps();
    const first = await makeService(deps);
    const events: CodeModeStreamEvent[] = [];
    const unsubscribe = first.service.subscribe((event) => events.push(event));
    const request = { clientRunId: "durable:run", code: "return 4;" };
    try {
      const [a, b] = await Promise.all([
        first.service.start(request),
        first.service.start(request),
      ]);
      expect(a.id).toBe(b.id);
      expect(
        events.filter((event) => event.type === "run-changed" && event.run.status === "running"),
      ).toHaveLength(1);
      await expect(first.service.start({ ...request, code: "return 5;" })).rejects.toThrow(
        /different request/,
      );
      await first.service.shutdown();
      const second = await makeService(deps, {
        stateDir: first.stateDir,
        workspace: first.workspace,
      });
      const replay = await second.service.start(request);
      expect(replay.id).toBe(request.clientRunId);
      expect(replay.createdAt).toBe(a.createdAt);
    } finally {
      unsubscribe();
    }
  });

  it("keeps distinct ids that shared a legacy filename separate on disk", async () => {
    const deps = fakeDeps();
    const first = await makeService(deps);
    await first.service.start({ clientRunId: "same:file", code: "return 1;" });
    await first.service.start({ clientRunId: "same_file", code: "return 2;" });
    await first.service.shutdown();

    const second = await makeService(deps, {
      stateDir: first.stateDir,
      workspace: first.workspace,
    });
    expect((await second.service.get("same:file")).code).toBe("return 1;");
    expect((await second.service.get("same_file")).code).toBe("return 2;");
    expect((await second.service.list(20)).map((run) => run.id).toSorted()).toEqual([
      "same:file",
      "same_file",
    ]);
  });

  it("runs a terminal command through the durable job runner after approval", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const started = await service.start({
      code: `const result = await terminal.run("echo hello-from-the-repl"); return result;`,
    });
    const request = await waitFor("the terminal approval", async () => {
      const run = await service.get(started.id);
      return run.approvals.find((entry) => entry.status === "pending") ?? null;
    });
    await service.approve(started.id, request.requestId, "accept");
    const finished = await waitFor(
      "the command to finish",
      async () => {
        const run = await service.get(started.id);
        return run.status === "completed" || run.status === "failed" ? run : null;
      },
      20_000,
    );
    expect(finished.error).toBeNull();
    expect(finished.value?.json).toMatchObject({
      command: "echo hello-from-the-repl",
      exitCode: 0,
      stdout: "hello-from-the-repl\n",
      stderr: "",
      timedOut: false,
    });
  }, 30_000);

  it("keeps a terminal job running across a restart and reads its result back", async () => {
    const deps = fakeDeps();
    const first = await makeService(deps);
    // The job cannot finish before the restart: it waits for a marker this test
    // creates after the second process has resumed the run, so the assertions
    // never race a fast command (CI's shell is faster than a laptop's).
    const marker = path.join(first.workspace, "release.marker");
    const started = await first.service.start({
      code: `const result = await terminal.run("while [ ! -f release.marker ]; do sleep 1; done; echo finished-after-restart"); return result.stdout;`,
    });
    const request = await waitFor("the terminal approval", async () => {
      const run = await first.service.get(started.id);
      return run.approvals.find((entry) => entry.status === "pending") ?? null;
    });
    await first.service.approve(started.id, request.requestId, "accept");
    await waitFor("the job to start", async () => {
      const run = await first.service.get(started.id);
      return run.pendingHostCall?.name === "terminal.run" ? run : null;
    });

    await first.service.shutdown();
    const parked = await first.service.get(started.id);
    expect(parked.status).toBe("interrupted");
    expect(parked.resumable).toBe(true);

    const second = await makeService(deps, {
      stateDir: first.stateDir,
      workspace: first.workspace,
    });
    await second.service.resume(started.id);
    await fs.writeFile(marker, "go");
    const finished = await waitFor(
      "the resumed run to read the job result",
      async () => {
        const run = await second.service.get(started.id);
        return run.status === "completed" || run.status === "failed" ? run : null;
      },
      30_000,
    );
    expect(finished.error).toBeNull();
    expect(finished.value?.json).toBe("finished-after-restart\n");
  }, 40_000);

  it("refuses a decision from a client that is not watching code-mode events", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const started = await service.start({
      code: `await files.write("guarded.txt", "x"); return 1;`,
    });
    const request = await waitFor("the approval prompt", async () => {
      const run = await service.get(started.id);
      return run.approvals.find((entry) => entry.status === "pending") ?? null;
    });

    // An RPC client that never subscribed to codeMode.events is not the audience
    // the card reached, so its answer is refused.
    await expect(
      service.approve(started.id, request.requestId, "accept", { clientId: 7 }),
    ).rejects.toThrow(/not watching code-mode events/);
    expect(deps.files["guarded.txt"]).toBeUndefined();

    const stopOlderStream = service.beginWatching(7);
    const stopCurrentStream = service.beginWatching(7);
    stopOlderStream();
    stopOlderStream();
    const accepted = await service.approve(started.id, request.requestId, "accept", {
      clientId: 7,
    });
    expect(accepted.approvals.find((entry) => entry.requestId === request.requestId)?.status).toBe(
      "accepted",
    );
    stopCurrentStream();
    await expect(
      service.approve(started.id, request.requestId, "accept", { clientId: 7 }),
    ).rejects.toThrow(/not watching code-mode events/);
  });

  it("refuses a decision taken in another conversation", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const started = await service.start({
      code: `await files.write("threaded.txt", "x"); return 1;`,
      threadId: "thread_owner",
    });
    const request = await waitFor("the approval prompt", async () => {
      const run = await service.get(started.id);
      return run.approvals.find((entry) => entry.status === "pending") ?? null;
    });
    await expect(
      service.approve(started.id, request.requestId, "accept", { threadId: "thread_other" }),
    ).rejects.toThrow(/another conversation/);
    expect(deps.files["threaded.txt"]).toBeUndefined();
    const accepted = await service.approve(started.id, request.requestId, "accept", {
      threadId: "thread_owner",
    });
    expect(accepted.threadId).toBe("thread_owner");
  });

  it("scopes code-mode events to their conversation", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const unthreadedEvents: Array<CodeModeStreamEvent> = [];
    const ownerEvents: Array<CodeModeStreamEvent> = [];
    const otherEvents: Array<CodeModeStreamEvent> = [];
    service.subscribe((event) => unthreadedEvents.push(event));
    const ownerThreadId = ThreadId.makeUnsafe("thread_owner");
    const otherThreadId = ThreadId.makeUnsafe("thread_other");
    service.subscribe((event) => ownerEvents.push(event), { threadId: ownerThreadId });
    service.subscribe((event) => otherEvents.push(event), { threadId: otherThreadId });
    const mentions = (events: ReadonlyArray<CodeModeStreamEvent>, runId: string) =>
      events.some((event) =>
        event.type === "run-changed" ? event.run.id === runId : event.runId === runId,
      );

    const threaded = await service.start({
      code: `console.log("thread scoped"); return 1;`,
      threadId: "thread_owner",
    });
    await waitFor("the threaded run to finish", async () => {
      const run = await service.get(threaded.id);
      return run.status === "completed" ? run : null;
    });
    expect(mentions(ownerEvents, threaded.id)).toBe(true);
    expect(mentions(unthreadedEvents, threaded.id)).toBe(false);
    expect(mentions(otherEvents, threaded.id)).toBe(false);

    const unthreaded = await service.start({ code: `console.log("repl scoped"); return 1;` });
    await waitFor("the unthreaded run to finish", async () => {
      const run = await service.get(unthreaded.id);
      return run.status === "completed" ? run : null;
    });
    expect(mentions(unthreadedEvents, unthreaded.id)).toBe(true);
    expect(mentions(ownerEvents, unthreaded.id)).toBe(false);
    expect(mentions(otherEvents, unthreaded.id)).toBe(false);
  });

  it("accepts a threaded decision only from a client watching that thread", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const started = await service.start({
      code: `await files.write("thread-watch.txt", "x"); return 1;`,
      threadId: "thread_owner",
    });
    const request = await waitFor("the approval prompt", async () => {
      const run = await service.get(started.id);
      return run.approvals.find((entry) => entry.status === "pending") ?? null;
    });

    const stopWrongScope = service.beginWatching(7, ThreadId.makeUnsafe("thread_other"));
    await expect(
      service.approve(started.id, request.requestId, "accept", {
        clientId: 7,
        threadId: "thread_owner",
      }),
    ).rejects.toThrow(/not watching code-mode events for this run/);
    stopWrongScope();
    expect(deps.files["thread-watch.txt"]).toBeUndefined();

    const stopRightScope = service.beginWatching(7, ThreadId.makeUnsafe("thread_owner"));
    const accepted = await service.approve(started.id, request.requestId, "accept", {
      clientId: 7,
      threadId: "thread_owner",
    });
    expect(accepted.approvals.find((entry) => entry.requestId === request.requestId)?.status).toBe(
      "accepted",
    );
    stopRightScope();
  });

  it("shows the whole command on the approval card", async () => {
    const deps = fakeDeps();
    const { service } = await makeService(deps);
    const command = `echo ${"a".repeat(200)} && echo done`;
    const started = await service.start({
      code: `await terminal.run(${JSON.stringify(command)});`,
    });
    const request = await waitFor("the terminal approval", async () => {
      const run = await service.get(started.id);
      return run.approvals.find((entry) => entry.status === "pending") ?? null;
    });
    expect(request.summary).toContain(command);
    expect(fullCommandForApproval(command)).toBe(command);
    await service.cancel(started.id);
  }, 20_000);

  it("rejects a terminal command that cannot be shown in full", async () => {
    const { service } = await makeService(fakeDeps());
    const command = "echo " + "a".repeat(4_000);
    const start = await service.start({
      code: "await terminal.run(" + JSON.stringify(command) + ");",
    });
    const failed = await waitFor("the oversized terminal command failure", async () => {
      const run = await service.get(start.id);
      return run.status === "failed" ? run : null;
    });
    expect(failed.error?.message).toContain("4,000-character approval");
    expect(failed.approvals).toEqual([]);
  });

  it("fails a guarded write when the file changed while the run was suspended", async () => {
    const deps = fakeDeps({ initialFiles: { "notes.txt": "first" } });
    const { service } = await makeService(deps);
    const started = await service.start({
      code: `
        const before = await files.read("notes.txt");
        await files.write("notes.txt", "second", { expectedVersion: before.version });
        return "wrote";
      `,
    });
    const request = await waitFor("the write approval", async () => {
      const run = await service.get(started.id);
      return run.approvals.find((entry) => entry.status === "pending") ?? null;
    });
    // Another writer wins the race while the program waits for consent.
    deps.files["notes.txt"] = "someone else";
    await service.approve(started.id, request.requestId, "accept");
    const failed = await waitFor("the guarded write to fail", async () => {
      const run = await service.get(started.id);
      return run.status === "failed" ? run : null;
    });
    expect(failed.error?.kind).toBe("Conflict");
    expect(deps.files["notes.txt"]).toBe("someone else");
    expect(deps.writes).toEqual([]);
  });

  it("keeps the server's secrets out of a command's environment", async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "synara-codemode-env-"));
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "synara-codemode-envw-"));
    stateDirs.push(stateDir, workspace);
    const jobs = new CodeModeTerminalJobs(stateDir);
    process.env.SYNARA_TEST_SECRET = "leaked-value";
    try {
      const { jobId } = await jobs.start({
        jobId: "env",
        cwd: workspace,
        command: `printf '%s|%s' "\${SYNARA_TEST_SECRET:-none}" "\${PATH:+has-path}"`,
        timeoutMs: 30_000,
      });
      const result = await jobs.wait(jobId, new AbortController().signal);
      expect(result.status).toBe("exited");
      expect(result.stdout).toBe("none|has-path");
      expect(result.stdout).not.toContain("leaked-value");
    } finally {
      delete process.env.SYNARA_TEST_SECRET;
    }
  }, 30_000);

  it("launches a duplicate terminal job once and preserves its actual shell exit", async () => {
    const { stateDir, workspace } = await makeService(fakeDeps());
    const first = new CodeModeTerminalJobs(stateDir);
    const second = new CodeModeTerminalJobs(stateDir);
    const command = "echo once >> work-count";
    const input = { jobId: "stable-job", command, cwd: workspace, timeoutMs: 20_000 };
    await Promise.all([first.start(input), second.start(input)]);
    const signal = AbortSignal.timeout(25_000);
    const result = await second.wait(input.jobId, signal);
    expect(result).toMatchObject({ status: "exited", exitCode: 0 });
    expect((await fs.readFile(path.join(workspace, "work-count"), "utf8")).trim()).toBe("once");
    await expect(second.start({ ...input, command: "echo other" })).rejects.toThrow(
      /different command/,
    );
  }, 30_000);

  it("records a terminal timeout after the original backend stops waiting", async () => {
    const { stateDir, workspace } = await makeService(fakeDeps());
    const first = new CodeModeTerminalJobs(stateDir);
    const command = `"${process.execPath}" -e "setTimeout(() => {}, 20000)"`;
    const job = await first.start({ jobId: "deadline", command, cwd: workspace, timeoutMs: 1_500 });
    const second = new CodeModeTerminalJobs(stateDir);
    expect(await second.wait(job.jobId, AbortSignal.timeout(10_000))).toMatchObject({
      status: "timed-out",
      exitCode: null,
      timedOut: true,
    });
  }, 15_000);

  it.each([false, true])(
    "cancels a detached terminal job when the REPL snapshot could not be saved (legacy record: %s)",
    async (legacy) => {
      const deps = fakeDeps();
      const first = await makeService(deps, { suspendMaxBytes: 1 });
      const command = `"${process.execPath}" -e "setTimeout(() => {}, 30000)"`;
      const started = await first.service.start({
        code: `await terminal.run(${JSON.stringify(command)});`,
      });
      const request = await waitFor("terminal approval", async () => {
        const run = await first.service.get(started.id);
        return run.approvals.find((entry) => entry.status === "pending") ?? null;
      });
      await first.service.approve(started.id, request.requestId, "accept");
      const pending = await waitFor("the detached terminal job", async () => {
        const run = await first.service.get(started.id);
        return run.pendingHostCall?.name === "terminal.run" ? run.pendingHostCall : null;
      });
      const jobId = codeModeTerminalJobId(started.id, pending.key);
      const jobs = new CodeModeTerminalJobs(first.stateDir);
      try {
        await first.service.shutdown();
        if (legacy) {
          const store = new CodeModeRunStore(first.stateDir);
          const record = await store.readRun(started.id);
          if (!record) throw new Error("Expected a persisted Code Mode run");
          await store.writeRun({ ...record, pendingHostCall: null });
        }
        const second = await makeService(deps, {
          stateDir: first.stateDir,
          workspace: first.workspace,
        });
        const interrupted = await second.service.get(started.id);
        expect(interrupted.status).toBe("interrupted");
        expect(interrupted.resumable).toBe(false);
        expect(await jobs.read(jobId)).toMatchObject({ status: "running" });
        expect(interrupted.pendingHostCall?.key ?? null).toBe(legacy ? null : pending.key);

        expect((await second.service.cancel(started.id)).status).toBe("cancelled");
        expect(await jobs.wait(jobId, AbortSignal.timeout(6_000))).toMatchObject({
          status: "interrupted",
          exitCode: null,
        });
      } finally {
        await jobs.cancel(jobId);
        await jobs.wait(jobId, AbortSignal.timeout(6_000));
      }
    },
    20_000,
  );

  it("cancels a live terminal job from a replacement backend", async () => {
    const { stateDir, workspace } = await makeService(fakeDeps());
    const first = new CodeModeTerminalJobs(stateDir);
    const command = `"${process.execPath}" -e "setTimeout(() => {}, 20000)"`;
    const job = await first.start({
      jobId: "cancelled",
      command,
      cwd: workspace,
      timeoutMs: 20_000,
    });
    const second = new CodeModeTerminalJobs(stateDir);
    await second.cancel(job.jobId);
    expect(await second.wait(job.jobId, AbortSignal.timeout(10_000))).toMatchObject({
      status: "interrupted",
      exitCode: null,
    });
  }, 15_000);

  it("keeps a terminal run retryable when its cancellation marker cannot be written", async () => {
    const { service, stateDir } = await makeService(fakeDeps());
    const command = `"${process.execPath}" -e "setTimeout(() => {}, 20000)"`;
    const started = await service.start({
      code: `await terminal.run(${JSON.stringify(command)});`,
    });
    const approval = await waitFor("terminal approval", async () => {
      const run = await service.get(started.id);
      return run.approvals.find((entry) => entry.status === "pending");
    });
    const jobId = codeModeTerminalJobId(started.id, approval.key);
    const jobs = new CodeModeTerminalJobs(stateDir);
    const wait = vi.spyOn(CodeModeTerminalJobs.prototype, "wait");
    const cancel = vi.spyOn(CodeModeTerminalJobs.prototype, "cancel");
    try {
      await service.approve(started.id, approval.requestId, "accept");
      const signal = await waitFor(
        "the terminal job waiter",
        async () => wait.mock.calls.find(([id]) => id === jobId)?.[1],
      );
      const writeFailure = new Error("Could not write the terminal cancellation marker.");
      cancel.mockRejectedValueOnce(writeFailure);
      await expect(service.cancel(started.id)).rejects.toBe(writeFailure);
      expect(signal.aborted).toBe(false);
      expect(await service.get(started.id)).toMatchObject({
        status: "waiting",
        pendingHostCall: { key: approval.key, name: "terminal.run" },
      });

      expect(await service.cancel(started.id)).toMatchObject({
        status: "cancelled",
        resumable: false,
      });
      expect(await jobs.wait(jobId, AbortSignal.timeout(6_000))).toMatchObject({
        status: "interrupted",
        exitCode: null,
      });
    } finally {
      wait.mockRestore();
      cancel.mockRestore();
      await jobs.cancel(jobId);
      await jobs.wait(jobId, AbortSignal.timeout(6_000));
    }
  }, 15_000);

  it("honors a cancellation marker when its terminal job starts late", async () => {
    const { stateDir, workspace } = await makeService(fakeDeps());
    const jobs = new CodeModeTerminalJobs(stateDir);
    const jobId = "late-cancelled-job";
    await jobs.cancel(jobId);
    await jobs.start({
      jobId,
      cwd: workspace,
      command: `"${process.execPath}" -e "process.exit(0)"`,
      timeoutMs: 5_000,
    });
    expect(await jobs.wait(jobId, AbortSignal.timeout(6_000))).toMatchObject({
      status: "interrupted",
      exitCode: null,
    });
  }, 15_000);

  it("marks every mutating host function as approval-gated and every read as free", () => {
    const policies = Object.fromEntries(
      CODE_MODE_HOST_FUNCTIONS.map((entry) => [entry.name, entry.policy]),
    );
    expect(policies).toEqual({
      "files.read": "read-only",
      "files.write": "mutating",
      "files.list": "read-only",
      "git.status": "read-only",
      "git.diff": "read-only",
      "terminal.run": "mutating",
      "threads.list": "read-only",
      "threads.get": "read-only",
      "threads.create": "mutating",
    });
  });
});

describe("code mode workspace confinement", () => {
  it("forwards a guarded write's expectedVersion to the workspace file system", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "synara-codemode-guard-"));
    try {
      const seen: Array<Record<string, unknown>> = [];
      const deps = makeCodeModeHostDeps({
        files: {
          readFile: () =>
            Effect.succeed({
              relativePath: "a.txt",
              contents: "x",
              truncated: false,
              version: "sha256:abc",
              encoding: "utf8",
              lineEnding: "lf",
            }),
          writeFile: (input: Record<string, unknown>) => {
            seen.push(input);
            return Effect.succeed({ relativePath: "a.txt", version: "sha256:def" });
          },
        } as never,
        git: { execute: () => Promise.reject(new Error("unused")) } as never,
        readModel: async () => ({ threads: [] }),
        dispatchThreadCreate: async () => {},
      });
      const read = await deps.files.read({ cwd: root, relativePath: "a.txt" });
      expect(read.version).toBe("sha256:abc");
      if (read.version === null) throw new Error("a read must report a version");
      await deps.files.write({
        cwd: root,
        relativePath: "a.txt",
        contents: "y",
        expectedVersion: read.version,
      });
      expect(seen[0]?.expectedVersion).toBe("sha256:abc");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("refuses files.list outside the workspace root", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "synara-codemode-root-"));
    try {
      const deps = makeCodeModeHostDeps({
        files: {
          readFile: () => {
            throw new Error("unused");
          },
          writeFile: () => {
            throw new Error("unused");
          },
        } as never,
        git: { execute: () => Promise.reject(new Error("unused")) } as never,
        readModel: async () => ({ threads: [] }),
        dispatchThreadCreate: async () => {},
      });
      await expect(deps.files.list({ cwd: root, relativePath: "../" })).rejects.toMatchObject({
        kind: "OutsideWorkspace",
      });
      await fs.mkdir(path.join(root, "src"));
      await fs.writeFile(path.join(root, "package.json"), "{}");
      const listed = await deps.files.list({ cwd: root, relativePath: "." });
      expect(listed).toEqual([
        { name: "src", kind: "directory", bytes: null },
        { name: "package.json", kind: "file", bytes: 2 },
      ]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
