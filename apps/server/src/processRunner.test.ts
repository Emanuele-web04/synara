import { describe, expect, it, vi } from "vitest";

import { runProcess } from "./processRunner";

describe("runProcess", () => {
  it("fails when output exceeds max buffer in default mode", async () => {
    await expect(
      runProcess("node", ["-e", "process.stdout.write('x'.repeat(2048))"], { maxBufferBytes: 128 }),
    ).rejects.toThrow("exceeded stdout buffer limit");
  });

  it("truncates output when outputMode is truncate", async () => {
    const result = await runProcess("node", ["-e", "process.stdout.write('x'.repeat(2048))"], {
      maxBufferBytes: 128,
      outputMode: "truncate",
    });

    expect(result.code).toBe(0);
    expect(result.stdout.length).toBeLessThanOrEqual(128);
    expect(result.stdoutTruncated).toBe(true);
    expect(result.stderrTruncated).toBe(false);
  });

  it("does not emit a replacement character when truncation splits UTF-8 output", async () => {
    const result = await runProcess("node", ["-e", "process.stdout.write('ab€cd')"], {
      maxBufferBytes: 4,
      outputMode: "truncate",
    });

    expect(result.stdout).toBe("ab");
    expect(result.stdoutTruncated).toBe(true);
  });

  it("preserves UTF-8 characters split across process chunks and live observers", async () => {
    const stdoutChunks: string[] = [];
    const result = await runProcess(
      "node",
      [
        "-e",
        "process.stdout.write(Buffer.from([0xe2])); setTimeout(() => process.stdout.write(Buffer.from([0x82, 0xac])), 25)",
      ],
      { onStdoutChunk: (chunk) => stdoutChunks.push(chunk) },
    );

    expect(result.stdout).toBe("€");
    expect(stdoutChunks.join("")).toBe("€");
  });

  it("reports live stdout and stderr chunks while retaining the final output", async () => {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const result = await runProcess(
      "node",
      ["-e", "process.stdout.write('out'); process.stderr.write('err')"],
      {
        onStdoutChunk: (chunk) => stdoutChunks.push(chunk),
        onStderrChunk: (chunk) => stderrChunks.push(chunk),
      },
    );

    expect(stdoutChunks.join("")).toBe("out");
    expect(stderrChunks.join("")).toBe("err");
    expect(result.stdout).toBe("out");
    expect(result.stderr).toBe("err");
  });

  it("keeps output observers isolated from the child-process lifecycle", async () => {
    const result = await runProcess("node", ["-e", "process.stdout.write('ok')"], {
      onStdoutChunk: () => {
        throw new Error("observer failed");
      },
    });

    expect(result.stdout).toBe("ok");
    expect(result.code).toBe(0);
  });

  it("rejects without spawning when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      runProcess("node", ["-e", "process.exit(99)"], { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("terminates a running child on abort and clears its later timeout", async () => {
    const controller = new AbortController();
    const running = runProcess("node", ["-e", "setInterval(() => {}, 1_000)"], {
      signal: controller.signal,
      timeoutMs: 150,
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();

    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 150));
  });

  it("keeps timeout failures distinct from explicit aborts", async () => {
    const timedOut = runProcess("node", ["-e", "setInterval(() => {}, 1_000)"], {
      timeoutMs: 30,
    });

    await expect(timedOut).rejects.toMatchObject({
      name: "Error",
      message: expect.stringContaining("timed out"),
    });
  });

  it("keeps the timeout classification when abort arrives after the deadline", async () => {
    const controller = new AbortController();
    const outcome = runProcess("node", ["-e", "setInterval(() => {}, 1_000)"], {
      signal: controller.signal,
      timeoutMs: 30,
    }).catch((error: unknown) => error);

    await new Promise((resolve) => setTimeout(resolve, 60));
    controller.abort();

    expect(await outcome).toMatchObject({
      name: "Error",
      message: expect.stringContaining("timed out"),
    });
  });
});

describe.skipIf(process.platform === "win32")("owned process tree", () => {
  it.each(["timeout", "abort"] as const)("ends what the command started on %s", async (cause) => {
    const controller = new AbortController();
    let grandchild = 0;
    const running = runProcess("/bin/sh", ["-c", "sleep 30 & echo $!; wait"], {
      ownsProcessTree: true,
      signal: controller.signal,
      timeoutMs: cause === "timeout" ? 300 : 20_000,
      onStdoutChunk: (chunk) => {
        grandchild = Number(chunk.trim());
        if (cause === "abort") controller.abort();
      },
    });

    await expect(running).rejects.toThrow(cause === "timeout" ? "timed out" : "aborted");
    expect(grandchild).toBeGreaterThan(1);
    // A killed process stays visible until the system reaps it; a surviving sleep would outlast this.
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow("ESRCH"), 3_000);
  });
});

describe.skipIf(process.platform === "win32")("owned process that ignores SIGTERM", () => {
  it.each(["abort", "output limit"] as const)("is gone before %s settles", async (cause) => {
    const controller = new AbortController();
    let grandchild = 0;
    const running = runProcess(
      "/bin/sh",
      ["-c", '(trap "" TERM; sleep 30) >/dev/null 2>&1 & echo $!; wait'],
      {
        ownsProcessTree: true,
        signal: controller.signal,
        maxBufferBytes: cause === "output limit" ? 1 : undefined,
        onStdoutChunk: (chunk) => {
          grandchild = Number(chunk.trim());
          if (cause === "abort") setTimeout(() => controller.abort(), 100);
        },
      },
    );

    await expect(running).rejects.toThrow(cause === "abort" ? "aborted" : "buffer limit");
    // Shorter than the grace period before SIGKILL, so an early settle fails here.
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow("ESRCH"), 500);
  });
});

describe.skipIf(process.platform === "win32")("cancellation without ps on PATH", () => {
  it.each(["timeout", "abort"] as const)("terminates an owned child on %s", async (cause) => {
    const previousPath = process.env.PATH;
    const controller = new AbortController();
    const started = Date.now();
    let abortTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      process.env.PATH = "/synara-test-no-executables";
      const running = runProcess(process.execPath, ["-e", "setTimeout(() => {}, 4000)"], {
        timeoutMs: cause === "timeout" ? 30 : 5000,
        signal: controller.signal,
      });
      if (cause === "abort") abortTimer = setTimeout(() => controller.abort(), 30);
      await expect(running).rejects.toThrow(cause === "timeout" ? "timed out" : "aborted");
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });
});
