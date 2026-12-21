import { describe, expect, it } from "vitest";

import { PROVIDER_DESCRIPTORS } from "@synara/shared/providerMetadata";
import { isBetaFeatureEnabled } from "@synara/shared/betaFeatures";

import { codeEditorEngine, visibleProviderDescriptors } from "./betaFeatures";

describe("visibleProviderDescriptors", () => {
  it("respects a disabled provider feature", () => {
    const visible = visibleProviderDescriptors((feature) => feature !== "omp");
    expect(visible.some((d) => d.kind === "omp")).toBe(false);
    expect(visible.map((d) => d.kind)).toEqual(
      PROVIDER_DESCRIPTORS.filter((d) => d.kind !== "omp").map((d) => d.kind),
    );
  });

  it("hides Mistral Vibe in Stable and offers it in development", () => {
    const stable = visibleProviderDescriptors((feature) =>
      isBetaFeatureEnabled(feature, "production"),
    );
    expect(stable.some((descriptor) => descriptor.kind === "mistralVibe")).toBe(false);
    expect(stable).toEqual(PROVIDER_DESCRIPTORS.filter((d) => d.kind !== "mistralVibe"));

    const development = visibleProviderDescriptors((feature) =>
      isBetaFeatureEnabled(feature, "development"),
    );
    expect(development).toEqual(PROVIDER_DESCRIPTORS);
  });
});

describe("codeEditorEngine", () => {
  it("uses the native engine in Stable and all other flavors", () => {
    for (const flavor of [
      "production",
      "remote",
      "canary",
      "cua",
      "development",
      "unknown",
    ] as const) {
      expect(codeEditorEngine((feature) => isBetaFeatureEnabled(feature, flavor))).toBe("native");
    }
  });
});
