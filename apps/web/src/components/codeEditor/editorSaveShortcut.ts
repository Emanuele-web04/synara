import { useQuery } from "@tanstack/react-query";
import type { ResolvedKeybindingsConfig } from "@synara/contracts";
import { useCallback, useLayoutEffect, useRef, type KeyboardEvent } from "react";

import { isBrowserSaveChord } from "~/hooks/useWorkspaceFileEditorShortcuts";
import { CODE_EDITOR_SHORTCUT_CONTEXT, isEditorFileSaveShortcut } from "~/keybindings";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";

const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];

export function useCodeEditorSaveKeyDownHandler(onSave: () => void) {
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const keybindings = serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS;
  const onSaveRef = useRef(onSave);
  useLayoutEffect(() => {
    onSaveRef.current = onSave;
  });
  return useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (isBrowserSaveChord(event)) {
        event.preventDefault();
      }
      if (!isEditorFileSaveShortcut(event, keybindings, CODE_EDITOR_SHORTCUT_CONTEXT)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onSaveRef.current();
    },
    [keybindings],
  );
}
