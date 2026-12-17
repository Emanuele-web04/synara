// FILE: useDesktopQuickChatShortcuts.ts
// Purpose: Hand the `quickChat.toggle` shortcuts to the desktop, which registers them
//          system-wide, and say when one could not be taken.
// Layer: Web-to-desktop lifecycle bridge
// Exports: resolveDesktopQuickChatShortcuts, quickChatShortcutProblems, useDesktopQuickChatShortcuts

import type {
  DesktopQuickChatShortcuts,
  DesktopQuickChatState,
  ResolvedKeybindingsConfig,
} from "@synara/contracts";
import { useEffect, useRef } from "react";

import { toastManager } from "~/components/ui/toast";
import { t } from "~/i18n";
import { formatShortcutLabel, isUnassignedKeybinding } from "~/keybindings";

/** Every shortcut of the quick chat command, in rule order; empty when it is unassigned. */
export function resolveDesktopQuickChatShortcuts(
  keybindings: ResolvedKeybindingsConfig,
): DesktopQuickChatShortcuts {
  return keybindings
    .filter((rule) => rule.command === "quickChat.toggle" && !isUnassignedKeybinding(rule))
    .map(({ shortcut }) => ({
      key: shortcut.key,
      metaKey: shortcut.metaKey,
      ctrlKey: shortcut.ctrlKey,
      shiftKey: shortcut.shiftKey,
      altKey: shortcut.altKey,
      modKey: shortcut.modKey,
    }));
}

/** One line per shortcut the desktop could not register, for the user to act on. */
export function quickChatShortcutProblems(
  state: DesktopQuickChatState,
  platform?: string,
): string[] {
  return state.shortcuts.flatMap((entry) => {
    const label = formatShortcutLabel(entry.shortcut, platform);
    if (entry.status === "taken") return [t("common:quickChat_shortcutTaken", { shortcut: label })];
    if (entry.status === "refused") return entry.reason ? [entry.reason] : [];
    return [];
  });
}

/**
 * Reports the quick chat shortcuts whenever they change. A no-op on the web build, in
 * desktops without the quick chat, and until the server keybindings have loaded.
 */
export function useDesktopQuickChatShortcuts(
  keybindings: ResolvedKeybindingsConfig | undefined,
): void {
  const lastReportedRef = useRef<string | null>(null);

  useEffect(() => {
    const setShortcuts = window.desktopBridge?.quickChat?.setShortcuts;
    if (!keybindings || typeof setShortcuts !== "function") return;
    const shortcuts = resolveDesktopQuickChatShortcuts(keybindings);
    const serialized = JSON.stringify(shortcuts);
    if (serialized === lastReportedRef.current) return;
    lastReportedRef.current = serialized;
    setShortcuts(shortcuts)
      .then((state) => {
        const problems = state.available ? quickChatShortcutProblems(state) : [];
        if (problems.length === 0) return;
        toastManager.add({
          type: "warning",
          title: t("common:quickChat_shortcutUnavailable"),
          description: [...problems, t("common:quickChat_changeShortcutHint")].join(" "),
        });
      })
      .catch(() => {
        // Let the next keybinding change retry instead of assuming the desktop has it.
        if (lastReportedRef.current === serialized) lastReportedRef.current = null;
      });
  }, [keybindings]);
}
