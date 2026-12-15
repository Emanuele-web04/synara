import { describe, expect, it } from "vitest";

import {
  desktopFlavorFromBundleId,
  desktopFlavorFromProtocol,
  isBetaFeatureEnabled,
  TASKS_LIST_VIEW_BETA_FEATURE,
} from "./betaFeatures";
import {
  SYNARA_CANARY_BUNDLE_ID,
  SYNARA_CUA_BUNDLE_ID,
  SYNARA_DEVELOPMENT_BUNDLE_ID,
  SYNARA_PRODUCTION_BUNDLE_ID,
  SYNARA_REMOTE_BUNDLE_ID,
} from "./desktopIdentity";

describe("isBetaFeatureEnabled", () => {
  it("leaves unlisted features enabled everywhere", () => {
    // The list is the whole gate: a feature not present is enabled everywhere,
    // which is also the steady state once a feature is promoted to Stable.
    for (const flavor of [
      "development",
      "canary",
      "cua",
      "remote",
      "unknown",
      "production",
    ] as const) {
      expect(isBetaFeatureEnabled("codex", flavor)).toBe(true);
    }
  });
});

describe("Tasks list view", () => {
  it("stays out of Stable and ships in every pre-release build", () => {
    expect(isBetaFeatureEnabled(TASKS_LIST_VIEW_BETA_FEATURE, "production")).toBe(false);
    for (const flavor of ["development", "canary", "cua", "remote", "unknown"] as const) {
      expect(isBetaFeatureEnabled(TASKS_LIST_VIEW_BETA_FEATURE, flavor)).toBe(true);
    }
  });
});

describe("desktopFlavorFromBundleId", () => {
  it("maps each known bundle id", () => {
    expect(desktopFlavorFromBundleId(SYNARA_PRODUCTION_BUNDLE_ID)).toBe("production");
    expect(desktopFlavorFromBundleId(SYNARA_DEVELOPMENT_BUNDLE_ID)).toBe("development");
    expect(desktopFlavorFromBundleId(SYNARA_CANARY_BUNDLE_ID)).toBe("canary");
    expect(desktopFlavorFromBundleId(SYNARA_CUA_BUNDLE_ID)).toBe("cua");
    expect(desktopFlavorFromBundleId(SYNARA_REMOTE_BUNDLE_ID)).toBe("remote");
  });

  it("trims surrounding whitespace", () => {
    expect(desktopFlavorFromBundleId(` ${SYNARA_REMOTE_BUNDLE_ID} `)).toBe("remote");
  });

  it("no longer recognizes the retired Beta bundle id", () => {
    expect(desktopFlavorFromBundleId("com.emanueledipietro.synara.beta")).toBe("unknown");
  });

  it("returns unknown for blank or unrecognized ids", () => {
    expect(desktopFlavorFromBundleId(undefined)).toBe("unknown");
    expect(desktopFlavorFromBundleId("")).toBe("unknown");
    expect(desktopFlavorFromBundleId("   ")).toBe("unknown");
    expect(desktopFlavorFromBundleId("com.example.other")).toBe("unknown");
  });
});

describe("desktopFlavorFromProtocol", () => {
  it("maps each desktop scheme", () => {
    expect(desktopFlavorFromProtocol("synara-remote:", false)).toBe("remote");
    expect(desktopFlavorFromProtocol("synara-canary:", false)).toBe("canary");
    expect(desktopFlavorFromProtocol("synara-cua:", false)).toBe("cua");
    expect(desktopFlavorFromProtocol("synara:", false)).toBe("production");
  });

  it("treats the synara scheme in a dev build as development", () => {
    expect(desktopFlavorFromProtocol("synara:", true)).toBe("development");
  });

  it("returns unknown for non-desktop protocols and missing values", () => {
    expect(desktopFlavorFromProtocol("http:", false)).toBe("unknown");
    expect(desktopFlavorFromProtocol("https:", true)).toBe("unknown");
    expect(desktopFlavorFromProtocol(undefined, false)).toBe("unknown");
  });
});
