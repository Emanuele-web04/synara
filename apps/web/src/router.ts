import { windowQueryNamespace } from "./lib/hosts/controlQueryScope";
import { registerExecutionSwitchGuard } from "./lib/hosts/executionSwitch";
import { recoverWorkspaceEditors, readWorkspaceEditorDrafts } from "./lib/workspaceEditorSession";
import { flushDeferredStorage } from "./lib/storage";
import { createElement } from "react";
import { QueryClient, QueryClientProvider, hashKey } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";

import { watchAccountIdentityChanges } from "./lib/accountReactQuery";
import { registerIdleCacheReclaimer } from "./lib/rendererIdleCacheRegistry";
import { attachRendererIdleMemoryReclamationBridge } from "./lib/rendererIdleMemoryReclamationBridge";
import { routeTree } from "./routeTree.gen";
import { StoreProvider } from "./store";

type RouterHistory = NonNullable<Parameters<typeof createRouter>[0]["history"]>;

export function getRouter(history: RouterHistory) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { queryKeyHashFn: (key) => hashKey(windowQueryNamespace(key)) } },
  });
  registerIdleCacheReclaimer(() => {
    queryClient.removeQueries({ type: "inactive", stale: true });
  });
  watchAccountIdentityChanges(queryClient);
  registerExecutionSwitchGuard({
    recover: () => {
      const resume = recoverWorkspaceEditors(queryClient);
      try {
        flushDeferredStorage();
      } catch (error) {
        resume?.();
        throw error;
      }
      return resume;
    },
    drafts: () => readWorkspaceEditorDrafts(queryClient),
  });

  const router = createRouter({
    routeTree,
    history,
    defaultPreload: "intent",
    context: {
      queryClient,
    },
    Wrap: ({ children }) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(StoreProvider, null, children),
      ),
  });
  attachRendererIdleMemoryReclamationBridge(router);
  return router;
}

export type AppRouter = ReturnType<typeof getRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
