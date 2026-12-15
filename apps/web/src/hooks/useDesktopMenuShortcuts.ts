import { useEffect, useRef } from "react";

import {
  DESKTOP_MENU_SHORTCUT_COMMANDS,
  type DesktopMenuShortcutCommand,
  type DesktopMenuShortcuts,
  type ResolvedKeybindingsConfig,
} from "@synara/contracts";
import {
  resolveKeybindingForCommand,
  shortcutConflictKey,
  type ShortcutMatchContext,
} from "~/keybindings";

const MENU_COMMAND_CONTEXT: Readonly<Record<DesktopMenuShortcutCommand, ShortcutMatchContext>> = {
  "terminal.new": { terminalFocus: true, terminalOpen: true },
  "sidebar.toggle": { terminalFocus: false, terminalOpen: false },
  "browser.toggle": { terminalFocus: false, terminalOpen: false },
};

export function resolveDesktopMenuShortcuts(
  keybindings: ResolvedKeybindingsConfig,
  platform?: string,
): DesktopMenuShortcuts {
  const entries = DESKTOP_MENU_SHORTCUT_COMMANDS.map((command) => {
    const binding = resolveKeybindingForCommand(keybindings, command, {
      context: MENU_COMMAND_CONTEXT[command],
      ...(platform ? { platform } : {}),
    });
    const sharedConditionalChord =
      binding &&
      keybindings.some(
        (rule) =>
          rule.command !== command &&
          rule.whenAst &&
          shortcutConflictKey(rule.shortcut, platform) ===
            shortcutConflictKey(binding.shortcut, platform),
      );
    // Electron accelerators run globally without the renderer's focus or when context, so conditional bindings stay in the renderer.
    const shortcut =
      binding && !binding.whenAst && !sharedConditionalChord
        ? {
            key: binding.shortcut.key,
            metaKey: binding.shortcut.metaKey,
            ctrlKey: binding.shortcut.ctrlKey,
            shiftKey: binding.shortcut.shiftKey,
            altKey: binding.shortcut.altKey,
            modKey: binding.shortcut.modKey,
          }
        : null;
    return [command, shortcut] as const;
  });
  return Object.fromEntries(entries) as DesktopMenuShortcuts;
}

export function useDesktopMenuShortcuts(keybindings: ResolvedKeybindingsConfig | undefined): void {
  const lastReportedRef = useRef<string | null>(null);

  useEffect(() => {
    const setMenuShortcuts = window.desktopBridge?.setMenuShortcuts;
    if (!keybindings || typeof setMenuShortcuts !== "function") return;
    const shortcuts = resolveDesktopMenuShortcuts(keybindings);
    const serialized = JSON.stringify(shortcuts);
    if (serialized === lastReportedRef.current) return;
    lastReportedRef.current = serialized;
    setMenuShortcuts(shortcuts).catch(() => {
      if (lastReportedRef.current === serialized) lastReportedRef.current = null;
    });
  }, [keybindings]);
}
