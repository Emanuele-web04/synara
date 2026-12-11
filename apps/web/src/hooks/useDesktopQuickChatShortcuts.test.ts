import {
  type KeybindingShortcut,
  type ResolvedKeybindingRule,
  UNASSIGNED_KEYBINDING_KEY,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  quickChatShortcutProblems,
  resolveDesktopQuickChatShortcuts,
} from "./useDesktopQuickChatShortcuts";

const MAC = "MacIntel";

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

const DEFAULT_CHORD = chord(" ", { modKey: true, shiftKey: true });
const isMac: ResolvedKeybindingRule["whenAst"] = { type: "identifier", name: "isMac" };

describe("resolveDesktopQuickChatShortcuts", () => {
  it("hands over every quick chat shortcut, ignoring its condition", () => {
    const other = chord("k", { metaKey: true, ctrlKey: true });

    expect(
      resolveDesktopQuickChatShortcuts([
        { command: "sidechat.toggle", shortcut: chord("s", { modKey: true, altKey: true }) },
        { command: "quickChat.toggle", shortcut: DEFAULT_CHORD, whenAst: isMac },
        { command: "quickChat.toggle", shortcut: other },
      ]),
    ).toEqual([DEFAULT_CHORD, other]);
  });

  it("hands over nothing once the command is unassigned", () => {
    expect(
      resolveDesktopQuickChatShortcuts([
        { command: "quickChat.toggle", shortcut: chord(UNASSIGNED_KEYBINDING_KEY) },
      ]),
    ).toEqual([]);
  });
});

describe("quickChatShortcutProblems", () => {
  it("names taken chords and passes refusals through", () => {
    const spotlight = chord(" ", { modKey: true });

    expect(
      quickChatShortcutProblems(
        {
          available: true,
          shortcuts: [
            { shortcut: DEFAULT_CHORD, status: "taken" },
            { shortcut: spotlight, status: "refused", reason: "macOS uses ⌘ Space for Spotlight." },
            { shortcut: chord("k", { metaKey: true, ctrlKey: true }), status: "registered" },
          ],
        },
        MAC,
      ),
    ).toEqual(["⇧⌘Space is already used by another app.", "macOS uses ⌘ Space for Spotlight."]);
  });
});
