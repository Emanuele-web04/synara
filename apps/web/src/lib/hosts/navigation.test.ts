import { describe, expect, it } from "vitest";

import {
  normalizeSettingsSection,
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_ITEMS,
  SETTINGS_SECTION_IDS,
} from "~/settingsNavigation";
import { SETTINGS_SEARCH_ENTRIES } from "~/settingsSearchIndex";

describe("the hosts settings pane", () => {
  it("is a known settings section", () => {
    expect(SETTINGS_SECTION_IDS).toContain("connections");
    expect(normalizeSettingsSection("connections")).toBe("connections");
  });

  it("sits in a rendered nav group", () => {
    const item = SETTINGS_NAV_ITEMS.find((entry) => entry.id === "connections")!;

    expect(SETTINGS_NAV_GROUPS.map((group) => group.id)).toContain(item.group);
  });

  // Panels render null while inactive, so the sidebar cannot discover rows at
  // runtime — the index is the only way this pane is searchable.
  it("is searchable", () => {
    const entries = SETTINGS_SEARCH_ENTRIES.filter((entry) => entry.section === "connections");

    expect(entries.length).toBeGreaterThan(0);
    expect(entries.map((entry) => entry.title)).toEqual(
      expect.arrayContaining(["Control this computer", "Control other devices", "SSH"]),
    );
  });

  it("keeps every search entry on a real section", () => {
    for (const entry of SETTINGS_SEARCH_ENTRIES) {
      expect(SETTINGS_SECTION_IDS).toContain(entry.section);
    }
  });
});
