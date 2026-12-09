import { describe, expect, it, vi } from "vitest";

import {
  isGnomeDesktop,
  parseGnomeButtonLayout,
  readLinuxWindowButtonLayout,
} from "./linuxWindowButtonLayout";

describe("parseGnomeButtonLayout", () => {
  it.each([
    ["appmenu:minimize,maximize,close", [], ["minimize", "maximize", "close"]],
    ["appmenu:close", [], ["close"]],
    [":close", [], ["close"]],
    ["close,minimize,maximize:", ["close", "minimize", "maximize"], []],
    ["close:appmenu", ["close"], []],
    ["icon,menu:spacer,minimize,spacer,close", [], ["minimize", "close"]],
    [" close , maximize : minimize ", ["close", "maximize"], ["minimize"]],
    ["close:close,minimize", ["close"], ["minimize"]],
    ["appmenu:", [], []],
    [":", [], []],
  ])("parses %j", (raw, left, right) => {
    expect(parseGnomeButtonLayout(raw)).toEqual({ left, right });
  });

  it("unwraps the quoted value gsettings prints", () => {
    expect(parseGnomeButtonLayout("'appmenu:close'\n")).toEqual({ left: [], right: ["close"] });
    expect(parseGnomeButtonLayout("'close,minimize:'")).toEqual({
      left: ["close", "minimize"],
      right: [],
    });
  });

  it.each([[""], ["   "], ["''"], ["close"], ["a:b:c"], ["close:minimize:maximize"]])(
    "rejects malformed layout %j",
    (raw) => {
      expect(parseGnomeButtonLayout(raw)).toBeNull();
    },
  );

  it("rejects values that are not strings", () => {
    expect(parseGnomeButtonLayout(undefined)).toBeNull();
    expect(parseGnomeButtonLayout(null)).toBeNull();
    expect(parseGnomeButtonLayout(42)).toBeNull();
  });
});

describe("isGnomeDesktop", () => {
  it.each([
    ["GNOME", true],
    ["ubuntu:GNOME", true],
    ["GNOME-Classic:GNOME", true],
    ["KDE", false],
    ["X-Cinnamon", false],
    ["", false],
    [undefined, false],
  ])("detects %j as GNOME: %s", (value, expected) => {
    expect(isGnomeDesktop({ XDG_CURRENT_DESKTOP: value })).toBe(expected);
  });
});

describe("readLinuxWindowButtonLayout", () => {
  const gnome = { XDG_CURRENT_DESKTOP: "GNOME" };

  it("reads button-layout through gsettings on GNOME", async () => {
    const exec = vi.fn(async () => "'appmenu:close'\n");
    await expect(
      readLinuxWindowButtonLayout({ platform: "linux", env: gnome, exec }),
    ).resolves.toEqual({ left: [], right: ["close"] });
    expect(exec).toHaveBeenCalledWith(["get", "org.gnome.desktop.wm.preferences", "button-layout"]);
  });

  it("does not run gsettings outside GNOME on Linux", async () => {
    const exec = vi.fn(async () => "'appmenu:close'");
    await expect(
      readLinuxWindowButtonLayout({ platform: "linux", env: { XDG_CURRENT_DESKTOP: "KDE" }, exec }),
    ).resolves.toBeNull();
    await expect(
      readLinuxWindowButtonLayout({ platform: "win32", env: gnome, exec }),
    ).resolves.toBeNull();
    expect(exec).not.toHaveBeenCalled();
  });

  it("falls back to null when gsettings fails or prints an unusable value", async () => {
    const missing = vi.fn(async () => {
      throw Object.assign(new Error("spawn gsettings ENOENT"), { code: "ENOENT" });
    });
    await expect(
      readLinuxWindowButtonLayout({ platform: "linux", env: gnome, exec: missing }),
    ).resolves.toBeNull();
    const garbage = vi.fn(async () => "No such schema “org.gnome.desktop.wm.preferences”");
    await expect(
      readLinuxWindowButtonLayout({ platform: "linux", env: gnome, exec: garbage }),
    ).resolves.toBeNull();
  });
});
