import { describe, expect, it } from "vitest";

import { HEX_ENGINE_ARTIFACTS } from "./engineManifest";

describe("Hex engine artifact manifest", () => {
  it("pins every content-addressed download to its SHA-256", () => {
    expect(HEX_ENGINE_ARTIFACTS.length).toBeGreaterThan(0);
    for (const artifact of HEX_ENGINE_ARTIFACTS) {
      expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(artifact.url).toContain(`/${artifact.sha256}/`);
      expect(artifact.size).toBeGreaterThan(0);
      if (artifact.executableSha256) {
        expect(artifact.executableSha256).toMatch(/^[0-9a-f]{64}$/u);
      }
    }
  });

  it("gives every target a unique entry", () => {
    expect(new Set(HEX_ENGINE_ARTIFACTS.map((artifact) => artifact.target)).size).toBe(
      HEX_ENGINE_ARTIFACTS.length,
    );
    for (const artifact of HEX_ENGINE_ARTIFACTS) {
      expect(artifact.fileName.length).toBeGreaterThan(0);
    }
  });
});
