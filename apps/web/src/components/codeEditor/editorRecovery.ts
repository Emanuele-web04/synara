import type { QueryClient } from "@tanstack/react-query";
import { flushWorkspaceEditors, hasUnsavedWorkspaceEditors } from "~/lib/workspaceEditorSession";
import { t } from "~/i18n";

/** Failed native module imports are cached per document, so reload retries them; never unload an unsaved draft. */
export async function reloadEditorAfterSave(
  client: QueryClient,
  reload: () => void = () => window.location.reload(),
) {
  if (!(await flushWorkspaceEditors(client)) || hasUnsavedWorkspaceEditors(client)) {
    throw new Error(t("workspace:editorReloadDraftError"));
  }
  reload();
}
