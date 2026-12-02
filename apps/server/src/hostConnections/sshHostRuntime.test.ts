import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bootstrap = vi.hoisted(() => ({
  ensureSshHost: vi.fn(),
  copySshRuntime: vi.fn(),
  restartSshHost: vi.fn(),
}));
const transport = vi.hoisted(() => ({ writeSshRoute: vi.fn(async () => {}) }));

vi.mock("./sshBootstrap", () => ({ ...bootstrap, SSH_RUNTIME_UPLOAD_TIMEOUT_MS: 60_000 }));
vi.mock("./sshTransport", async (original) => ({
  ...(await original<typeof import("./sshTransport")>()),
  sshControllerEnabled: () => true,
  readSshRoute: async () => ({ alias: "sandbox", port: 50_000, version: "1.0.0" }),
  writeSshRoute: transport.writeSshRoute,
}));

import { makeSshHostRuntime } from "./sshHostRuntime";

const host = {
  id: "host-1",
  environmentId: "env-1",
  ownerUserId: "user-1",
  kind: "ssh-managed",
} as Parameters<ReturnType<typeof makeSshHostRuntime>["route"]>[0];

function runtime() {
  return makeSshHostRuntime({
    config: { host: "127.0.0.1", publicUrl: undefined, secretsDir: "/secrets", stateDir: "/state" },
    desktopVersion: "1.1.0",
    readBinding: async () => ({
      controllerEnvironmentId: "controller",
      accountAuthority: "https://account.test",
      userId: "user-1",
      organizationId: "org-1",
    }),
    upgradeDelayMs: 0,
  });
}

beforeEach(() => {
  bootstrap.ensureSshHost.mockReset();
  bootstrap.copySshRuntime.mockReset();
  bootstrap.restartSshHost.mockReset();
  transport.writeSshRoute.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("makeSshHostRuntime", () => {
  it("copies a newer runtime once in the background and reports it ready for a restart", async () => {
    bootstrap.ensureSshHost.mockResolvedValue({ running: "1.0.0", preferredInstalled: false });
    bootstrap.copySshRuntime.mockResolvedValue(undefined);
    const ssh = runtime();

    await ssh.route(host, AbortSignal.timeout(1_000));
    await ssh.route(host, AbortSignal.timeout(1_000));
    expect(ssh.versions()).toEqual([
      { hostId: "host-1", running: "1.0.0", updateReady: false, updating: true },
    ]);
    await vi.waitFor(() => expect(ssh.versions()[0]?.updating).toBe(false));

    expect(bootstrap.copySshRuntime).toHaveBeenCalledTimes(1);
    expect(transport.writeSshRoute).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ version: "1.1.0" }),
    );
    expect(ssh.versions()[0]?.updateReady).toBe(true);
  });

  it("does not retry an upgrade that failed this session", async () => {
    bootstrap.ensureSshHost.mockResolvedValue({ running: "1.0.0", preferredInstalled: false });
    bootstrap.copySshRuntime.mockRejectedValue(new Error("no published runtime"));
    const ssh = runtime();

    await ssh.route(host, AbortSignal.timeout(1_000));
    await vi.waitFor(() => expect(ssh.versions()[0]?.updating).toBe(false));
    await ssh.route(host, AbortSignal.timeout(1_000));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(bootstrap.copySshRuntime).toHaveBeenCalledTimes(1);
  });

  it("restarts onto the desktop version and records what now runs", async () => {
    bootstrap.restartSshHost.mockResolvedValue({ running: "1.1.0", preferredInstalled: true });
    const ssh = runtime();
    await ssh.restart(host, AbortSignal.timeout(1_000));
    expect(bootstrap.restartSshHost).toHaveBeenCalledWith(
      expect.objectContaining({ alias: "sandbox" }),
      expect.any(String),
      "1.1.0",
      expect.any(AbortSignal),
    );
    expect(ssh.versions()).toEqual([
      { hostId: "host-1", running: "1.1.0", updateReady: false, updating: false },
    ]);
  });
});
