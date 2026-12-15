// FILE: _chat.$threadId.tsx
// Purpose: Resolve the active thread route into either a single chat surface or a persisted split view.
// Layer: Route container

import { type ProjectId, ThreadId } from "@synara/contracts";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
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
import { readNativeApi } from "../nativeApi";
import { isSplitRoute } from "../splitViewRoute";
import { selectSplitView, useSplitViewStore } from "../splitViewStore";
import { useStore } from "../store";
import { createThreadExistsSelector, createThreadProjectIdSelector } from "../storeSelectors";
import { ChatPaneKeepAliveProvider, KeptChatPanesHold } from "../components/chat/ChatPaneKeepAlive";
import { SingleChatSurface } from "../components/chat/SingleChatSurface";
import { resolveSingleProjectId } from "./-chatThreadRoute.logic";
import { useInsideSurface } from "~/lib/hostWindow";
import { retainThreadDetailSubscription } from "~/threadDetailSubscriptionRetention";

// Split views are opt-in; lazy-load the multi-pane surface so single-chat cold
// starts do not parse split layout machinery on the boot path.
const SplitChatSurface = lazy(() =>
  import("../components/chat/SplitChatSurface").then((module) => ({
    default: module.SplitChatSurface,
  })),
);

// The single and split surfaces swap below this provider, which keeps the chat they both
// show mounted across the swap.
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
  // The main window streams the chats it shows; a chat in a pop-out window holds its own.
  const insideSurface = useInsideSurface();
  useEffect(
    () => (insideSurface ? retainThreadDetailSubscription(threadId) : undefined),
    [insideSurface, threadId],
  );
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
  // The raw record, not the derived state: a record left by another thread route reads as
  // "idle" below but still has to be cleared, or returning to that thread would see it again.
  const missingThreadRecoveryRef = useRef(missingThreadRecovery);
  missingThreadRecoveryRef.current = missingThreadRecovery;
  // Derived per thread id: a state recorded for the previous route reads as "idle" here,
  // even in the commit before the deferred reset below lands.
  const missingThreadRecoveryState = resolveThreadRouteRecoveryState(
    missingThreadRecovery,
    threadId,
  );
  const mountedRef = useRef(true);
  const missingThreadRecoveryRunRef = useRef(0);
  // Synchronous re-entry guard: the "pending" transition below is deferred (async
  // setState), so this ref keeps the recovery from starting twice in the interim.
  // It is cleared synchronously whenever an episode is invalidated (new thread
  // route, or the thread appearing).
  const recoveryStartedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // Invalidate any in-flight recovery and start a fresh episode for the new
    // thread route. The run bump + guard reset are synchronous (so a stale async
    // completion cannot stamp "done"); the state reset is deferred async setState,
    // and until it lands the state is already read as "idle" for the new thread.
    // Skip scheduling a reset timer when no recovery record exists for any thread.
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
        // Defer the "pending" mark (async setState); the ref guard above prevents a
        // second start before it lands, and the run check skips it if the episode
        // was invalidated in the meantime.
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
  component: ChatThreadRouteView,
});
