import type { ResolvedKeybindingsConfig } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent, type RefObject } from "react";

import { CODE_EDITOR_SHORTCUT_CONTEXT, isEditorFileSaveShortcut } from "../keybindings";
import { CODE_EDITOR_ATTRIBUTE } from "../lib/codeEditorFocus";
import { serverConfigQueryOptions } from "../lib/serverReactQuery";

const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];

export function isBrowserSaveChord(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  return (
    event.key.toLowerCase() === "s" &&
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey
  );
}

export function useWorkspaceFileEditorSaveShortcut({
  enabled,
  surfaceRef,
  onSave,
}: {
  enabled: boolean;
  /**
   * The editor pane the shortcut belongs to. The browser save chord is
   * suppressed everywhere while the editor is mounted, but the save command
   * only fires for keystrokes that originate inside this pane.
   */
  surfaceRef: RefObject<HTMLElement | null>;
  onSave: () => void;
}): void {
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const keybindings = serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS;
  const saveLatest = useEffectEvent(() => onSave());

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const handler = (event: globalThis.KeyboardEvent) => {
      if (isBrowserSaveChord(event)) {
        event.preventDefault();
      }
      const surface = surfaceRef.current;
      if (
        !surface ||
        !(event.target instanceof Node) ||
        !surface.contains(event.target) ||
        !isEditorFileSaveShortcut(event, keybindings, CODE_EDITOR_SHORTCUT_CONTEXT)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      saveLatest();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled, keybindings, surfaceRef]);

  // The whole pane answers the save chord, not only the text surface: with focus
  // on its header or conflict-bar buttons the global dispatcher must still see
  // the editor, or it claims the chord for the sidebar and the file stays unsaved.
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!enabled || !surface || surface.hasAttribute(CODE_EDITOR_ATTRIBUTE)) {
      return;
    }
    surface.setAttribute(CODE_EDITOR_ATTRIBUTE, "");
    return () => surface.removeAttribute(CODE_EDITOR_ATTRIBUTE);
  }, [enabled, surfaceRef]);
}
