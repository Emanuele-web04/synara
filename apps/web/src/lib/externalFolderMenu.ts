// FILE: externalFolderMenu.ts
// Purpose: Ask which external editor should open a folder that lives outside
//          the workspace. Left-clicking such a reference must not launch an
//          editor by itself; this menu is the confirmation step.
// Layer: Web UI helper
// Exports: showExternalFolderMenu

import type { ContextMenuItem, EditorId } from "@synara/contracts";

import { toastManager } from "~/components/ui/toast";
import { copyTextToClipboard } from "~/hooks/useCopyToClipboard";
import { t } from "~/i18n";
import { resolveAvailableEditorOptions } from "~/editorMetadata";
import { persistPreferredEditor, resolveAndPersistPreferredEditor } from "~/editorPreferences";
import { readNativeApi } from "~/nativeApi";

import { contextMenuGroup } from "./contextMenuGroup";

export async function showExternalFolderMenu(input: {
  path: string;
  position?: { x: number; y: number } | undefined;
}): Promise<void> {
  const api = readNativeApi();
  if (!api) {
    return;
  }

  let availableEditors: ReadonlyArray<EditorId> = [];
  try {
    ({ availableEditors } = await api.server.getConfig());
  } catch (error) {
    toastManager.add({
      type: "error",
      title: t("workspace:editorActionFailed"),
      description: error instanceof Error ? error.message : undefined,
    });
    return;
  }

  const preferred = resolveAndPersistPreferredEditor(availableEditors);
  const options = resolveAvailableEditorOptions(navigator.platform, availableEditors);
  const labels = new Map(options.map((option) => [option.value, option.label] as const));
  const editorIds = preferred
    ? [preferred, ...options.map((option) => option.value).filter((value) => value !== preferred)]
    : options.map((option) => option.value);
  const editorItems = editorIds.map((editorId) => ({
    id: `editor:${editorId}`,
    label: t("chat:openIn", { value0: labels.get(editorId) ?? editorId }),
  }));

  const items: ContextMenuItem[] = [
    ...(editorItems.length > 0
      ? contextMenuGroup({ id: "open-in-editor", label: t("chat:editorOptions") }, editorItems)
      : [{ id: "no-editors", label: t("chat:openInPicker_noEditorsFound") }]),
    { id: "copy-path", label: t("common:diff_copyPath"), separatorBefore: true },
  ];

  const fallbackPosition =
    typeof window === "undefined"
      ? { x: 0, y: 0 }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  try {
    const clicked = await api.contextMenu.show(items, input.position ?? fallbackPosition);
    if (!clicked) return;
    if (clicked === "copy-path") {
      await copyTextToClipboard(input.path);
      return;
    }
    const selected = editorItems.find((item) => item.id === clicked);
    if (!selected) return;

    const editor = selected.id.slice("editor:".length) as EditorId;
    await api.shell.openInEditor(input.path, editor);
    persistPreferredEditor(editor);
  } catch (error) {
    toastManager.add({
      type: "error",
      title: t("workspace:editorActionFailed"),
      description: error instanceof Error ? error.message : undefined,
    });
  }
}
