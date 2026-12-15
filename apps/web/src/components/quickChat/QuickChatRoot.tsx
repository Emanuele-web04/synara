// FILE: QuickChatRoot.tsx
// Purpose: The whole app in the desktop's quick chat window: the server state the quick chat
//          reads (projects, workspace paths, config, settings) and the surface itself. The main
//          window's event router, notifications, queue drain and dialogs stay out, so nothing
//          runs twice.
// Layer: Quick chat app root
// Exports: QuickChatRoot

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { NewThreadDefaultsSyncCoordinator } from "~/components/NewThreadDefaultsSyncCoordinator";
import { AnchoredToastProvider, ToastProvider } from "~/components/ui/toast";
import { useLatestProjectStore } from "~/latestProjectStore";
import { serverQueryKeys } from "~/lib/serverReactQuery";
import { readNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import { onServerSettingsUpdated, onServerWelcome } from "~/wsNativeApi";
import { QuickChatSurface } from "./QuickChatSurface";

/** Loads the projects and the remembered latest project the quick chat picks from. */
function refreshQuickChatProjects(): void {
  void useLatestProjectStore.persist.rehydrate();
  void readNativeApi()
    ?.orchestration.getShellSnapshot()
    .then((snapshot) => useStore.getState().syncServerShellSnapshot(snapshot))
    .catch(() => undefined);
}

export function QuickChatRoot() {
  const queryClient = useQueryClient();
  // A new key starts a fresh prompt with the latest model and project choices.
  const [sessionKey, setSessionKey] = useState(0);

  useEffect(() => {
    refreshQuickChatProjects();
    const unsubWelcome = onServerWelcome((payload) => {
      useWorkspacePathsStore.getState().setServerWorkspacePaths({
        homeDir: payload.homeDir,
        chatWorkspaceRoot: payload.chatWorkspaceRoot,
        studioWorkspaceRoot: payload.studioWorkspaceRoot,
        groupsWorkspaceRoot: payload.groupsWorkspaceRoot,
      });
    });
    // Keeps the shared new-chat defaults (model, effort) in step with the main window.
    const unsubSettings = onServerSettingsUpdated((payload) => {
      queryClient.setQueryData(serverQueryKeys.settings(), payload.settings);
    });
    return () => {
      unsubWelcome();
      unsubSettings();
    };
  }, [queryClient]);

  const handleShown = (promptIsEmpty: boolean) => {
    refreshQuickChatProjects();
    // Provider health may have changed while the window was hidden.
    void queryClient.invalidateQueries({ queryKey: serverQueryKeys.config() });
    if (promptIsEmpty) setSessionKey((key) => key + 1);
  };

  return (
    <ToastProvider position="bottom-center">
      <AnchoredToastProvider>
        <NewThreadDefaultsSyncCoordinator />
        <QuickChatSurface
          key={sessionKey}
          onShown={handleShown}
          onSent={() => setSessionKey((key) => key + 1)}
        />
      </AnchoredToastProvider>
    </ToastProvider>
  );
}
