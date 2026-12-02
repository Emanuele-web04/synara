/**
 * Degraded-capability behavior at the backend boundary.
 *
 * The point of the per-capability probe is that one moved symbol costs exactly
 * one feature. These tests drive a real `IosSimulatorBackend` with a stubbed
 * process runner so a broken capability can be simulated without an Xcode that
 * actually broke.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProcessRunResult } from "../processRunner.ts";
import {
  DEVICE_HELPER_BINARY_NAME,
  deviceHelperCacheKey,
  deviceHelperSourceRevision,
} from "@synara/shared/deviceHelperCache";
import { IosSimulatorBackend } from "./IosSimulatorBackend.ts";
import type { HelperClient } from "./helperClient.ts";

/** The real helper sources, whose digest forms part of the cache key. */
const HELPER_SOURCE_DIR = path.resolve(import.meta.dirname, "..", "..", "native", "device-helper");

const DEVICE = "AAAA-1111";

const ok = (stdout: string): ProcessRunResult => ({
  stdout,
  stderr: "",
  code: 0,
  signal: null,
  timedOut: false,
});

const DEVICE_LIST_JSON = JSON.stringify({
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
      { udid: DEVICE, name: "iPhone 17 Pro", state: "Booted", isAvailable: true },
    ],
  },
});

const probePayload = (capabilities: Record<string, unknown>): string =>
  JSON.stringify({
    ok: Object.values(capabilities).every((value) => value === "ok"),
    protocolVersion: 1,
    capabilities,
    toolchain: { xcodeVersion: "26.3", xcodeBuild: "17D1", macOS: "Version 26.3" },
  });

const ALL_OK = {
  framebuffer: "ok",
  hid: "ok",
  accessibility: "ok",
  encoder: "ok",
} as const;

/** A helper whose attach always succeeds; capability gating runs before it. */
class StubHelper {
  readonly running = true;
  private attaching = false;
  get attachedDevice() {
    if (this.attaching) return null;
    return {
      udid: DEVICE,
      pointWidth: 393,
      pointHeight: 852,
      pixelWidth: 1179,
      pixelHeight: 2556,
      scale: 3,
      inputAvailable: true,
      accessibilityAvailable: true,
    };
  }
  start(): void {}
  /** Forced re-attaches, which rebuild the helper's input client. */
  static forcedAttaches = 0;
  async attach(_udid?: string, options: { readonly force?: boolean } = {}) {
    if (options.force) {
      StubHelper.forcedAttaches += 1;
      this.attaching = true;
      await StubHelper.forceAttachGate;
      this.attaching = false;
    }
    return this.attachedDevice!;
  }
  normalize(x: number, y: number) {
    if (!this.attachedDevice) throw new Error("helper attachment is not available");
    return { x, y };
  }
  /** Every helper request, so tests can see how work was split across RPCs. */
  static requests: Array<{ readonly method: string; readonly params: Record<string, unknown> }> =
    [];
  /** Errors the next requests throw, in order. */
  static failures: Error[] = [];
  /** When set, `describe-ui` waits on it, standing in for a slow AX walk. */
  static describeGate: Promise<void> | null = null;
  static moveGate: Promise<void> | null = null;
  static forceAttachGate: Promise<void> | null = null;
  static staleStream = false;
  async request(method: string, params: Record<string, unknown> = {}) {
    StubHelper.requests.push({ method, params });
    if (method === "describe-ui" && StubHelper.describeGate) await StubHelper.describeGate;
    if (method === "touch" && params.phase === "move") await StubHelper.moveGate;
    const failure = StubHelper.failures.shift();
    if (failure) throw failure;
    if (method === "text") return { ok: true, skipped: 0 };
    return { tree: { role: "Application" } };
  }
  async startStream() {
    if (!StubHelper.staleStream) return;
    StubHelper.staleStream = false;
    throw new Error("display has no framebuffer surface");
  }
  async stopStream() {}
  async dispose() {}
}

/**
 * The cache directory name the backend will look for, derived rather than
 * hardcoded so this fixture keeps matching when the helper sources change.
 */
async function capabilityCacheKey(): Promise<string> {
  const sourcesDir = path.join(HELPER_SOURCE_DIR, "Sources");
  const names = await readdir(sourcesDir);
  const files = await Promise.all(
    names.map(async (name) => ({
      name,
      contents: await readFile(path.join(sourcesDir, name), "utf8"),
    })),
  );
  const script = await readFile(path.join(HELPER_SOURCE_DIR, "build.sh"), "utf8");
  const revision = deviceHelperSourceRevision([...files, { name: "build.sh", contents: script }]);
  return deviceHelperCacheKey("Xcode 26.3\nBuild version 17D1", revision)!;
}

/**
 * A backend wired to a cache directory containing a fake helper binary, so
 * `cachedHelperPath()` resolves and the probe runs.
 */
/** Cache directories made by `makeBackend`, removed after each test. */
const cacheRoots: string[] = [];

afterEach(async () => {
  await Promise.all(cacheRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeBackend(
  capabilities: Record<string, unknown>,
  options: {
    /** Overrides the nth `xcodebuild -version` answer (1-based); undefined keeps the default. */
    readonly xcodeVersion?: (call: number) => ProcessRunResult | undefined;
  } = {},
) {
  const cacheRoot = await mkdtemp(path.join(tmpdir(), "synara-capability-"));
  cacheRoots.push(cacheRoot);
  // The directory name must match the key the backend derives, or the cache
  // lookup misses and no probe runs. That key is the stubbed `xcodebuild
  // -version` output plus a digest of the helper sources, so it is derived here
  // the same way rather than hardcoded — a helper change must move the cache.
  const binaryDir = path.join(cacheRoot, await capabilityCacheKey());
  await mkdir(binaryDir, { recursive: true });
  const binaryPath = path.join(binaryDir, DEVICE_HELPER_BINARY_NAME);
  await writeFile(binaryPath, "#!/bin/sh\n");

  const probeCalls: (readonly string[])[] = [];
  let xcodeVersionCalls = 0;

  const backend = new IosSimulatorBackend({
    platform: "darwin",
    helperCacheRoot: cacheRoot,
    makeHelperClient: () => new StubHelper() as unknown as HelperClient,
    run: async (command, args) => {
      // The probe is confined like the real run, so on macOS it arrives as
      // `sandbox-exec ... <binary> --probe`. Match either shape and record the
      // helper's own argv, so this asserts on the probe rather than the wrapper.
      const probeIndex = args.indexOf(binaryPath);
      if (command === binaryPath || (command.endsWith("sandbox-exec") && probeIndex !== -1)) {
        probeCalls.push(command === binaryPath ? args : args.slice(probeIndex + 1));
        return ok(probePayload(capabilities));
      }
      if (command === "xcode-select") return ok("/Applications/Xcode.app/Contents/Developer");
      if (command === "xcodebuild") {
        if (args.includes("-license")) return ok("");
        xcodeVersionCalls += 1;
        return options.xcodeVersion?.(xcodeVersionCalls) ?? ok("Xcode 26.3\nBuild version 17D1");
      }
      if (command === "xcrun") return ok(DEVICE_LIST_JSON);
      return ok("");
    },
  });

  return { backend, probeCalls };
}

describe("availability from the capability probe", () => {
  it("is available when every capability passes", async () => {
    const { backend } = await makeBackend(ALL_OK);

    const availability = await backend.availability();

    expect(availability.kind).toBe("available");
  });

  it("is degraded — not setup-required — when one capability fails", async () => {
    const { backend } = await makeBackend({
      ...ALL_OK,
      accessibility: { missingSymbol: "AXPTranslator" },
    });

    const availability = await backend.availability();

    expect(availability.kind).toBe("degraded");
    if (availability.kind !== "degraded") throw new Error("expected degraded");
    expect(availability.capabilities.filter((capability) => !capability.ok)).toEqual([
      { id: "accessibility", ok: false, missingSymbol: "AXPTranslator", detail: undefined },
    ]);
    expect(availability.toolchain?.xcodeVersion).toBe("26.3");
  });

  it("reuses the helper identity and probe for repeated availability checks and actions", async () => {
    let versionCalls = 0;
    const { backend, probeCalls } = await makeBackend(ALL_OK, {
      xcodeVersion: () => {
        versionCalls += 1;
        return undefined;
      },
    });

    await backend.availability();
    await backend.availability();
    await backend.tap(DEVICE, 10, 10);
    await backend.describeUi(DEVICE);

    // Two availability checks still validate the license; the repeated cache
    // lookups and native actions share one helper identity lookup.
    expect(versionCalls).toBe(3);
    expect(probeCalls).toHaveLength(1);
    expect(probeCalls[0]).toEqual(["--probe"]);
  });
});

describe("input while dtuhidd starts", () => {
  it("retries on the same attachment instead of restarting the warm-up", async () => {
    const { backend } = await makeBackend(ALL_OK);
    StubHelper.requests = [];
    StubHelper.forcedAttaches = 0;
    StubHelper.failures = [
      new Error(
        "1 HID event(s) were not delivered to the simulator: nothing was sent: the simulator's input service (dtuhidd) is still starting; inspect before retry",
      ),
    ];

    await backend.tap(DEVICE, 10, 10);

    expect(StubHelper.requests.filter((request) => request.method === "tap")).toHaveLength(2);
    expect(StubHelper.forcedAttaches).toBe(0);
  });
});

describe("text input", () => {
  it("types long text in chunks that each fit inside one RPC deadline", async () => {
    const { backend } = await makeBackend(ALL_OK);
    StubHelper.requests = [];

    await expect(backend.typeText(DEVICE, "a".repeat(300))).resolves.toEqual({ skipped: 0 });

    // ~36 ms a keystroke against a 15 s deadline: a 300-character string sent
    // whole timed out, and the retry typed it twice.
    const chunks = StubHelper.requests
      .filter((request) => request.method === "text")
      .map((request) => (request.params.text as string).length);
    expect(chunks).toEqual([120, 120, 60]);
  });
});

describe("live touch coalescing", () => {
  it("coalesces queued drag moves to the latest coordinate while preserving down and up", async () => {
    const { backend } = await makeBackend(ALL_OK);
    StubHelper.requests = [];

    await backend.touch(DEVICE, "down", 10, 20);
    // Fire several moves concurrently; only the in-flight move and the latest
    // coalesced position should reach the helper.
    await Promise.all([
      backend.touch(DEVICE, "move", 20, 30),
      backend.touch(DEVICE, "move", 30, 40),
      backend.touch(DEVICE, "move", 40, 50),
      backend.touch(DEVICE, "move", 50, 60),
    ]);
    await backend.touch(DEVICE, "up", 50, 60);

    const touches = StubHelper.requests
      .filter((request) => request.method === "touch")
      .map((request) => request.params);
    expect(touches[0]).toEqual({ phase: "down", x: 10, y: 20 });
    expect(touches.at(-1)).toEqual({ phase: "up", x: 50, y: 60 });
    const moves = touches.filter((entry) => entry.phase === "move");
    expect(moves.length).toBeLessThanOrEqual(2);
    expect(moves.at(-1)).toEqual({ phase: "move", x: 50, y: 60 });
  });
});

describe("live touch lane", () => {
  it("delivers pane touches while an accessibility read is still running", async () => {
    const { backend } = await makeBackend(ALL_OK);
    // Attach first, the way an open pane already has.
    await backend.touch(DEVICE, "down", 1, 1);
    await backend.touch(DEVICE, "up", 1, 1);
    StubHelper.requests = [];

    const gate = Promise.withResolvers<void>();
    StubHelper.describeGate = gate.promise;
    try {
      const read = backend.describeUi(DEVICE);
      await new Promise((resolve) => setTimeout(resolve, 0));

      await backend.touch(DEVICE, "down", 10, 20);
      await backend.touch(DEVICE, "move", 30, 40);
      await backend.touch(DEVICE, "up", 30, 40);

      const touches = StubHelper.requests.filter((request) => request.method === "touch");
      expect(touches.map((request) => request.params.phase)).toEqual(["down", "move", "up"]);
      gate.resolve();
      await read;
    } finally {
      StubHelper.describeGate = null;
      gate.resolve();
    }
  });

  it("keeps a queued release ordered while a stale stream reattaches", async () => {
    const { backend } = await makeBackend(ALL_OK);
    await backend.touch(DEVICE, "down", 10, 20);
    StubHelper.requests = [];
    StubHelper.forcedAttaches = 0;
    const move = Promise.withResolvers<void>();
    const attach = Promise.withResolvers<void>();
    StubHelper.moveGate = move.promise;
    StubHelper.forceAttachGate = attach.promise;
    try {
      const moving = backend.touch(DEVICE, "move", 30, 40);
      await vi.waitFor(() => expect(StubHelper.requests).toHaveLength(1));
      const released = backend.touch(DEVICE, "up", 30, 40);
      const settled = Promise.allSettled([moving, released]);
      StubHelper.staleStream = true;
      const streaming = backend.attachStream(DEVICE, () => {});
      await vi.waitFor(() => expect(StubHelper.forcedAttaches).toBe(1));
      move.resolve();
      await moving;
      expect(StubHelper.requests.map(({ params }) => params.phase)).toEqual(["move"]);
      attach.resolve();
      await streaming;
      expect(await settled).toEqual([
        { status: "fulfilled", value: undefined },
        { status: "fulfilled", value: undefined },
      ]);
      expect(StubHelper.requests.map(({ params }) => params.phase)).toEqual(["move", "up"]);
    } finally {
      move.resolve();
      attach.resolve();
      StubHelper.moveGate = null;
      StubHelper.forceAttachGate = null;
      StubHelper.staleStream = false;
      await backend.dispose();
    }
  });
});

describe("operations backed by a broken capability", () => {
  let backend: IosSimulatorBackend;

  beforeEach(async () => {
    ({ backend } = await makeBackend({
      ...ALL_OK,
      accessibility: { missingSymbol: "AXPTranslator" },
    }));
  });

  it("fails describeUi with the capability and the Xcode that broke it", async () => {
    await expect(backend.describeUi(DEVICE)).rejects.toThrow(
      /Accessibility inspection is unavailable with Xcode 26\.3 \(17D1\).*AXPTranslator/u,
    );
  });

  it("leaves input working when only accessibility is broken", async () => {
    await expect(backend.tap(DEVICE, 10, 10)).resolves.toBeUndefined();
    await expect(backend.typeText(DEVICE, "hello")).resolves.toEqual({ skipped: 0 });
  });
});

describe("hardware buttons", () => {
  it("presses every button the chassis draws", async () => {
    const { backend } = await makeBackend(ALL_OK);

    // Volume reaches the guest as a HID Consumer-page event (page 0x0C,
    // 0xE9/0xEA) rather than an Indigo button source, which is the encoding
    // Simulator.app's own Increase/Decrease Volume menu items use. Verified on
    // a booted iPhone 17 Pro by the volume HUD appearing in the framebuffer.
    for (const button of ["home", "lock", "volume-up", "volume-down"] as const) {
      await expect(backend.pressButton(DEVICE, button)).resolves.toBeUndefined();
    }
  });
});

describe("a broken input path", () => {
  it("fails tap precisely while accessibility keeps working", async () => {
    const { backend } = await makeBackend({
      ...ALL_OK,
      hid: { missingSymbol: "IndigoHIDMessageForButton" },
    });

    await expect(backend.tap(DEVICE, 1, 1)).rejects.toThrow(
      /Touch and keyboard input is unavailable.*IndigoHIDMessageForButton/u,
    );
    await expect(backend.describeUi(DEVICE)).resolves.toMatchObject({ udid: DEVICE });
  });

  it("gates streaming alone on a broken framebuffer capability", async () => {
    // Screenshots run on `simctl io`, so they are deliberately not gated on the
    // helper's framebuffer capability.
    const { backend } = await makeBackend({
      ...ALL_OK,
      framebuffer: { missingSymbol: "SimServiceContext" },
    });

    await expect(backend.attachStream(DEVICE, () => {})).rejects.toThrow(
      /Screen capture is unavailable/u,
    );
  });
});

describe("a transient xcodebuild -version failure", () => {
  /** What `runProcess` reports when `xcodebuild -version` overruns its 20s timeout. */
  const timedOut: ProcessRunResult = {
    stdout: "",
    stderr: "",
    code: null,
    signal: "SIGTERM",
    timedOut: true,
  };

  it("recovers once xcodebuild answers again and the cached helper is still there", async () => {
    // The first `xcodebuild -version` is the one inside the agent's first tap
    // (the capability probe resolving the helper cache key); it times out once.
    const { backend } = await makeBackend(ALL_OK, {
      xcodeVersion: (call) => (call === 1 ? timedOut : undefined),
    });

    // The very same tap then finds the cached helper and works.
    await expect(backend.tap(DEVICE, 10, 10)).resolves.toBeUndefined();

    // Every later xcodebuild call succeeds and the binary is in the cache, so
    // nothing is left to report as broken.
    expect(await backend.availability()).toMatchObject({ kind: "available" });
  });

  it("recovers when the transient failure hit the cache-key probe inside availability", async () => {
    // Call 1 is the license check (fine); call 2 resolves the helper cache key
    // inside the same availability() and fails once.
    const { backend } = await makeBackend(ALL_OK, {
      xcodeVersion: (call) => (call === 2 ? timedOut : undefined),
    });
    await backend.availability();

    expect(await backend.availability()).toMatchObject({ kind: "available" });
    expect(await backend.availability()).toMatchObject({ kind: "available" });
  });
});
