import { describe, expect, it } from "vitest";

import { resolveHyprlandWindowControls, type HyprctlExec } from "./hyprlandWindowControls";

const OWN_PID = 4242;
const HYPRLAND_ENV = { HYPRLAND_INSTANCE_SIGNATURE: "abc_123" };

function client(overrides: Record<string, unknown> = {}) {
  return {
    address: "0x55aa",
    pid: OWN_PID,
    fullscreen: 0,
    workspace: { id: 3, name: "3" },
    ...overrides,
  };
}

function fakeHyprctl(input: {
  activeWindow?: unknown;
  clients?: unknown[];
  luaConfig?: boolean;
  fail?: boolean;
}) {
  const dispatched: string[] = [];
  const exec: HyprctlExec = async (args) => {
    if (input.fail) throw new Error("hyprctl not found");
    const [command, ...rest] = args;
    if (command === "-j" && rest[0] === "activewindow") {
      return JSON.stringify(input.activeWindow ?? {});
    }
    if (command === "-j" && rest[0] === "clients") {
      return JSON.stringify(input.clients ?? []);
    }
    if (command === "dispatch") {
      const expression = rest.join(" ");
      const isLua = expression.startsWith("hl.");
      if (isLua !== (input.luaConfig ?? true)) {
        return "error: unknown dispatcher";
      }
      dispatched.push(expression);
      return "ok";
    }
    throw new Error(`unexpected hyprctl call: ${args.join(" ")}`);
  };
  return { exec, dispatched };
}

function controlsFor(hyprctl: { exec: HyprctlExec }) {
  const controls = resolveHyprlandWindowControls({
    platform: "linux",
    env: HYPRLAND_ENV,
    pid: OWN_PID,
    exec: hyprctl.exec,
  });
  if (!controls) throw new Error("expected Hyprland window controls");
  return controls;
}

describe("resolveHyprlandWindowControls", () => {
  it.each([
    ["darwin", HYPRLAND_ENV],
    ["win32", HYPRLAND_ENV],
    ["linux", {}],
    ["linux", { HYPRLAND_INSTANCE_SIGNATURE: "  " }],
  ] as const)("is unavailable on %s with %j", (platform, env) => {
    expect(
      resolveHyprlandWindowControls({ platform, env, pid: OWN_PID, exec: fakeHyprctl({}).exec }),
    ).toBeNull();
  });
});

describe("Hyprland toggleMaximize", () => {
  it("toggles maximized mode on the app's focused window", async () => {
    const hyprctl = fakeHyprctl({ activeWindow: client() });

    await expect(controlsFor(hyprctl).toggleMaximize()).resolves.toBe(true);

    expect(hyprctl.dispatched).toEqual([
      'hl.dsp.window.fullscreen({ mode = "maximized", action = "toggle", window = "address:0x55aa" })',
    ]);
  });

  it("uses the classic dispatcher when Hyprland runs a hyprlang config", async () => {
    const hyprctl = fakeHyprctl({ activeWindow: client(), luaConfig: false });

    await expect(controlsFor(hyprctl).toggleMaximize()).resolves.toBe(true);

    expect(hyprctl.dispatched).toEqual(["fullscreen 1"]);
  });

  it("leaves a window of another app alone", async () => {
    const hyprctl = fakeHyprctl({ activeWindow: client({ pid: 999 }) });

    await expect(controlsFor(hyprctl).toggleMaximize()).resolves.toBe(false);

    expect(hyprctl.dispatched).toEqual([]);
  });

  it("reports false when hyprctl cannot run", async () => {
    await expect(controlsFor(fakeHyprctl({ fail: true })).toggleMaximize()).resolves.toBe(false);
  });
});

describe("Hyprland minimize", () => {
  it("parks the app's focused window on the minimized special workspace", async () => {
    const hyprctl = fakeHyprctl({ activeWindow: client() });

    await expect(controlsFor(hyprctl).minimize()).resolves.toBe(true);

    expect(hyprctl.dispatched).toEqual([
      'hl.dsp.window.move({ workspace = "special:minimized", follow = false, window = "address:0x55aa" })',
      'hl.dsp.focus({ workspace = "3" })',
    ]);
  });

  it("uses the classic dispatchers when Hyprland runs a hyprlang config", async () => {
    const hyprctl = fakeHyprctl({ activeWindow: client(), luaConfig: false });

    await expect(controlsFor(hyprctl).minimize()).resolves.toBe(true);

    expect(hyprctl.dispatched).toEqual([
      "movetoworkspacesilent special:minimized,address:0x55aa",
      "workspace 3",
    ]);
  });

  it("leaves a window of another app alone", async () => {
    const hyprctl = fakeHyprctl({ activeWindow: client({ pid: 999 }) });

    await expect(controlsFor(hyprctl).minimize()).resolves.toBe(false);

    expect(hyprctl.dispatched).toEqual([]);
  });
});

describe("Hyprland readIsMaximized", () => {
  it.each([
    [0, false],
    [1, true],
    [2, false],
  ])("reads fullscreen mode %i as maximized: %s", async (fullscreen, expected) => {
    const hyprctl = fakeHyprctl({
      clients: [client({ pid: 999, fullscreen: 1 }), client({ fullscreen })],
    });

    await expect(controlsFor(hyprctl).readIsMaximized()).resolves.toBe(expected);
  });

  it("returns null when the app has no Hyprland window", async () => {
    const hyprctl = fakeHyprctl({ clients: [client({ pid: 999 })] });

    await expect(controlsFor(hyprctl).readIsMaximized()).resolves.toBeNull();
  });

  it("returns null when hyprctl cannot run", async () => {
    await expect(controlsFor(fakeHyprctl({ fail: true })).readIsMaximized()).resolves.toBeNull();
  });
});
