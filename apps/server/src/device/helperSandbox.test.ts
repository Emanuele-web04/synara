import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

import {
  SANDBOX_OPT_OUT_ENV,
  SANDBOX_PROFILE_NAME,
  describeSandboxSuspicion,
  sandboxDisabled,
  sandboxedHelperCommand,
  xcodeAppRoot,
} from "./helperSandbox.ts";

const HELPER_SOURCE_DIR = path.resolve(import.meta.dirname, "..", "..", "native", "device-helper");

const darwin = process.platform === "darwin";

describe("xcodeAppRoot", () => {
  it("climbs from a developer dir to the enclosing app bundle", () => {
    expect(xcodeAppRoot("/Applications/Xcode.app/Contents/Developer")).toBe(
      "/Applications/Xcode.app",
    );
  });

  it("handles a beta or a relocated Xcode, not just /Applications", () => {
    expect(xcodeAppRoot("/Users/me/Xcode-beta.app/Contents/Developer")).toBe(
      "/Users/me/Xcode-beta.app",
    );
  });

  it("leaves CommandLineTools alone, since it has no bundle", () => {
    expect(xcodeAppRoot("/Library/Developer/CommandLineTools")).toBe(
      "/Library/Developer/CommandLineTools",
    );
  });
});

describe("the opt-out", () => {
  it("is off unless explicitly set to something truthy", () => {
    expect(sandboxDisabled({})).toBe(false);
    expect(sandboxDisabled({ [SANDBOX_OPT_OUT_ENV]: "" })).toBe(false);
    expect(sandboxDisabled({ [SANDBOX_OPT_OUT_ENV]: "0" })).toBe(false);
    expect(sandboxDisabled({ [SANDBOX_OPT_OUT_ENV]: "false" })).toBe(false);
  });

  it("is on for the values a user would actually type", () => {
    expect(sandboxDisabled({ [SANDBOX_OPT_OUT_ENV]: "1" })).toBe(true);
    expect(sandboxDisabled({ [SANDBOX_OPT_OUT_ENV]: "true" })).toBe(true);
  });
});

describe("sandboxedHelperCommand", () => {
  const context = {
    binaryPath: "/tmp/helper-cache/synara-device-helper",
    helperSourceDir: HELPER_SOURCE_DIR,
    developerDir: "/Applications/Xcode.app/Contents/Developer",
  };

  it.runIf(darwin)("wraps the helper in sandbox-exec with every parameter bound", async () => {
    const launch = await sandboxedHelperCommand([context.binaryPath, "--probe"], context);

    expect(launch.command).toBe("/usr/bin/sandbox-exec");
    expect(launch.profilePath).toBe(path.join(HELPER_SOURCE_DIR, SANDBOX_PROFILE_NAME));
    for (const name of [
      "HELPER_BUNDLE",
      "USER_HOME",
      "CORESIM_HOME",
      "CORESIM_LOGS",
      "DARWIN_TMP",
      "XCODE_APP",
    ]) {
      expect(launch.args.some((arg) => arg.startsWith(`${name}=`))).toBe(true);
    }
    expect(launch.args.at(-2)).toBe(context.binaryPath);
    expect(launch.args.at(-1)).toBe("--probe");
  });

  it.runIf(darwin)("resolves DARWIN_TMP through symlinks", async () => {
    const launch = await sandboxedHelperCommand([context.binaryPath], context);
    const darwinTmp = launch.args.find((arg) => arg.startsWith("DARWIN_TMP="))?.slice(11);
    expect(darwinTmp).toBeDefined();
    expect(path.isAbsolute(darwinTmp!)).toBe(true);
    if (tmpdir().startsWith("/var/")) expect(darwinTmp).toMatch(/^\/private\/var\//u);
  });

  it("hands back the plain command when the opt-out is set", async () => {
    const launch = await sandboxedHelperCommand([context.binaryPath, "--probe"], {
      ...context,
      env: { [SANDBOX_OPT_OUT_ENV]: "1" },
    });

    expect(launch.command).toBe(context.binaryPath);
    expect(launch.args).toEqual(["--probe"]);
    expect(launch.profilePath).toBeNull();
  });

  it("runs unconfined rather than failing when the profile is missing", async () => {
    const launch = await sandboxedHelperCommand([context.binaryPath], {
      ...context,
      helperSourceDir: "/nonexistent/device-helper",
    });

    expect(launch.command).toBe(context.binaryPath);
    expect(launch.profilePath).toBeNull();
  });
});

describe("describeSandboxSuspicion", () => {
  it("says nothing when the helper was not confined", () => {
    expect(describeSandboxSuspicion(null)).toBe("");
  });
});
