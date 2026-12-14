// FILE: installIdentity.test.ts
// Purpose: Verifies the stable install label that scopes a desktop session cookie.
// Layer: Server auth unit tests.

import { SYNARA_DESKTOP_BUNDLE_ID_ENV } from "@synara/shared/desktopIdentity";
import { afterEach, describe, expect, it, vi } from "vitest";

import { desktopInstallName } from "./installIdentity";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("desktopInstallName", () => {
  it("uses the bundle id's flavor so each app keeps its own cookie", () => {
    expect(desktopInstallName("com.emanueledipietro.synara")).toBe("synara");
    expect(desktopInstallName("com.emanueledipietro.synara.beta")).toBe("beta");
    expect(desktopInstallName("com.emanueledipietro.synara.canary")).toBe("canary");
    expect(desktopInstallName("COM.EmanueleDiPietro.Synara.CUA")).toBe("cua");
  });

  it("reads the shell's own env when no bundle id is passed", () => {
    vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, "com.emanueledipietro.synara.remote");
    expect(desktopInstallName()).toBe("remote");
  });

  it("returns null when nothing names the install, so the port fallback applies", () => {
    vi.stubEnv(SYNARA_DESKTOP_BUNDLE_ID_ENV, "");
    expect(desktopInstallName()).toBeNull();
    expect(desktopInstallName("")).toBeNull();
    expect(desktopInstallName("not a bundle id!!")).toBeNull();
  });
});
