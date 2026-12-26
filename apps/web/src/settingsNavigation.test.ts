import { isBetaFeatureEnabled, MCP_CONNECTORS_BETA_FEATURE } from "@synara/shared/betaFeatures";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isSettingsSectionAvailable,
  normalizeSettingsSection,
  SETTINGS_NAV_ITEMS,
  SETTINGS_SECTION_IDS,
} from "./settingsNavigation";

describe("settings sections", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("hides Connectors where its Beta feature is off", () => {
    expect(isSettingsSectionAvailable("connectors", () => false)).toBe(false);
    expect(
      isSettingsSectionAvailable(
        "connectors",
        (feature) => feature === MCP_CONNECTORS_BETA_FEATURE,
      ),
    ).toBe(true);
    expect(isSettingsSectionAvailable("integrations", () => false)).toBe(true);
  });

  it("lists Connectors without a Beta badge and allows them on Stable", () => {
    expect(
      isSettingsSectionAvailable("connectors", (feature) =>
        isBetaFeatureEnabled(feature, "production"),
      ),
    ).toBe(true);
    const ids = SETTINGS_NAV_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.toSorted()).toEqual(
      SETTINGS_SECTION_IDS.filter((id) => id !== "quickChat").toSorted(),
    );
    expect(normalizeSettingsSection("connectors")).toBe("connectors");
    expect(SETTINGS_NAV_ITEMS.find((item) => item.id === "connectors")?.badge).toBeUndefined();
  });

  it("offers Quick chat only where its shortcut works", () => {
    expect(normalizeSettingsSection("quickChat")).toBe("general");
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    vi.stubGlobal("window", { desktopBridge: { quickChat: {} } });
    expect(normalizeSettingsSection("quickChat")).toBe("quickChat");
    vi.stubGlobal("navigator", { platform: "Win32" });
    expect(normalizeSettingsSection("quickChat")).toBe("general");
  });

  it("opens Storage from old Worktrees links", () => {
    expect(normalizeSettingsSection("worktrees")).toBe("storage");
  });

  it("falls back to General for unknown sections", () => {
    expect(normalizeSettingsSection("nope")).toBe("general");
    expect(normalizeSettingsSection(undefined)).toBe("general");
  });
});
