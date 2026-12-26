import type {
  ResolvedKeybindingsConfig,
  ServerConfig,
  ServerKeybindingEdit,
} from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { toastManager } from "~/components/ui/toast";
import { useTranslation } from "~/i18n";
import { buildShortcutEditorRows, type ShortcutEditorSource } from "~/keybindingEditor";
import { serverConfigQueryOptions, serverQueryKeys } from "~/lib/serverReactQuery";
import { getNavigatorPlatform } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";

const EMPTY_KEYBINDINGS: ResolvedKeybindingsConfig = [];

export function useShortcutEditor() {
  const { t } = useTranslation();

  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const queryClient = useQueryClient();
  const source: ShortcutEditorSource = {
    keybindings: serverConfigQuery.data?.keybindings ?? EMPTY_KEYBINDINGS,
    defaultKeybindings: serverConfigQuery.data?.defaultKeybindings,
    platform: getNavigatorPlatform(),
  };

  const applyEdits = async (edits: ServerKeybindingEdit[]): Promise<boolean> => {
    if (edits.length === 0) return true;
    try {
      const result = await ensureNativeApi().server.editKeybindings({ edits });
      queryClient.setQueryData(serverQueryKeys.config(), (current: ServerConfig | undefined) =>
        current ? { ...current, keybindings: result.keybindings } : current,
      );
      return true;
    } catch (error) {
      void queryClient.invalidateQueries({ queryKey: serverQueryKeys.config() });
      toastManager.add({
        type: "error",
        title: t("settings:couldNotChangeShortcuts"),
        description: error instanceof Error ? error.message : t("chat:tryAgain"),
      });
      return false;
    }
  };

  return {
    source,
    rows: buildShortcutEditorRows(source),
    isLoading: serverConfigQuery.data === undefined,
    applyEdits,
  };
}
