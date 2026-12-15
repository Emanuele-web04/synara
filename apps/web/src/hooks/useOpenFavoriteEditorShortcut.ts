import type { EditorId, ResolvedKeybindingsConfig } from "@synara/contracts";
import { useEffect, useEffectEvent } from "react";

import { isOpenFavoriteEditorShortcut } from "../keybindings";
import { readExecutionContext } from "../lib/hosts/executionContext";
import { readNativeApi } from "../nativeApi";
import { useEditorLaunchers } from "./useEditorLaunchers";

export function useOpenFavoriteEditorShortcut({
  keybindings,
  availableEditors,
  openInTarget,
  enabled: enabledProp,
}: {
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  openInTarget: string | null;
  /** When false the listener is not registered (e.g. temporary threads with no project). */
  enabled?: boolean;
}): void {
  const enabled = (enabledProp ?? true) && !readExecutionContext()?.remote;
  const { preferredEditor, openInEditor } = useEditorLaunchers({
    keybindings,
    availableEditors,
    openInTarget,
  });
  const launch = useEffectEvent(openInEditor);

  useEffect(() => {
    if (!enabled) return;
    const handler = (e: globalThis.KeyboardEvent) => {
      if (!isOpenFavoriteEditorShortcut(e, keybindings)) return;
      const api = readNativeApi();
      if (!api || !openInTarget || !preferredEditor) return;
      e.preventDefault();
      launch(preferredEditor);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled, preferredEditor, keybindings, openInTarget]);
}
