import { type ProjectId, ThreadId } from "@synara/contracts";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";

import {
  type ThreadRouteRecoveryState,
  resolveThreadRouteRecoveryState,
  shouldHoldMissingThreadRouteFallback,
  shouldStartMissingThreadRouteRecovery,
} from "../chatRouteRestore";
import {
  refreshEmptyRouteRestoreSnapshot,
  waitForEmptyRouteRestoreFallbackDelay,
} from "../chatRouteRecovery";
import { useComposerDraftStore } from "../composerDraftStore";
import { parseDiffRouteSearch, stripDiffSearchParams } from "../diffRouteSearch";
import { reopenDeletingTemporaryDraft } from "../hooks/useTemporaryThreadLifecycle";
import { readNativeApi } from "../nativeApi";
import { isSplitRoute } from "../splitViewRoute";
import { selectSplitView, useSplitViewStore } from "../splitViewStore";
import { useStore } from "../store";
import { createThreadExistsSelector, createThreadProjectIdSelector } from "../storeSelectors";
import { ChatPaneKeepAliveProvider, KeptChatPanesHold } from "../components/chat/ChatPaneKeepAlive";
import { SingleChatSurface } from "../components/chat/SingleChatSurface";
import { resolveSingleProjectId } from "./-chatThreadRoute.logic";

const SplitChatSurface = lazy(() =>
  import("../components/chat/SplitChatSurface").then((module) => ({
    default: module.SplitChatSurface,
  })),
);

function ChatThreadRouteView() {
  return (
    <ChatPaneKeepAliveProvider>
      <ChatThreadRouteContent />
    </ChatPaneKeepAliveProvider>
  );
}

function ChatThreadRouteContent() {
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const hasKnownServerThreads = useStore((store) => (store.threadIds?.length ?? 0) > 0);
  const threadId = Route.useParams({
    select: (params) => ThreadId.makeUnsafe(params.threadId),
  });
  const search = Route.useSearch();
  const threadProjectIdSelector = createThreadProjectIdSelector(threadId);
  const threadExistsSelector = createThreadExistsSelector(threadId);
  const threadProjectId: ProjectId | null = useStore(threadProjectIdSelector);
  const threadExists = useStore(threadExistsSelector);
  const draftThreadState = useComposerDraftStore(
    (store) => store.draftThreadsByThreadId[threadId] ?? null,
  );
  const draftThreadExists = draftThreadState !== null;
  const routeThreadExists = threadExists || draftThreadExists;
  const splitView = useSplitViewStore(
    useMemo(() => selectSplitView(search.splitViewId ?? null), [search.splitViewId]),
  );
  const splitViewsHydrated = useSplitViewStore((store) => store.hasHydrated);
  const activeProjectId = resolveSingleProjectId({
    threadProjectId,
    draftProjectId: draftThreadState?.projectId ?? null,
  });
  const navigate = useNavigate();
  const [missingThreadRecovery, setMissingThreadRecovery] =
    useState<ThreadRouteRecoveryState | null>(null);
  // The raw record, not the derived state: a record left by another thread route reads as idle but must still be cleared.
  const missingThreadRecoveryRef = useRef(missingThreadRecovery);
  missingThreadRecoveryRef.current = missingThreadRecovery;
  const missingThreadRecoveryState = resolveThreadRouteRecoveryState(
    missingThreadRecovery,
    threadId,
  );
  const mountedRef = useRef(true);
  const missingThreadRecoveryRunRef = useRef(0);
  // The pending transition is deferred (async setState), so this ref stops recovery from starting twice in the meantime.
  const recoveryStartedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const resetRun = (missingThreadRecoveryRunRef.current += 1);
    recoveryStartedRef.current = false;
    if (missingThreadRecoveryRef.current === null) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      if (mountedRef.current && missingThreadRecoveryRunRef.current === resetRun) {
        setMissingThreadRecovery(null);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [threadId]);

  useEffect(() => {
    if (routeThreadExists && missingThreadRecoveryState !== "idle") {
      const resetRun = (missingThreadRecoveryRunRef.current += 1);
      recoveryStartedRef.current = false;
      const timer = window.setTimeout(() => {
        if (mountedRef.current && missingThreadRecoveryRunRef.current === resetRun) {
          setMissingThreadRecovery(null);
        }
      }, 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [missingThreadRecoveryState, routeThreadExists]);

  useEffect(() => {
    if (!threadsHydrated || !splitViewsHydrated) {
      return;
    }

    if (!routeThreadExists) {
      if (
        shouldStartMissingThreadRouteRecovery({
          hasKnownServerThreads,
          recoveryState: missingThreadRecoveryState,
          routeThreadExists,
        }) &&
        !recoveryStartedRef.current
      ) {
        recoveryStartedRef.current = true;
        const recoveryRun = (missingThreadRecoveryRunRef.current += 1);
        const pendingTimer = window.setTimeout(() => {
          if (missingThreadRecoveryRunRef.current === recoveryRun) {
            setMissingThreadRecovery({ threadId, state: "pending" });
          }
        }, 0);
        const fallbackDelay = waitForEmptyRouteRestoreFallbackDelay();
        void refreshEmptyRouteRestoreSnapshot(readNativeApi())
          .catch(() => "unknown" as const)
          .then((result) => (result === "verified-empty" ? undefined : fallbackDelay))
          .finally(() => {
            window.clearTimeout(pendingTimer);
            if (mountedRef.current && missingThreadRecoveryRunRef.current === recoveryRun) {
              setMissingThreadRecovery({ threadId, state: "done" });
            }
          });
        return;
      }

      if (
        shouldHoldMissingThreadRouteFallback({
          hasKnownServerThreads,
          recoveryState: missingThreadRecoveryState,
          routeThreadExists,
        })
      ) {
        return;
      }
    }

    if (isSplitRoute(search)) {
      if (!splitView) {
        void navigate({
          to: "/$threadId",
          params: { threadId },
          replace: true,
          search: (previous) => ({
            ...stripDiffSearchParams(previous),
            splitViewId: undefined,
          }),
        });
      }
      return;
    }

    if (!routeThreadExists) {
      void navigate({ to: "/", replace: true });
    }
  }, [
    hasKnownServerThreads,
    missingThreadRecoveryState,
    navigate,
    routeThreadExists,
    search,
    splitView,
    splitViewsHydrated,
    threadId,
    threadsHydrated,
  ]);

  if (
    !threadsHydrated ||
    !splitViewsHydrated ||
    shouldHoldMissingThreadRouteFallback({
      hasKnownServerThreads,
      recoveryState: missingThreadRecoveryState,
      routeThreadExists,
    })
  ) {
    return null;
  }

  if (splitView && search.splitViewId) {
    return (
      <Suspense fallback={<KeptChatPanesHold />}>
        <SplitChatSurface splitViewId={search.splitViewId} routeThreadId={threadId} />
      </Suspense>
    );
  }

  if (!routeThreadExists) {
    return null;
  }

  return <SingleChatSurface threadId={threadId} search={search} projectId={activeProjectId} />;
}

export const Route = createFileRoute("/_chat/$threadId")({
  validateSearch: (search) => parseDiffRouteSearch(search),
  beforeLoad: ({ params, preload }) => {
    if (preload) return;
    const threadId = reopenDeletingTemporaryDraft(ThreadId.makeUnsafe(params.threadId));
    if (threadId) throw redirect({ to: "/$threadId", params: { threadId }, replace: true });
  },
  component: ChatThreadRouteView,
});
