import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const teardown = vi.hoisted(() => ({ stop: vi.fn<() => Promise<void>>() }));

vi.mock("@synara/shared/processRuntime", () => ({
  spawnProcess: () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null,
      signalCode: null,
    });
    queueMicrotask(() => child.emit("spawn"));
    return child;
  },
}));

vi.mock("./protocolProcessTeardown.ts", () => ({
  createProtocolProcessTeardown: () => teardown.stop,
}));

import { McpStdioTransport } from "./mcpStdioTransport.ts";

async function startedTransport(): Promise<McpStdioTransport> {
  const transport = new McpStdioTransport({ command: "fake-mcp", args: [] });
  await transport.start();
  return transport;
}

describe("McpStdioTransport", () => {
  beforeEach(() => {
    teardown.stop.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports unproven cleanup through onerror instead of rejecting close", async () => {
    teardown.stop.mockRejectedValue(new Error("Provider process tree did not prove exit."));
    const transport = await startedTransport();
    const errors: Error[] = [];
    transport.onerror = (error) => errors.push(error);

    await expect(transport.close()).resolves.toBeUndefined();

    expect(errors.map((error) => error.message)).toEqual(["MCP process cleanup failed."]);
  });

  it("keeps terminate fail-closed so owners retain the handle for retry", async () => {
    const unproven = new Error("Provider process tree did not prove exit.");
    teardown.stop.mockRejectedValue(unproven);
    const transport = await startedTransport();

    await expect(transport.terminate()).rejects.toBe(unproven);
  });

  it("leaves no unhandled rejection when the SDK discards a failing close", async () => {
    teardown.stop.mockRejectedValue(new Error("ps scan failed (SIGPIPE)"));
    const transport = await startedTransport();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      void transport.close();
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      process.off("unhandledRejection", unhandled);
    }

    expect(unhandled).not.toHaveBeenCalled();
  });

  it("resolves close and terminate once cleanup is proven", async () => {
    teardown.stop.mockResolvedValue(undefined);
    const transport = await startedTransport();
    const onerror = vi.fn();
    transport.onerror = onerror;

    await transport.terminate();
    await transport.close();

    expect(teardown.stop).toHaveBeenCalledTimes(2);
    expect(onerror).not.toHaveBeenCalled();
  });
});
