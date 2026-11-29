import { describe, expect, it } from "vitest";

import {
  BETA_ONLY_FEATURES,
  DESIGN_CANVAS_BETA_FEATURE,
  desktopFlavorFromBundleId,
  desktopFlavorFromProtocol,
  GROUPS_BETA_FEATURE,
  INLINE_VISUALS_BETA_FEATURE,
  isBetaFeatureEnabled,
  MCP_CONNECTORS_BETA_FEATURE,
  NATIVE_EDITOR_BETA_FEATURE,
} from "./betaFeatures";
import {
  SYNARA_BETA_BUNDLE_ID,
  SYNARA_CANARY_BUNDLE_ID,
  SYNARA_CUA_BUNDLE_ID,
  SYNARA_DEVELOPMENT_BUNDLE_ID,
  SYNARA_PRODUCTION_BUNDLE_ID,
  SYNARA_REMOTE_BUNDLE_ID,
} from "./desktopIdentity";

describe("isBetaFeatureEnabled", () => {
  it.each(["inbox", "pull-request-auto-fix", "tasks", "accountProfileSync", "accountInbox"])(
    "offers %s in Stable and Beta",
    (feature) => {
      expect(isBetaFeatureEnabled(feature, "production")).toBe(true);
      expect(isBetaFeatureEnabled(feature, "beta")).toBe(true);
    },
  );

  it("enables Oh My Pi in Stable and all other flavors", () => {
    for (const flavor of [
      "production",
      "development",
      "canary",
      "cua",
      "beta",
      "unknown",
    ] as const) {
      expect(isBetaFeatureEnabled("omp", flavor)).toBe(true);
    }
  });

  it("offers Hubs in Stable and all other flavors", () => {
    for (const flavor of [
      "production",
      "development",
      "canary",
      "cua",
      "beta",
      "unknown",
    ] as const) {
      expect(isBetaFeatureEnabled(GROUPS_BETA_FEATURE, flavor)).toBe(true);
    }
  });

  it("ships Canvas in Stable and every other flavor (Synara Pro gates it, not the flavor)", () => {
    expect(BETA_ONLY_FEATURES).not.toContain(DESIGN_CANVAS_BETA_FEATURE);
    for (const flavor of [
      "production",
      "beta",
      "remote",
      "development",
      "canary",
      "cua",
      "unknown",
    ] as const) {
      expect(isBetaFeatureEnabled(DESIGN_CANVAS_BETA_FEATURE, flavor)).toBe(true);
    }
  });

  it("offers inline visuals in Stable and all other flavors", () => {
    expect(isBetaFeatureEnabled(INLINE_VISUALS_BETA_FEATURE, "production")).toBe(true);
    for (const flavor of ["beta", "remote", "development", "canary", "cua", "unknown"] as const) {
      expect(isBetaFeatureEnabled(INLINE_VISUALS_BETA_FEATURE, flavor)).toBe(true);
    }
  });

  it.each([MCP_CONNECTORS_BETA_FEATURE, NATIVE_EDITOR_BETA_FEATURE])(
    "offers %s in Stable and all other flavors",
    (feature) => {
      for (const flavor of [
        "production",
        "beta",
        "remote",
        "development",
        "canary",
        "cua",
        "unknown",
      ] as const) {
        expect(isBetaFeatureEnabled(feature, flavor)).toBe(true);
      }
    },
  );

  it("enables the rail sidebar layout in both Beta and Stable", () => {
    expect(isBetaFeatureEnabled("sidebarV2", "beta")).toBe(true);
    expect(isBetaFeatureEnabled("sidebarV2", "production")).toBe(true);
  });

  it("enables audio-driven message trails in both Beta and Stable", () => {
    expect(isBetaFeatureEnabled("audio-trail", "beta")).toBe(true);
    expect(isBetaFeatureEnabled("audio-trail", "production")).toBe(true);
  });

  it("leaves unlisted features enabled everywhere", () => {
    // The list is the whole gate: a feature not present is enabled everywhere,
    // which is also the steady state once a feature is promoted to Stable.
    for (const flavor of [
      "development",
      "canary",
      "cua",
      "beta",
      "unknown",
      "production",
    ] as const) {
      expect(isBetaFeatureEnabled("codex", flavor)).toBe(true);
    }
  });
});

describe("desktopFlavorFromBundleId", () => {
  it("maps each known bundle id", () => {
    expect(desktopFlavorFromBundleId(SYNARA_PRODUCTION_BUNDLE_ID)).toBe("production");
    expect(desktopFlavorFromBundleId(SYNARA_DEVELOPMENT_BUNDLE_ID)).toBe("development");
    expect(desktopFlavorFromBundleId(SYNARA_CANARY_BUNDLE_ID)).toBe("canary");
    expect(desktopFlavorFromBundleId(SYNARA_CUA_BUNDLE_ID)).toBe("cua");
    expect(desktopFlavorFromBundleId(SYNARA_BETA_BUNDLE_ID)).toBe("beta");
    expect(desktopFlavorFromBundleId(SYNARA_REMOTE_BUNDLE_ID)).toBe("remote");
  });

  it("trims surrounding whitespace", () => {
    expect(desktopFlavorFromBundleId(` ${SYNARA_BETA_BUNDLE_ID} `)).toBe("beta");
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
    expect(desktopFlavorFromProtocol("synara-beta:", false)).toBe("beta");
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
