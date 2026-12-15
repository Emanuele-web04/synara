import type { KeybindingShortcut } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  isQuickChatAvailable,
  isQuickChatSurfaceSearch,
  quickChatShortcutConflict,
} from "./quickChat";

function chord(key: string, modifiers: Partial<KeybindingShortcut> = {}): KeybindingShortcut {
  return {
    key,
    modKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
  };
}

describe("isQuickChatAvailable", () => {
  it("runs on macOS in every flavor, Stable included", () => {
    expect(isQuickChatAvailable({ platform: "darwin", flavor: "remote" })).toBe(true);
    expect(isQuickChatAvailable({ platform: "darwin", flavor: "development" })).toBe(true);
    expect(isQuickChatAvailable({ platform: "darwin", flavor: "production" })).toBe(true);
    expect(isQuickChatAvailable({ platform: "win32", flavor: "remote" })).toBe(false);
    expect(isQuickChatAvailable({ platform: "linux", flavor: "remote" })).toBe(false);
  });
});

describe("isQuickChatSurfaceSearch", () => {
  it("matches only the quick chat surface parameter", () => {
    expect(isQuickChatSurfaceSearch("?surface=quick-chat")).toBe(true);
    expect(isQuickChatSurfaceSearch("?foo=1&surface=quick-chat")).toBe(true);
    expect(isQuickChatSurfaceSearch("?surface=main")).toBe(false);
    expect(isQuickChatSurfaceSearch("")).toBe(false);
    expect(isQuickChatSurfaceSearch(undefined)).toBe(false);
  });
});

describe("quickChatShortcutConflict", () => {
  it("accepts the default and other free ⌘ / ⌃ chords", () => {
    expect(quickChatShortcutConflict(chord(" ", { modKey: true, shiftKey: true }))).toBeNull();
    expect(quickChatShortcutConflict(chord("k", { metaKey: true, ctrlKey: true }))).toBeNull();
    expect(quickChatShortcutConflict(chord("j", { ctrlKey: true, altKey: true }))).toBeNull();
  });

  it("needs ⌘ or ⌃, because ⌥ and ⇧ chords type characters", () => {
    expect(quickChatShortcutConflict(chord(" ", { altKey: true }))).toMatch(/needs ⌘ or ⌃/);
    expect(quickChatShortcutConflict(chord("k", { altKey: true, shiftKey: true }))).toMatch(
      /needs ⌘ or ⌃/,
    );
    expect(quickChatShortcutConflict(chord("f5"))).toMatch(/needs ⌘ or ⌃/);
  });

  it("refuses chords macOS or almost every app already uses", () => {
    expect(quickChatShortcutConflict(chord(" ", { modKey: true }))).toBe(
      "macOS uses ⌘ Space for Spotlight.",
    );
    expect(quickChatShortcutConflict(chord(" ", { modKey: true, altKey: true }))).toMatch(
      /Finder search/,
    );
    expect(quickChatShortcutConflict(chord(" ", { ctrlKey: true }))).toMatch(/input sources/);
    expect(quickChatShortcutConflict(chord(" ", { ctrlKey: true, altKey: true }))).toMatch(
      /input sources/,
    );
    expect(quickChatShortcutConflict(chord(" ", { metaKey: true, ctrlKey: true }))).toMatch(
      /Emoji/,
    );
    expect(quickChatShortcutConflict(chord("4", { modKey: true, shiftKey: true }))).toMatch(
      /screenshots/,
    );
    expect(quickChatShortcutConflict(chord("c", { modKey: true }))).toMatch(/Copy/);
    expect(quickChatShortcutConflict(chord("tab", { modKey: true }))).toMatch(/switch apps/);
    expect(quickChatShortcutConflict(chord("c", { ctrlKey: true }))).toMatch(/terminal/);
  });
});
