import { describe, expect, it } from "vitest";

import {
  type KeybindingCommand,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  type ResolvedKeybindingRule,
  UNASSIGNED_KEYBINDING_KEY,
} from "@synara/contracts";

import { resolveDesktopMenuShortcuts } from "./useDesktopMenuShortcuts";
import { DEFAULT_SHORTCUT_FALLBACKS, resolveShortcutCommand } from "~/keybindings";

const MAC = "MacIntel";
const terminalFocus: KeybindingWhenNode = { type: "identifier", name: "terminalFocus" };
const notTerminalFocus: KeybindingWhenNode = { type: "not", node: terminalFocus };

function mod(key: string, overrides: Partial<KeybindingShortcut> = {}): KeybindingShortcut {
  return {
    key,
    modKey: true,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  };
}

function rule(
  command: KeybindingCommand,
  shortcut: KeybindingShortcut,
  whenAst?: KeybindingWhenNode,
): ResolvedKeybindingRule {
  return whenAst ? { command, shortcut, whenAst } : { command, shortcut };
}

const DEFAULT_MENU_RULES = [
  rule("sidebar.toggle", mod("b"), notTerminalFocus),
  rule("terminal.new", mod("t"), terminalFocus),
  rule("browser.toggle", mod("b", { shiftKey: true }), notTerminalFocus),
];

describe("resolveDesktopMenuShortcuts", () => {
  it("keeps conditional defaults out of the global native menu", () => {
    expect(resolveDesktopMenuShortcuts(DEFAULT_MENU_RULES, MAC)).toEqual({
      "terminal.new": null,
      "sidebar.toggle": null,
      "browser.toggle": null,
    });
  });

  it("reports no accelerator for the shipped sidebar bindings", () => {
    // End to end from the web side: the defaults the renderer actually ships produce a
    // null report, which is what leaves the desktop Toggle Sidebar item accelerator-free.
    expect(
      resolveDesktopMenuShortcuts(DEFAULT_SHORTCUT_FALLBACKS, MAC)["sidebar.toggle"],
    ).toBeNull();
    expect(
      resolveDesktopMenuShortcuts(DEFAULT_SHORTCUT_FALLBACKS, "Linux")["sidebar.toggle"],
    ).toBeNull();
  });

  it("never hands the save chord to the native menu", () => {
    // Mod+S toggles the sidebar outside the editor, but the editor keeps it as save.
    // A native accelerator runs regardless of focus, so it must stay in the renderer.
    const editorFocus: KeybindingWhenNode = { type: "identifier", name: "editorFocus" };
    const keybindings = [
      rule("sidebar.toggle", mod("b"), notTerminalFocus),
      rule("sidebar.toggle", mod("s"), {
        type: "and",
        left: { type: "not", node: editorFocus },
        right: {
          type: "or",
          left: notTerminalFocus,
          right: { type: "identifier", name: "isMac" },
        },
      }),
      rule("editor.file.save", mod("s"), editorFocus),
      rule("terminal.new", mod("t"), terminalFocus),
      rule("browser.toggle", mod("b", { shiftKey: true }), notTerminalFocus),
    ];

    expect(resolveDesktopMenuShortcuts(keybindings, MAC)["sidebar.toggle"]).toBeNull();
    expect(resolveDesktopMenuShortcuts(keybindings, "Linux")["sidebar.toggle"]).toBeNull();
  });

  it("follows a rebinding", () => {
    const keybindings = [...DEFAULT_MENU_RULES, rule("sidebar.toggle", mod("j"))];

    expect(resolveDesktopMenuShortcuts(keybindings, MAC)["sidebar.toggle"]).toEqual(mod("j"));
  });

  it("reports null for an unassigned command instead of restoring its default", () => {
    const keybindings = [
      rule("sidebar.toggle", mod(UNASSIGNED_KEYBINDING_KEY, { modKey: false })),
      rule("terminal.new", mod("t"), terminalFocus),
      rule("browser.toggle", mod("b", { shiftKey: true }), notTerminalFocus),
    ];

    expect(resolveDesktopMenuShortcuts(keybindings, MAC)["sidebar.toggle"]).toBeNull();
  });

  it("reports null when a later rule takes the command's chord", () => {
    const keybindings = [...DEFAULT_MENU_RULES, rule("chat.new", mod("b"), notTerminalFocus)];

    expect(resolveDesktopMenuShortcuts(keybindings, MAC)["sidebar.toggle"]).toBeNull();
  });

  it("copies only the shortcut fields the bridge accepts", () => {
    const keybindings = [
      rule("browser.toggle", { ...mod("o"), extra: true } as KeybindingShortcut),
    ];

    expect(resolveDesktopMenuShortcuts(keybindings, MAC)["browser.toggle"]).toEqual(mod("o"));
  });
  it.each(["Win32", "Linux x86_64", MAC])(
    "leaves a shared conditional chord to contextual dispatch on %s",
    (platform) => {
      const keybindings = [
        rule("chat.new", mod("n"), notTerminalFocus),
        rule("terminal.new", mod("n"), terminalFocus),
      ];
      const event = {
        key: "n",
        metaKey: platform === MAC,
        ctrlKey: platform !== MAC,
        shiftKey: false,
        altKey: false,
      };
      expect(
        resolveShortcutCommand(event, keybindings, {
          platform,
          context: { terminalFocus: false },
        }),
      ).toBe("chat.new");
      expect(
        resolveShortcutCommand(event, keybindings, {
          platform,
          context: { terminalFocus: true },
        }),
      ).toBe("terminal.new");
      expect(resolveDesktopMenuShortcuts(keybindings, platform)["terminal.new"]).toBeNull();
    },
  );
  it("does not promote a shared chord whose winning command changes with focus", () => {
    const keybindings = [
      rule("sidebar.toggle", mod("n")),
      rule("chat.new", mod("n"), terminalFocus),
    ];
    const event = { key: "n", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
    expect(
      resolveShortcutCommand(event, keybindings, {
        platform: "Win32",
        context: { terminalFocus: true },
      }),
    ).toBe("chat.new");
    expect(resolveDesktopMenuShortcuts(keybindings, "Win32")["sidebar.toggle"]).toBeNull();
  });
});
