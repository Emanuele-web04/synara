import type { EditorId, ResolvedKeybindingsConfig } from "@synara/contracts";
import { REMOTE_NATIVE_UNAVAILABLE } from "@synara/shared/remoteCapabilities";

import { toastManager } from "../components/ui/toast";
import {
  type EditorOption,
  resolveAvailableEditorOptions,
  resolveEditorOption,
} from "../editorMetadata";
import { usePreferredEditor } from "../editorPreferences";
import { shortcutLabelForCommand } from "../keybindings";
import { readExecutionContext } from "../lib/hosts/executionContext";
import { readNativeApi } from "../nativeApi";

export interface EditorLaunchers {
  options: ReadonlyArray<EditorOption>;
  preferredEditor: EditorId | null;
  primaryOption: EditorOption | null;
  openFavoriteShortcutLabel: string | null;
  /** Prepare the draft only; the controlling dialog commits the route after checking its lifetime. */
  openInEditor: (editorId: EditorId | null) => void;
}

export function useEditorLaunchers({
  keybindings,
  availableEditors,
  openInTarget,
  defaultEditor,
}: {
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  openInTarget: string | null;
  defaultEditor?: EditorId | undefined;
}): EditorLaunchers {
  const [preferredEditor, setPreferredEditor] = usePreferredEditor(availableEditors);
  const isContextDefault = defaultEditor != null;
  const effectivePreferred = defaultEditor ?? preferredEditor;
  const installedOptions = resolveAvailableEditorOptions(navigator.platform, availableEditors);
  const remote = Boolean(readExecutionContext()?.remote);
  const options = remote
    ? []
    : defaultEditor && !installedOptions.some(({ value }) => value === defaultEditor)
      ? [resolveEditorOption(defaultEditor, navigator.platform), ...installedOptions]
      : installedOptions;
  const primaryOption = options.find(({ value }) => value === effectivePreferred) ?? null;
  const setDefaultEditor = (editorId: EditorId) => {
    if (isContextDefault) return;
    setPreferredEditor(editorId);
  };

  const openInEditor = (editorId: EditorId | null) => {
    if (remote) {
      toastManager.add({
        type: "error",
        title: "Could not open editor",
        description: REMOTE_NATIVE_UNAVAILABLE,
      });
      return;
    }
    const api = readNativeApi();
    if (!api || !openInTarget) return;
    const editor = editorId ?? effectivePreferred;
    if (!editor) return;
    void api.shell
      .openInEditor(openInTarget, editor)
      .then(() => setDefaultEditor(editor))
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: "Could not open editor",
          description: error instanceof Error ? error.message : "Unable to open this editor.",
        });
      });
  };

  const openFavoriteShortcutLabel = shortcutLabelForCommand(keybindings, "editor.openFavorite");

  return {
    options,
    preferredEditor: effectivePreferred,
    primaryOption,
    openFavoriteShortcutLabel,
    openInEditor,
  };
}
