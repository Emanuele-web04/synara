import { readWorkspaceFrame } from "../lib/hosts/workspaceFrame";
import { subscribeWorkspaceKeybindings } from "../lib/hosts/workspaceKeybindings";
import { onControllerStateChange } from "../lib/hosts/connectionClients";
import { EditorDirtyRouteGuard } from "../components/EditorDirtyRouteGuard";
import {
  ORCHESTRATION_STREAM_OVERFLOW_CODE,
  PROVIDER_DISPLAY_NAMES,
  ThreadId,
  WS_STREAM_LIMITS,
  type ProjectId,
  type OrchestrationEvent,
  type OrchestrationShellSnapshot,
  type OrchestrationShellStreamEvent,
  type OrchestrationThread,
  type ServerConfig,
  type ServerProviderStatus,
  type ServerSettingsView,
  type WsCompatibilityError,
} from "@synara/contracts";
import { defaultTerminalTitleForCliKind } from "@synara/shared/terminalThreads";
import { BrowserVaultDialog } from "~/components/BrowserVault";
import { isThreadDetailEventFor } from "@synara/shared/threadDetailEvents";
import {
  Outlet,
  createRootRouteWithContext,
  type ErrorComponentProps,
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { Throttler } from "@tanstack/react-pacer";

import { APP_DISPLAY_NAME, APP_VERSION } from "../branding";
import { INFINITY_ON, isBetaFeatureOn, MATES_ON } from "../betaFeatures";
import { DesktopWindowControls } from "../components/DesktopWindowControls";
import { RunningChatsQuitCoordinator } from "../components/RunningChatsQuitCoordinator";
import { AppSnapCoordinator } from "../components/AppSnapCoordinator";
import { ComposerImageBlobCoordinator } from "../components/ComposerImageBlobCoordinator";
import { useOnboarding } from "../onboarding/useOnboarding";
import { RemoteAnnouncementDialog } from "../remoteAnnouncements/RemoteAnnouncementDialog";
import { InfinityAnnouncement } from "../components/infinity/InfinityAnnouncement";
import { ProductAnalyticsAnnouncement } from "../components/ProductAnalyticsAnnouncement";
import { useProjectImportDialogStore } from "../projectImport/projectImportDialogStore";
import { useFeatureTourStore } from "../featureTour/store";
import { SafariAccessOnboarding } from "../components/SafariAccessOnboarding";
import { NewThreadDefaultsSyncCoordinator } from "../components/NewThreadDefaultsSyncCoordinator";
import { AgentCursorDesktopSync } from "../components/settings/agentCursorDesktopSync";
import { settingsChangedBeyondNewThreadDefaults } from "@synara/shared/serverSettings";
import { QueuedComposerDrainCoordinator } from "../components/QueuedComposerDrainCoordinator";
import {
  isSessionOrLatestTurnRunning,
  isSessionOrLatestTurnStartingOrRunning,
} from "../session-logic";
import { GlobalAccountDialogs } from "../components/account/GlobalAccountDialogs";
import { HostDiscoverabilityPrompt } from "../components/hosts/HostDiscoverabilityPrompt";
const FeedbackDialog = lazy(() =>
  import("../components/FeedbackDialog").then((module) => ({
    default: module.FeedbackDialog,
  })),
);
import { SETTINGS_TARGETS } from "../settingsNavigation";
const ShortcutsDialog = lazy(() => import("../components/ShortcutsDialog"));
const WhatsNewDialog = lazy(() => import("../components/WhatsNewDialog"));
const WhatsNewPopoutCard = lazy(() =>
  import("../whatsNew/WhatsNewPopoutCard").then((module) => ({
    default: module.WhatsNewPopoutCard,
  })),
);
import { useWhatsNew } from "../whatsNew/useWhatsNew";
import { readSidebarUiState } from "../components/Sidebar.uiState";
import { shouldRenderTerminalWorkspace } from "../components/ChatView.logic";
import { terminalEventDispatcher } from "../components/terminal/terminalEventDispatcher";
import { Button, dialogActionButtonClassName } from "../components/ui/button";
import {
  AnchoredToastProvider,
  ToastPageThreadIdsProvider,
  ToastProvider,
  toastManager,
} from "../components/ui/toast";
import { useGitProgressToastPreview } from "../components/useGitProgressToastPreview";
import { resolveAndPersistPreferredEditor } from "../editorPreferences";
import { useFeatureFlags } from "../featureFlags";
import { useFocusedChatContext } from "../focusedChatContext";
import { useFeedbackDialogStore } from "../feedbackDialogStore";
import { invalidateAccountStatus } from "../lib/accountReactQuery";
import { isTerminalFocused } from "../lib/terminalFocus";
import {
  invalidateProviderUsageQueries,
  reconcileServerProviderStatuses,
  refreshServerConfigAfterTransportOpen,
  serverConfigQueryOptions,
  serverQueryKeys,
  serverSettingsQueryOptions,
} from "../lib/serverReactQuery";
import { productAnalyticsBridge } from "../lib/productAnalytics";
import { ensureNativeApi, readNativeApi } from "../nativeApi";
import { registerThreadDetailSyncRetry, retryThreadDetailSync } from "../threadDetailSyncRetry";
import {
  finalizePromotedDraftThreads,
  markPromotedDraftThreads,
  useComposerDraftStore,
} from "../composerDraftStore";
import { useStore, type AppState } from "../store";
import { EMPTY_THREAD_IDS } from "../storeState";
import { selectThreadTerminalState, useTerminalStateStore } from "../terminalStateStore";
import { terminalActivityFromEvent } from "../terminalActivity";
import { withWorkspaceKeybindings } from "../lib/hosts/workspaceKeybindings";
import {
  onServerConfigUpdated,
  onServerProviderStatusesUpdated,
  onServerSettingsUpdated,
  onServerWelcome,
  onExecutionGenerationChanged,
  onThreadStreamFailure,
  onShellStreamFailure,
  readLatestServerConfigSnapshot,
} from "../wsNativeApi";
import {
  addWsCompatibilityIssueListener,
  addWsTransportStateListener,
  readLatestWsCompatibilityIssue,
} from "../wsTransportEvents";
import { providerQueryKeys } from "../lib/providerReactQuery";
import {
  invalidateProjectFileQueriesForCwdsAfterActivity,
  projectQueryKeys,
} from "../lib/projectReactQuery";
import {
  collectActiveTerminalThreadIds,
  removeOrphanedTerminalRuntimes,
} from "../lib/terminalStateCleanup";
import {
  forgetMissingThreadPanels,
  forgetRemovedThreadPanels,
} from "../lib/deletedThreadPanelState";
import { useProjectRunStore } from "../projectRunStore";
import { dockTerminalThreadId } from "../lib/dockTerminalScope";
import { TaskCompletionNotifications } from "../notifications/taskCompletion";
import { MatesDesktopBridge } from "../components/mates/MatesDesktopBridge";
import { isMatesPagePath, matesPageThreadIds } from "../mates/matesState.logic";
import { useMatesPageThreadIds } from "../mates/useMatesPageThreadIds";
import { useMatesStore } from "../mates/matesStore";
import { CanvasEventBridge } from "../components/canvas/useCanvasLibrary";
import { NotchIslandPublisher } from "../notchIsland/NotchIslandPublisher";
import { MiniChatHost } from "../miniChat/MiniChatHost";
import { isMiniChatAvailable } from "../miniChat/miniChatWindow";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import {
  getRetainedThreadDetailIdsSnapshot,
  isThreadDetailRetained,
  isThreadDetailVisible,
  resolveThreadDetailSubscriptionLeaseIds,
  retainThreadDetailSubscription,
  setVisibleThreadDetailIds,
  subscribeRetainedThreadDetailIds,
  subscribeThreadDetailEvictions,
  subscribeVisibleThreadDetailIds,
  useRetainedThreadDetailIds,
} from "../threadDetailSubscriptionRetention";
import {
  advanceThreadDetailResumeCursor,
  buildThreadSubscribeInput,
  clearThreadDetailResumeCursor,
  getThreadDetailResumeCursor,
  setThreadDetailResumeCursor,
} from "../threadDetailResumeCursors";
import { hasPendingTurnDispatch, subscribePendingTurnDispatch } from "../pendingTurnDispatch";
import { derivePendingApprovals, derivePendingUserInputs } from "../pendingInteractionDerivation";
import { canApplyThreadSnapshot, selectOrphanedThreadDetailIds } from "./-threadDetailOwnership";
import {
  bufferPreSnapshotThreadEvent,
  createPreSnapshotThreadEventBuffer,
  drainPreSnapshotThreadEvents,
  shouldApplyThreadStreamSnapshot,
} from "./-threadDetailSnapshotOrdering";
import {
  doesSnapshotSatisfyTerminalFence,
  isTerminalThreadSessionStatus,
} from "./-threadTerminalFence";
import {
  ThreadSubscriptionRegistry,
  type ThreadCatchupBackoff,
} from "./-threadSubscriptionRegistry";
import { canBatchBackgroundShell, createBackgroundShellBatch } from "./-backgroundShellBatch";
import { getThreadFromState } from "../threadDerivation";
import {
  coalesceOrchestrationUiEvents,
  isDeferrableBackgroundDomainEvent,
} from "../orchestrationEventCoalescing";
import {
  isLiveThreadStreamDelivering,
  isThreadDetailVerifiedInSync,
  shouldDeferProjectionReconcileForActiveLiveStream,
} from "../threadDetailCatchupPolicy";
import { useAppDensity } from "../hooks/useAppDensity";
import { useChatWidth } from "../hooks/useChatWidth";
import { useCommittedPathname } from "../hooks/useCommittedPathname";
import { useDesktopAppIcon } from "../hooks/useDesktopAppIcon";
import { useDesktopQuickChatShortcuts } from "../hooks/useDesktopQuickChatShortcuts";
import { useDesktopMenuShortcuts } from "../hooks/useDesktopMenuShortcuts";
import { useAppTypography } from "../hooks/useAppTypography";
import { usePreloadRouteChunks } from "../hooks/usePreloadRouteChunks";
import { useSyncDesktopTopBarTrafficLightGutterZoom } from "../hooks/useDesktopTopBarGutter";
import { useTheme } from "../hooks/useTheme";
import { useNativeFontSmoothing } from "../hooks/useNativeFontSmoothing";
import {
  invalidateGitQueries,
  refreshGitQueriesForCwdsAfterActivity,
  refreshLocalGitQueriesForCwdsAfterActivity,
} from "../lib/gitReactQuery";
import { shouldRepairDesktopProjectSnapshot } from "../lib/desktopProjectRecovery";
import {
  registerEmptyRouteRestoreRefresh,
  registerShellSnapshotRefresh,
  runEmptyRouteRestoreRefresh,
} from "../routeRestoreRefreshCoordinator";
import { useDiffRouteSearch } from "../hooks/useDiffRouteSearch";
import { useComputerEventBridge } from "../hooks/useComputerEventBridge";
import { useDeviceEventBridge } from "../hooks/useDeviceEventBridge";
import {
  PROVIDER_AUTH_REFRESH_MIN_INTERVAL_MS,
  useProviderAuthRefreshOnFocus,
} from "../hooks/useProviderAuthRefreshOnFocus";
import { useProviderStatusRefresh } from "../hooks/useProviderStatusRefresh";
import { resolveSplitViewThreadIds, selectSplitView, useSplitViewStore } from "../splitViewStore";
import { useProjectAgentSummariesStore } from "../components/chat/project/useProjectAgentSummaries";
import { collectGroupProjectIds } from "../lib/groupProjects";
import { resolveChatIndexRestoreRoute } from "./-chatIndexRoute.logic";
import { createArtifactPaneOpener } from "../components/artifacts/artifactPane";
import { infinityLeasedThreadIds, infinityVisibleDockStates } from "../infinity.logic";
import { useInfinityStore } from "../infinityStore";
import { InfinityChildPlacement } from "../components/infinity/InfinityChildPlacement";
import { useRightDockStore } from "../rightDockStore";
import {
  canvasDockHostId,
  GITHUB_INBOX_DOCK_HOST_ID,
  resolveVisibleDockSidechatThreadIds,
} from "../rightDockStore.logic";
import { arraysShallowEqual } from "../storeNormalization";
import { providerModelDiscoveryInvalidationFingerprint } from "../lib/providerDiscoveryInvalidation";
import {
  providerDiscoveryQueryKeys,
  providerModelsQueryOptions,
} from "../lib/providerDiscoveryReactQuery";
import {
  didProviderCommandDiscoverySettingsChange,
  didProviderEnablementChange,
  useAppSettings,
} from "../appSettings";

import { getNavigatorPlatform } from "../lib/utils";
import {
  getNotifiableProviderUpdateStatuses,
  isProviderUpdateActive,
  providerUpdateNotificationKey,
  PROVIDER_UPDATE_INITIAL_REFRESH_DELAY_MS,
  PROVIDER_UPDATE_REFRESH_INTERVAL_MS,
  withProviderUpdateTimeout,
} from "../providerUpdates";
import { isProviderKind } from "../providerOrdering";
import {
  getGitInvalidationThreadIdForEvent,
  getProjectFileInvalidationThreadIdForEvent,
  getStudioOutputInvalidationThreadIdForEvent,
  getTurnDiffInvalidationThreadIdForEvent,
  invalidateFinalizedTurnDiffQueries,
  isLocalGitActivityInvalidationEvent,
  resolveGitInvalidationCwdForThreadId,
  shouldInvalidateGitQueriesForEvent,
  shouldInvalidateProviderQueriesForEvent,
} from "./-rootEventInvalidation";
import { createDesktopProjectRecoveryAttemptGate } from "./-desktopProjectRecoveryAttempt";
import { isSidechatThread } from "@synara/shared/sidechatThread";
import { t, useTranslation } from "~/i18n";
import { settleAfter, runThenSettle } from "~/lib/settle";
import { createCanvasMotionHold } from "~/lib/canvasMotion";

const SHELL_SNAPSHOT_BOOTSTRAP_FALLBACK_DELAY_MS = 1_500;
const THREAD_DETAIL_CATCHUP_INTERVAL_MS = 1_500;
const THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS = 4_500;
const THREAD_DETAIL_TERMINAL_FENCE_RECONCILE_DELAY_MS = 500;
const THREAD_DETAIL_PROJECTION_RECONCILE_MAX_CONCURRENCY = 2;
const THREAD_DETAIL_REPLAY_MAX_NOOP_STREAK = 2;
const THREAD_DETAIL_PROJECTION_RECONCILE_MAX_NOOP_STREAK = 4;
const THREAD_DETAIL_PROJECTION_RECONCILE_MAX_INTERVAL_MS = 72_000;
const PENDING_SHELL_EVENT_BUFFER_LIMIT = 1_024;
const PENDING_THREAD_EVENT_BUFFER_LIMIT = 512;
const IMMEDIATE_ASSISTANT_FLUSH_ID_LIMIT = 512;
const seenProviderUpdateNotificationKeys = new Set<string>();

function providerStatusDisplayName(provider: ServerProviderStatus): string {
  if (provider.displayName?.trim()) {
    return provider.displayName;
  }
  const driver = provider.driver ?? provider.provider;
  return isProviderKind(driver) ? PROVIDER_DISPLAY_NAMES[driver] : driver;
}

type ProviderUpdateToastId = ReturnType<typeof toastManager.add>;
type ActiveProviderUpdateToast =
  | {
      readonly kind: "prompt";
      readonly key: string;
      readonly toastId: ProviderUpdateToastId;
    }
  | {
      readonly kind: "update";
      readonly key: string;
      readonly toastId: ProviderUpdateToastId;
    };

function shellThreadHasStarted(thread: OrchestrationShellSnapshot["threads"][number]): boolean {
  return thread.latestTurn !== null || thread.session !== null;
}

function detailThreadHasStarted(thread: OrchestrationThread): boolean {
  return shellThreadHasStarted(thread) || thread.messages.length > 0;
}

function reconcilePromotedDraftsFromShellThreads(
  threads: ReadonlyArray<OrchestrationShellSnapshot["threads"][number]>,
): void {
  markPromotedDraftThreads(new Set(threads.map((thread) => thread.id)));
  finalizePromotedDraftThreads(
    new Set(threads.filter((thread) => shellThreadHasStarted(thread)).map((thread) => thread.id)),
  );
}

function reconcilePromotedDraftFromThreadDetail(thread: OrchestrationThread): void {
  markPromotedDraftThreads(new Set([thread.id]));
  if (detailThreadHasStarted(thread)) {
    finalizePromotedDraftThreads(new Set([thread.id]));
  }
}

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  head: () => ({
    meta: [{ name: "title", content: APP_DISPLAY_NAME }],
  }),
});

function RootRouteView() {
  const { t } = useTranslation();

  useAppTypography();
  useAppDensity();
  useChatWidth();
  useDesktopAppIcon();
  usePreloadRouteChunks();
  useNativeFontSmoothing();
  useSyncDesktopTopBarTrafficLightGutterZoom();
  useTheme();
  useEffect(() => {
    if (readWorkspaceFrame()) return;
    const bridge = productAnalyticsBridge();
    if (!bridge) return;
    let disposed = false;
    const reportOpening = async () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const sharing = await bridge.getState();
      if (!disposed && sharing.enabled && document.hasFocus()) {
        await readNativeApi()?.account.recordOpening();
      }
    };
    const onFocus = () => void reportOpening().catch(() => undefined);
    window.addEventListener("focus", onFocus);
    onFocus();
    return () => {
      disposed = true;
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  const [compatibilityIssue, setCompatibilityIssue] = useState<WsCompatibilityError | null>(() =>
    readLatestWsCompatibilityIssue(),
  );
  useEffect(
    () =>
      addWsCompatibilityIssueListener(setCompatibilityIssue, {
        replayCurrent: true,
      }),
    [],
  );

  // Must render LAST: Electron builds the drag region in DOM order, so the no-drag rect must be subtracted after the drag rects.
  const desktopWindowControls = <DesktopWindowControls className="fixed top-0 z-[250]" />;
  const desktopChrome = (
    <>
      <RunningChatsQuitCoordinator />
      {desktopWindowControls}
    </>
  );

  if (compatibilityIssue) {
    return (
      <>
        <TransportCompatibilityView issue={compatibilityIssue} />
        {desktopChrome}
      </>
    );
  }

  if (!readNativeApi()) {
    return (
      <>
        <div className="flex h-screen flex-col bg-background text-foreground">
          <div className="flex flex-1 items-center justify-center">
            <p className="text-ui leading-snug text-muted-foreground">
              {t("common:connectingTo")} {APP_DISPLAY_NAME} {t("common:server2")}
            </p>
          </div>
        </div>
        {desktopChrome}
      </>
    );
  }

  return (
    <MatesPageToastThreads>
      <ToastProvider position="top-center">
        <AnchoredToastProvider>
          <GitProgressToastPreviewDev />
          <EventRouter />
          <EditorDirtyRouteGuard />
          <ProviderStatusRefreshCoordinator />
          <ProviderModelDiscoveryWarmer />
          <GlobalShortcutsDialog />
          <BrowserVaultDialog />
          <GlobalFeedbackDialog />
          <GlobalAccountDialogs />
          {!readWorkspaceFrame() && <HostDiscoverabilityPrompt />}
          {!readWorkspaceFrame() && <GlobalWhatsNewSurface />}
          <TaskCompletionNotifications />
          {MATES_ON && !readWorkspaceFrame() ? <MatesDesktopBridge /> : null}
          <CanvasEventBridge />
          {!readWorkspaceFrame() && <NotchIslandPublisher />}
          {!readWorkspaceFrame() && isMiniChatAvailable() ? <MiniChatHost /> : null}
          {/* Synara Infinity: new orchestration children join their parent's desktop. */}
          {INFINITY_ON ? <InfinityChildPlacement /> : null}
          <QueuedComposerDrainCoordinator />
          <NewThreadDefaultsSyncCoordinator />
          {!readWorkspaceFrame() && (
            <>
              <AgentCursorDesktopSync />
              <SafariAccessOnboarding />
              <GlobalFeatureTourDialog />
              <GlobalOnboardingDialog />
              {INFINITY_ON ? <InfinityAnnouncement /> : null}
              <ProductAnalyticsAnnouncement />
              <RemoteAnnouncementDialog />
            </>
          )}
          <GlobalProjectImportDialog />
          <AppSnapCoordinator />
          <ComposerImageBlobCoordinator />
          <DesktopProjectBootstrap />
          <Outlet />
        </AnchoredToastProvider>
      </ToastProvider>
      {desktopChrome}
    </MatesPageToastThreads>
  );
}

function TransportCompatibilityView({ issue }: { issue: WsCompatibilityError }) {
  const { t } = useTranslation();

  const title =
    issue.action === "update-client"
      ? t("common:thisSynaraClientNeedsAnUpdate")
      : issue.action === "update-server"
        ? t("common:theSynaraServerNeedsAnUpdate")
        : t("common:synaraNeedsToReconnectWithAMatchingBuild");
  const guidance =
    issue.action === "update-client"
      ? "Update or reload this client, then reconnect."
      : issue.action === "update-server"
        ? "Update or restart the server, then reload this client."
        : "Reload the app. If this repeats, restart Synara so the client and server use matching builds.";

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-10 text-foreground sm:px-6">
      <div className="pointer-events-none absolute inset-0 opacity-80">
        <div className="absolute inset-x-0 top-0 h-44 bg-[radial-gradient(44rem_16rem_at_top,color-mix(in_srgb,var(--color-amber-500)_16%,transparent),transparent)]" />
        <div className="absolute inset-0 bg-[linear-gradient(145deg,color-mix(in_srgb,var(--background)_90%,var(--color-black))_0%,var(--background)_55%)]" />
      </div>
      <section className="relative w-full max-w-xl rounded-2xl border border-border bg-card/90 p-6 shadow-2xl shadow-black/20 backdrop-blur-md sm:p-8">
        <p className="text-ui-sm font-semibold text-muted-foreground">{APP_DISPLAY_NAME}</p>
        <h1 className="mt-3 text-2xl font-semibold sm:text-3xl">{title}</h1>
        <p className="mt-2 text-ui leading-relaxed text-muted-foreground">{issue.message}</p>
        <p className="mt-2 text-ui leading-relaxed text-muted-foreground">{guidance}</p>
        <p className="mt-4 text-ui leading-snug text-[var(--color-text-foreground-tertiary)]">
          {t("common:client")} {APP_VERSION} {t("common:server")} {issue.serverBuild}
        </p>
        <div className="mt-5">
          <Button
            size="sm"
            className={dialogActionButtonClassName}
            onClick={() => window.location.reload()}
          >
            {t("common:common_reloadApp")}
          </Button>
        </div>
      </section>
    </div>
  );
}

function MatesPageToastThreads({ children }: { readonly children: ReactNode }) {
  const pageThreadIds = useMatesPageThreadIds();
  return <ToastPageThreadIdsProvider value={pageThreadIds}>{children}</ToastPageThreadIdsProvider>;
}

function GitProgressToastPreviewDev() {
  const featureFlags = useFeatureFlags();
  const enabled = import.meta.env.DEV && featureFlags["pin-git-progress-toast-preview"];
  useGitProgressToastPreview(enabled);
  return null;
}

function ProviderStatusRefreshCoordinator() {
  const { settings } = useAppSettings();
  const serverSettingsQuery = useQuery(serverSettingsQueryOptions());
  const [transportOpen, setTransportOpen] = useState(false);
  const [liveVersionCheckCompleted, setLiveVersionCheckCompleted] = useState(false);
  const providerUpdateChecksEnabled =
    serverSettingsQuery.data !== undefined && settings.enableProviderUpdateChecks;
  const providerUpdateRefreshEnabled = providerUpdateChecksEnabled && transportOpen;
  const markLiveVersionCheckCompleted = useCallback(() => {
    setLiveVersionCheckCompleted(true);
  }, []);

  // The update coordinator already refreshes on focus; run the auth-only loop only when update checks are off to avoid duplicate probes.
  useProviderAuthRefreshOnFocus({ enabled: !providerUpdateChecksEnabled });
  useEffect(
    () =>
      addWsTransportStateListener(
        (state) => {
          const open = state === "open";
          setTransportOpen(open);
          if (!open) {
            setLiveVersionCheckCompleted(false);
          }
        },
        { replayCurrent: true },
      ),
    [],
  );

  if (!providerUpdateChecksEnabled && liveVersionCheckCompleted) {
    setLiveVersionCheckCompleted(false);
  }

  useProviderStatusRefresh({
    enabled: providerUpdateRefreshEnabled,
    initialDelayMs: PROVIDER_UPDATE_INITIAL_REFRESH_DELAY_MS,
    intervalMs: PROVIDER_UPDATE_REFRESH_INTERVAL_MS,
    minIntervalMs: PROVIDER_AUTH_REFRESH_MIN_INTERVAL_MS,
    refreshOnFocus: true,
    onRefreshSuccess: markLiveVersionCheckCompleted,
  });

  // Keep the notifier mounted while the transport is interrupted; dropping the gate closes active prompts before reconnect reuses data.
  return (
    <ProviderUpdateNotifications
      liveVersionCheckCompleted={providerUpdateRefreshEnabled && liveVersionCheckCompleted}
    />
  );
}

function ProviderModelDiscoveryWarmer() {
  // OMP has no static model fallback and its catalog takes about 3s to fetch (omp models --json cold start), so warm it at startup.
  const { settings } = useAppSettings();
  const queryClient = useQueryClient();
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const ompHidden = !isBetaFeatureOn("omp") || settings.hiddenProviders.includes("omp");
  const ompBinaryPath = settings.ompBinaryPath;
  const ompAgentDir = settings.ompAgentDir;
  useEffect(() => {
    if (ompHidden || !threadsHydrated) return;
    // Wait briefly after initial thread hydration so `omp models --json` does
    // not contend with startup snapshot queries on the server.
    const timeoutId = window.setTimeout(() => {
      // settings is rebuilt every render; depend on the two primitive fields or the query re-fires on every render.
      void queryClient.prefetchQuery(
        providerModelsQueryOptions({
          provider: "omp",
          binaryPath: ompBinaryPath || null,
          agentDir: ompAgentDir || null,
          priority: "background",
        }),
      );
    }, 1_500);
    return () => window.clearTimeout(timeoutId);
  }, [queryClient, ompHidden, ompBinaryPath, ompAgentDir, threadsHydrated]);
  return null;
}

// Module scope so the cleanup can stay a try/finally, which React Compiler cannot lower inside a component.
async function runProviderUpdateAll(params: {
  providers: ReadonlyArray<ServerProviderStatus>;
  queryClient: QueryClient;
  activeToastRef: { current: ActiveProviderUpdateToast | null };
  isUpdatingAllRef: { current: boolean };
  progressToastDismissedRef: { current: boolean };
  setIsUpdatingAll: (value: boolean) => void;
}): Promise<void> {
  const {
    providers,
    queryClient,
    activeToastRef,
    isUpdatingAllRef,
    progressToastDismissedRef,
    setIsUpdatingAll,
  } = params;
  const activeNotificationKey = providerUpdateNotificationKey(providers);
  if (isUpdatingAllRef.current || providers.length === 0 || !activeNotificationKey) {
    return;
  }

  isUpdatingAllRef.current = true;
  progressToastDismissedRef.current = false;
  setIsUpdatingAll(true);
  const trackedToast = activeToastRef.current;
  const toastId =
    trackedToast?.toastId ??
    toastManager.add({
      type: "loading",
      title: t("common:common_updatingProviders"),
      description:
        providers.length === 1
          ? t("common:updating", { value0: providerStatusDisplayName(providers[0]!) })
          : t("common:updatingProviders", { value0: providers.length }),
      timeout: 0,
    });
  activeToastRef.current = { kind: "update", key: activeNotificationKey, toastId };
  const dismissProgressToast = () => {
    progressToastDismissedRef.current = true;
    if (activeToastRef.current?.toastId === toastId) {
      activeToastRef.current = null;
    }
    toastManager.close(toastId);
  };

  toastManager.update(toastId, {
    type: "loading",
    title: t("common:common_updatingProviders"),
    description:
      providers.length === 1
        ? t("common:updating", { value0: providerStatusDisplayName(providers[0]!) })
        : t("common:updatingProviders", { value0: providers.length }),
    actionProps: undefined,
    data: { onClose: dismissProgressToast },
    timeout: 0,
  });

  const failures: Array<{ provider: ServerProviderStatus; reason: string }> = [];

  try {
    const api = ensureNativeApi();
    for (const provider of providers) {
      try {
        const driver = provider.driver ?? provider.provider;
        if (!isProviderKind(driver)) {
          failures.push({
            provider,
            reason: "This provider driver cannot be updated by this Synara build.",
          });
          continue;
        }
        const result = await withProviderUpdateTimeout({
          provider: driver,
          request: api.server.updateProvider({
            provider: driver,
            ...(provider.instanceId ? { instanceId: provider.instanceId } : {}),
          }),
        });
        const refreshed = result.providers.find(
          (entry) =>
            (entry.driver ?? entry.provider) === driver &&
            (entry.instanceId ?? entry.provider) === (provider.instanceId ?? provider.provider),
        );
        const updateState = refreshed?.updateState;
        if (updateState?.status === "failed" || updateState?.status === "unchanged") {
          failures.push({
            provider,
            reason: updateState.message ?? "The update command did not complete successfully.",
          });
        } else if (refreshed?.versionAdvisory?.status === "behind_latest") {
          failures.push({
            provider,
            reason: "The provider still appears outdated after updating.",
          });
        }
      } catch (error) {
        failures.push({
          provider,
          reason: error instanceof Error ? error.message : "The update request failed.",
        });
      }
    }
  } catch (error) {
    for (const provider of providers) {
      failures.push({
        provider,
        reason:
          error instanceof Error ? error.message : "The provider update request could not start.",
      });
    }
  } finally {
    await queryClient
      .invalidateQueries({ queryKey: serverQueryKeys.config() })
      .catch(() => undefined);
    isUpdatingAllRef.current = false;
    setIsUpdatingAll(false);
  }

  if (progressToastDismissedRef.current || activeToastRef.current?.toastId !== toastId) {
    return;
  }

  if (failures.length > 0) {
    activeToastRef.current = null;
    const manualCommands = Array.from(
      new Set(
        failures
          .map(({ provider }) => provider.versionAdvisory?.updateCommand)
          .filter(
            (command): command is string =>
              typeof command === "string" && command.trim().length > 0,
          ),
      ),
    );
    const failureLines = failures
      .map(({ provider, reason }) => `${providerStatusDisplayName(provider)}: ${reason}`)
      .join("\n");
    toastManager.update(toastId, {
      type: "error",
      title:
        failures.length === providers.length
          ? t("common:common_providerUpdatesFailed")
          : t("common:common_someProviderUpdatesFailed"),
      description:
        manualCommands.length > 0
          ? t("common:copyTheCommandsBelowToUpdateManuallyInA", {
              failures: failureLines,
              count: manualCommands.length,
            })
          : failureLines,
      data: {
        onClose: dismissProgressToast,
        ...(manualCommands.length > 0 ? { copyText: manualCommands.join("\n") } : {}),
      },
      timeout: 0,
    });
    return;
  }

  activeToastRef.current = null;
  toastManager.update(toastId, {
    type: "success",
    title:
      providers.length === 1
        ? t("common:updated2", { value0: providerStatusDisplayName(providers[0]!) })
        : t("common:providersUpdated", { value0: providers.length }),
    description: t("common:common_refreshedProviderTools"),
    data: { onClose: dismissProgressToast },
    timeout: 6000,
  });
}

function ProviderUpdateNotifications({
  liveVersionCheckCompleted,
}: {
  readonly liveVersionCheckCompleted: boolean;
}) {
  const { t } = useTranslation();

  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { settings } = useAppSettings();
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const serverSettingsQuery = useQuery(serverSettingsQueryOptions());
  const providerUpdateServerSettings = serverSettingsQuery.data
    ? {
        ...serverSettingsQuery.data,
        enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
      }
    : null;
  const [isUpdatingAll, setIsUpdatingAll] = useState(false);
  const activeToastRef = useRef<ActiveProviderUpdateToast | null>(null);
  const isUpdatingAllRef = useRef(false);
  const progressToastDismissedRef = useRef(false);
  const outdatedProviders = getNotifiableProviderUpdateStatuses({
    providers: serverConfigQuery.data?.providers ?? [],
    hiddenProviders: settings.hiddenProviders,
    serverSettings: providerUpdateServerSettings,
    liveVersionCheckCompleted,
  });
  const oneClickProviders = outdatedProviders.filter(
    (provider) => !isProviderUpdateActive(provider),
  );
  const notificationKey = providerUpdateNotificationKey(outdatedProviders);

  const updateAll = useEffectEvent((providers: ReadonlyArray<ServerProviderStatus>) =>
    runProviderUpdateAll({
      providers,
      queryClient,
      activeToastRef,
      isUpdatingAllRef,
      progressToastDismissedRef,
      setIsUpdatingAll,
    }),
  );

  useEffect(() => {
    const activeToast = activeToastRef.current;
    if (activeToast?.kind === "prompt" && activeToast.key !== notificationKey) {
      toastManager.close(activeToast.toastId);
      activeToastRef.current = null;
    }

    if (
      outdatedProviders.length === 0 ||
      oneClickProviders.length === 0 ||
      !notificationKey ||
      isUpdatingAll ||
      activeToastRef.current ||
      seenProviderUpdateNotificationKeys.has(notificationKey)
    ) {
      return;
    }

    seenProviderUpdateNotificationKeys.add(notificationKey);

    const firstProvider = outdatedProviders[0]!;
    const additionalCount = outdatedProviders.length - 1;
    const providerName = providerStatusDisplayName(firstProvider);
    const title =
      outdatedProviders.length === 1
        ? t("common:updateAvailable", { value0: providerName })
        : t("common:providerUpdatesAvailable", { value0: outdatedProviders.length });
    const description =
      outdatedProviders.length === 1
        ? t("common:hasANewerVersionAvailable", { value0: providerName })
        : t("common:updatesAvailableForAndMoreProviders", {
            provider: providerName,
            count: additionalCount,
          });

    let toastId!: ProviderUpdateToastId;
    const closeTrackedPrompt = () => {
      if (activeToastRef.current?.toastId === toastId) {
        activeToastRef.current = null;
      }
      toastManager.close(toastId);
    };
    toastId = toastManager.add({
      type: "warning",
      title,
      description,
      timeout: 0,
      actionProps: {
        children: t("common:providerReviewUpdates"),
        onClick: () => {
          if (activeToastRef.current?.toastId === toastId) {
            toastManager.close(toastId);
            activeToastRef.current = null;
          }
          void navigate({
            to: "/settings",
            search: { section: "providers", target: SETTINGS_TARGETS.providerUpdates },
          });
        },
      },
      data: {
        onClose: closeTrackedPrompt,
        secondaryActionProps: {
          children: t("common:providerUpdateAll"),
          onClick: () => {
            void updateAll(oneClickProviders);
          },
        },
      },
    });
    activeToastRef.current = { kind: "prompt", key: notificationKey, toastId };
  }, [isUpdatingAll, navigate, notificationKey, oneClickProviders, outdatedProviders, t]);

  return null;
}

function GlobalShortcutsDialog() {
  const [open, setOpen] = useState(false);
  const { focusedThreadId, activeProject } = useFocusedChatContext();
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  useDesktopMenuShortcuts(serverConfigQuery.data?.keybindings);
  useDesktopQuickChatShortcuts(serverConfigQuery.data?.keybindings);
  const keybindings = serverConfigQuery.data?.keybindings ?? [];
  const platform = getNavigatorPlatform();
  const activeThreadTerminalState = useTerminalStateStore((state) =>
    focusedThreadId
      ? selectThreadTerminalState(state.terminalStateByThreadId, focusedThreadId)
      : null,
  );
  const terminalOpen = activeThreadTerminalState?.terminalOpen ?? false;
  const terminalWorkspaceOpen = shouldRenderTerminalWorkspace({
    presentationMode: activeThreadTerminalState?.presentationMode ?? "drawer",
    terminalOpen,
  });

  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (typeof onMenuAction !== "function") {
      return;
    }

    const unsubscribe = onMenuAction((action) => {
      if (action === "show-shortcuts") {
        setOpen(true);
      }
    });

    return () => {
      unsubscribe?.();
    };
  }, []);

  const [hasOpened, setHasOpened] = useState(false);
  if (open && !hasOpened) setHasOpened(true);

  if (!hasOpened) return null;

  return (
    <Suspense fallback={null}>
      <ShortcutsDialog
        open={open}
        onOpenChange={setOpen}
        keybindings={keybindings}
        projectScripts={activeProject?.kind === "project" ? activeProject.scripts : []}
        platform={platform}
        context={{
          terminalFocus: isTerminalFocused(),
          terminalOpen,
          terminalWorkspaceOpen,
        }}
      />
    </Suspense>
  );
}

function GlobalFeedbackDialog() {
  const isOpen = useFeedbackDialogStore((state) => state.isOpen);
  const initialCategory = useFeedbackDialogStore((state) => state.initialCategory);
  const setOpen = useFeedbackDialogStore((state) => state.setOpen);

  const [hasOpened, setHasOpened] = useState(false);
  if (isOpen && !hasOpened) setHasOpened(true);

  if (!hasOpened) return null;

  return (
    <Suspense fallback={null}>
      <FeedbackDialog open={isOpen} initialCategory={initialCategory} onOpenChange={setOpen} />
    </Suspense>
  );
}

// The dialog pulls in the provider sign-in terminal (xterm), so it loads lazily on first open.
const OnboardingDialog = lazy(() =>
  import("../onboarding/OnboardingDialog").then((module) => ({
    default: module.OnboardingDialog,
  })),
);

function GlobalOnboardingDialog() {
  const onboarding = useOnboarding();
  const [hasOpened, setHasOpened] = useState(false);
  if (onboarding.isOpen && !hasOpened) setHasOpened(true);
  if (!hasOpened) return null;
  return (
    <Suspense fallback={null}>
      <OnboardingDialog
        open={onboarding.isOpen}
        onOpenChange={onboarding.onOpenChange}
        onComplete={onboarding.complete}
      />
    </Suspense>
  );
}

const FeatureTourDialog = lazy(() =>
  import("../components/FeatureTourDialog").then((module) => ({
    default: module.FeatureTourDialog,
  })),
);

function GlobalFeatureTourDialog() {
  const requested = useFeatureTourStore((state) => state.tour !== null);
  const [hasOpened, setHasOpened] = useState(false);
  if (requested && !hasOpened) setHasOpened(true);
  if (!hasOpened) return null;
  return (
    <Suspense fallback={null}>
      <FeatureTourDialog />
    </Suspense>
  );
}

const ProjectImportDialog = lazy(() =>
  import("../projectImport/ProjectImportDialog").then((module) => ({
    default: module.ProjectImportDialog,
  })),
);

function GlobalProjectImportDialog() {
  const isOpen = useProjectImportDialogStore((store) => store.isOpen);
  const [hasOpened, setHasOpened] = useState(false);
  if (isOpen && !hasOpened) setHasOpened(true);
  if (!isOpen && !hasOpened) return null;
  return (
    <Suspense fallback={null}>
      <ProjectImportDialog />
    </Suspense>
  );
}

function GlobalWhatsNewSurface() {
  const {
    currentEntry,
    allEntries,
    currentVersion,
    isPopoutVisible,
    isDialogOpen,
    openDialog,
    dismissPopout,
    onDialogOpenChange,
  } = useWhatsNew();

  if (!currentEntry) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      {isPopoutVisible && (
        <WhatsNewPopoutCard
          entry={currentEntry}
          currentVersion={currentVersion}
          onOpen={openDialog}
          onDismiss={dismissPopout}
        />
      )}
      {isDialogOpen ? (
        <WhatsNewDialog
          open={isDialogOpen}
          onOpenChange={onDialogOpenChange}
          currentEntry={currentEntry}
          allEntries={allEntries}
          currentVersion={currentVersion}
        />
      ) : null}
    </Suspense>
  );
}

function RootRouteErrorView({ error, reset }: ErrorComponentProps) {
  const { t } = useTranslation();

  const message = errorMessage(error);
  const details = errorDetails(error);

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-10 text-foreground sm:px-6">
      <div className="pointer-events-none absolute inset-0 opacity-80">
        <div className="absolute inset-x-0 top-0 h-44 bg-[radial-gradient(44rem_16rem_at_top,color-mix(in_srgb,var(--color-red-500)_16%,transparent),transparent)]" />
        <div className="absolute inset-0 bg-[linear-gradient(145deg,color-mix(in_srgb,var(--background)_90%,var(--color-black))_0%,var(--background)_55%)]" />
      </div>

      <section className="relative w-full max-w-xl rounded-2xl border border-border bg-card/90 p-6 shadow-2xl shadow-black/20 backdrop-blur-md sm:p-8">
        <p className="text-ui-sm font-semibold text-muted-foreground">{APP_DISPLAY_NAME}</p>
        <h1 className="mt-3 text-2xl font-semibold sm:text-3xl">
          {t("common:somethingWentWrong")}
        </h1>
        <p className="mt-2 text-ui leading-relaxed text-muted-foreground">{message}</p>

        <div className="mt-5 flex flex-wrap gap-2">
          <Button size="sm" className={dialogActionButtonClassName} onClick={() => reset()}>
            {t("chat:profile_tryAgain")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className={dialogActionButtonClassName}
            onClick={() => window.location.reload()}
          >
            {t("common:common_reloadApp")}
          </Button>
        </div>

        <details className="group mt-5 overflow-hidden rounded-lg border border-border bg-background/55">
          <summary className="cursor-pointer list-none px-3 py-2 text-ui leading-snug font-medium text-muted-foreground">
            <span className="group-open:hidden">{t("common:common_showErrorDetails")}</span>
            <span className="hidden group-open:inline">{t("common:common_hideErrorDetails")}</span>
          </summary>
          <pre className="max-h-56 overflow-auto border-t border-border bg-background/80 px-3 py-2 text-xs text-foreground">
            {details}
          </pre>
        </details>
      </section>
    </div>
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return t("common:common_unexpectedRouterError");
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    return "No additional error details are available.";
  }
}

function appendBounded<T>(items: T[], item: T, limit: number): void {
  const normalizedLimit = Math.max(1, Math.floor(limit));
  if (items.length >= normalizedLimit) {
    items.splice(0, items.length - normalizedLimit + 1);
  }
  items.push(item);
}

function addBoundedSetValue<T>(set: Set<T>, value: T, limit: number): void {
  const normalizedLimit = Math.max(1, Math.floor(limit));
  if (set.has(value)) {
    set.delete(value);
  }
  while (set.size >= normalizedLimit) {
    const oldestValue = set.values().next().value as T | undefined;
    if (oldestValue === undefined) {
      break;
    }
    set.delete(oldestValue);
  }
  set.add(value);
}

function shouldFlushDomainEventImmediately(
  event: OrchestrationEvent,
  immediatelyFlushedAssistantMessageIds: Set<string>,
): boolean {
  if (event.type !== "thread.message-sent" || event.payload.role !== "assistant") {
    return false;
  }

  if (!event.payload.streaming) {
    immediatelyFlushedAssistantMessageIds.delete(event.payload.messageId);
    return false;
  }

  if (immediatelyFlushedAssistantMessageIds.has(event.payload.messageId)) {
    return false;
  }

  addBoundedSetValue(
    immediatelyFlushedAssistantMessageIds,
    event.payload.messageId,
    IMMEDIATE_ASSISTANT_FLUSH_ID_LIMIT,
  );
  return true;
}

function isThreadDetailEventForThread(event: OrchestrationEvent, threadId: ThreadId): boolean {
  return isThreadDetailEventFor(event, threadId);
}

// A dispatch with no observed echo must force re-sync: a lost session-set(running) event leaves store state stale.
function shouldPollThreadDetailCatchup(threadId: ThreadId): boolean {
  const thread = getThreadFromState(useStore.getState(), threadId);
  return (
    isSessionOrLatestTurnRunning(thread?.session?.orchestrationStatus, thread?.latestTurn?.state) ||
    hasPendingTurnDispatch(threadId)
  );
}

function isPendingInteractionDetailMissing(threadId: ThreadId): boolean {
  const thread = getThreadFromState(useStore.getState(), threadId);
  if (!thread) {
    return false;
  }
  const options = {
    latestTurnId: thread.latestTurn?.turnId,
  };
  const hasMatchingSettlement = (
    interactionKind: "approval" | "userInput",
    request: { readonly requestId: string; readonly lifecycleGeneration?: string },
  ) =>
    thread.pendingInteractions?.some(
      (interaction) =>
        interaction.interactionKind === interactionKind &&
        interaction.requestId === request.requestId &&
        (interaction.lifecycleGeneration ?? undefined) === request.lifecycleGeneration,
    ) === true;

  if (thread.hasPendingApprovals === true) {
    const actionableApprovals = derivePendingApprovals(
      thread.activities,
      thread.pendingInteractions,
      {
        ...options,
        authoritativeHasPending: true,
      },
    );
    if (actionableApprovals.length === 0) {
      const replayedApprovals = derivePendingApprovals(thread.activities, undefined, {
        ...options,
        authoritativeHasPending: true,
      });
      if (
        replayedApprovals.length === 0 ||
        replayedApprovals.some((request) => !hasMatchingSettlement("approval", request))
      ) {
        return true;
      }
    }
  }

  if (thread.hasPendingUserInput === true) {
    const actionableUserInputs = derivePendingUserInputs(
      thread.activities,
      thread.pendingInteractions,
      {
        ...options,
        authoritativeHasPending: true,
      },
    );
    if (actionableUserInputs.length === 0) {
      const replayedUserInputs = derivePendingUserInputs(thread.activities, undefined, {
        ...options,
        authoritativeHasPending: true,
      });
      if (
        replayedUserInputs.length === 0 ||
        replayedUserInputs.some((request) => !hasMatchingSettlement("userInput", request))
      ) {
        return true;
      }
    }
  }

  return false;
}

function shouldReconcileThreadProjection(threadId: ThreadId): boolean {
  const thread = getThreadFromState(useStore.getState(), threadId);
  return (
    isSessionOrLatestTurnStartingOrRunning(
      thread?.session?.orchestrationStatus,
      thread?.latestTurn?.state,
    ) ||
    thread?.messages.some((message) => message.role === "assistant" && message.streaming) ===
      true ||
    isPendingInteractionDetailMissing(threadId) ||
    hasPendingTurnDispatch(threadId)
  );
}

function releaseOrphanedThreadDetail(input: {
  readonly releasedThreadIds: readonly ThreadId[];
  readonly keptThreadIds?: ReadonlySet<ThreadId> | undefined;
}): void {
  const orphanedThreadIds = selectOrphanedThreadDetailIds({
    releasedThreadIds: input.releasedThreadIds,
    isRetained: isThreadDetailRetained,
    keptThreadIds: input.keptThreadIds,
  });
  if (orphanedThreadIds.length === 0) {
    return;
  }
  useStore.getState().evictThreadDetails(orphanedThreadIds);
}

function EventRouter() {
  // Effects use the module-level `t`: it reads the current catalog when a toast fires,
  // so the subscription effect does not need to re-run for it.
  useDeviceEventBridge();
  useComputerEventBridge();
  const syncServerShellSnapshot = useStore((store) => store.syncServerShellSnapshot);
  const syncServerThreadDetailHotPath = useStore((store) => store.syncServerThreadDetailHotPath);
  const applyShellEvent = useStore((store) => store.applyShellEvent);
  const applyShellEvents = useStore((store) => store.applyShellEvents);
  const applyOrchestrationEventsHotPath = useStore(
    (store) => store.applyOrchestrationEventsHotPath,
  );
  const setProjectExpanded = useStore((store) => store.setProjectExpanded);
  const removeOrphanedTerminalStates = useTerminalStateStore(
    (store) => store.removeOrphanedTerminalStates,
  );
  const setServerWorkspacePaths = useWorkspacePathsStore((store) => store.setServerWorkspacePaths);
  const serverThreadIds = useStore((store) => store.threadIds ?? EMPTY_THREAD_IDS);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const pathname = useCommittedPathname();
  const canvasWorkId = useParams({ strict: false, select: (params) => params.workId ?? null });
  const routeThreadId = useParams({
    strict: false,
    select: (params) => (params.threadId ? ThreadId.makeUnsafe(params.threadId) : null),
  });
  const routeSearch = useDiffRouteSearch();
  const activeSplitView = useSplitViewStore(
    useMemo(() => selectSplitView(routeSearch.splitViewId ?? null), [routeSearch.splitViewId]),
  );
  // Synara Infinity mounts a ChatView per live pane on a thread-less route, so each needs
  // a detail lease like a split-view pane, and so does the thread its open inspector shows
  // (even with its pane off screen). Both are empty outside `/infinity`.
  const infinityLiveThreadIds = useInfinityStore((store) => store.liveThreadIds);
  const infinityInspectedThreadId = useInfinityStore((store) => store.inspectedThreadId);
  const infinityThreadIds = useMemo(
    () => infinityLeasedThreadIds(infinityLiveThreadIds, infinityInspectedThreadId),
    [infinityInspectedThreadId, infinityLiveThreadIds],
  );
  const hostThreadIds = useMemo(
    () =>
      activeSplitView
        ? resolveSplitViewThreadIds(activeSplitView)
        : routeThreadId
          ? [routeThreadId]
          : infinityThreadIds,
    [activeSplitView, infinityThreadIds, routeThreadId],
  );
  const dockStateByThreadId = useRightDockStore((store) => store.dockStateByThreadId);
  const isGitHubInboxRoute = pathname === "/pull-requests" || pathname === "/pull-requests/";
  const isMatesRoute = isMatesPagePath(pathname);
  const matesSearchMate = useSearch({
    strict: false,
    select: (search) => (typeof search.mate === "string" ? search.mate : null),
  });
  const matesSearchTask = useSearch({
    strict: false,
    select: (search) => (typeof search.task === "string" ? search.task : null),
  });
  const matesData = useMatesStore((store) => (isMatesRoute ? store.data : null));
  const matesPageThreads = useMemo(
    () =>
      isMatesRoute && matesData
        ? matesPageThreadIds(matesData, { mate: matesSearchMate, task: matesSearchTask })
        : EMPTY_THREAD_IDS,
    [isMatesRoute, matesData, matesSearchMate, matesSearchTask],
  );
  // Whose dock is on screen: the chat's (or the split panes'), or on `/infinity` only the
  // inspected thread's, shown open as the inspector shows it, not every live pane's saved
  // side-chat tab.
  const visibleDocks = useMemo(
    () =>
      activeSplitView || routeThreadId
        ? { hostThreadIds, dockStateByThreadId }
        : infinityVisibleDockStates(dockStateByThreadId, infinityInspectedThreadId),
    [activeSplitView, dockStateByThreadId, hostThreadIds, infinityInspectedThreadId, routeThreadId],
  );
  const visibleThreadIds = useMemo(
    () => [
      ...hostThreadIds,
      ...matesPageThreads,
      ...resolveVisibleDockSidechatThreadIds({
        dockRendered: routeSearch.view !== "editor",
        dockStateByThreadId: visibleDocks.dockStateByThreadId,
        hostThreadIds: isGitHubInboxRoute
          ? [...visibleDocks.hostThreadIds, GITHUB_INBOX_DOCK_HOST_ID]
          : canvasWorkId
            ? [...visibleDocks.hostThreadIds, canvasDockHostId(canvasWorkId)]
            : visibleDocks.hostThreadIds,
      }),
    ],
    [
      canvasWorkId,
      hostThreadIds,
      isGitHubInboxRoute,
      matesPageThreads,
      routeSearch.view,
      visibleDocks,
    ],
  );
  const retainedThreadIds = useRetainedThreadDetailIds();
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const serverThreadIdSet = useMemo(() => new Set(serverThreadIds), [serverThreadIds]);
  const isSpaceLanding = useSearch({
    strict: false,
    select: (search) => typeof search.space === "string" && search.space.length > 0,
  });
  const speculativeRestoredThreadId = useMemo(() => {
    if (pathname !== "/" || isSpaceLanding || hostThreadIds.length > 0) {
      return null;
    }
    const rememberedThreadId = readSidebarUiState().lastThreadRoute?.threadId?.trim();
    if (!rememberedThreadId) {
      return null;
    }
    const threadId = ThreadId.makeUnsafe(rememberedThreadId);
    if (threadsHydrated && !serverThreadIdSet.has(threadId)) {
      return null;
    }
    return threadId;
  }, [hostThreadIds.length, isSpaceLanding, pathname, serverThreadIdSet, threadsHydrated]);
  const effectiveVisibleThreadIds = useMemo(
    () =>
      speculativeRestoredThreadId
        ? [...visibleThreadIds, speculativeRestoredThreadId]
        : visibleThreadIds,
    [speculativeRestoredThreadId, visibleThreadIds],
  );
  const sidebarThreadSummaryById = useStore((store) => store.sidebarThreadSummaryById);
  const sidechatThreadIdSet = useMemo(
    () =>
      new Set(
        [...visibleThreadIds, ...retainedThreadIds].filter((threadId) =>
          isSidechatThread(sidebarThreadSummaryById[threadId] ?? {}),
        ),
      ),
    [visibleThreadIds, retainedThreadIds, sidebarThreadSummaryById],
  );
  const currentVisibleThreadIdsRef = useRef(visibleThreadIds);
  const nextRetainableVisibleThreadIds = useMemo(
    () =>
      visibleThreadIds.filter(
        (threadId) => serverThreadIdSet.has(threadId) && !sidechatThreadIdSet.has(threadId),
      ),
    [serverThreadIdSet, sidechatThreadIdSet, visibleThreadIds],
  );
  const [stableRetainableVisibleThreadIds, setStableRetainableVisibleThreadIds] = useState(
    nextRetainableVisibleThreadIds,
  );
  const retainableVisibleThreadIdsChanged = !arraysShallowEqual(
    stableRetainableVisibleThreadIds,
    nextRetainableVisibleThreadIds,
  );
  if (retainableVisibleThreadIdsChanged) {
    setStableRetainableVisibleThreadIds(nextRetainableVisibleThreadIds);
  }
  const retainableVisibleThreadIds = retainableVisibleThreadIdsChanged
    ? nextRetainableVisibleThreadIds
    : stableRetainableVisibleThreadIds;
  // serverThreads re-emits on every streaming update; an identity-changing lease list would enqueue a no-op reconcile per render.
  const nextSubscribedThreadIds = resolveThreadDetailSubscriptionLeaseIds({
    visibleThreadIds: effectiveVisibleThreadIds,
    retainedThreadIds,
    serverThreadIds: serverThreadIdSet,
    retentionExcludedThreadIds: sidechatThreadIdSet,
  });
  const [stableSubscribedThreadIds, setStableSubscribedThreadIds] =
    useState(nextSubscribedThreadIds);
  const subscribedThreadIdsChanged = !arraysShallowEqual(
    stableSubscribedThreadIds,
    nextSubscribedThreadIds,
  );
  if (subscribedThreadIdsChanged) {
    setStableSubscribedThreadIds(nextSubscribedThreadIds);
  }
  const subscribedThreadIds = subscribedThreadIdsChanged
    ? nextSubscribedThreadIds
    : stableSubscribedThreadIds;
  const pathnameRef = useRef(pathname);
  const handledBootstrapThreadIdRef = useRef<string | null>(null);
  const visibleThreadIdsRef = useRef(subscribedThreadIds);
  const reconcileThreadSubscriptionsRef = useRef<
    ((threadIds: readonly ThreadId[]) => Promise<void>) | null
  >(null);

  useEffect(() => {
    pathnameRef.current = pathname;
    visibleThreadIdsRef.current = subscribedThreadIds;
    currentVisibleThreadIdsRef.current = visibleThreadIds;
    // Retention must know what is on screen: an evicted visible thread keeps its shell row and renders empty.
    setVisibleThreadDetailIds(visibleThreadIds);
  }, [pathname, subscribedThreadIds, visibleThreadIds]);

  useLayoutEffect(() => {
    const releases = retainableVisibleThreadIds.map((threadId) =>
      retainThreadDetailSubscription(threadId),
    );
    return () => {
      for (const release of releases) {
        release();
      }
    };
  }, [retainableVisibleThreadIds]);

  useEffect(() => {
    const api = readNativeApi();
    if (!api) return;
    let disposed = false;
    let needsProviderInvalidation = false;
    let needsBroadGitInvalidation = false;
    let pendingGitInvalidationThreadIds = new Set<ThreadId>();
    let pendingLocalGitInvalidationThreadIds = new Set<ThreadId>();
    let pendingProjectFileInvalidationThreadIds = new Set<ThreadId>();
    let pendingTurnDiffInvalidationThreadIds = new Set<ThreadId>();
    let pendingStudioOutputInvalidationThreadIds = new Set<ThreadId>();
    let pendingDomainEvents: OrchestrationEvent[] = [];
    const pendingBackgroundDomainEventsByThread = new Map<ThreadId, OrchestrationEvent[]>();
    let backgroundDomainEventFlushTimer: number | null = null;
    const BACKGROUND_DOMAIN_EVENT_FLUSH_VISIBLE_MS = 1_000;
    const BACKGROUND_DOMAIN_EVENT_FLUSH_HIDDEN_MS = 2_500;
    const QUERY_INVALIDATION_THROTTLE_MS = 1_000;
    const MAX_CONSECUTIVE_INPUT_YIELD_DEFERRALS = 2;
    let consecutiveInputYieldDeferrals = 0;
    let inputYieldFlushTimer: number | null = null;
    const hasPendingUserInput = (): boolean => {
      if (typeof navigator === "undefined") return false;
      const scheduling = (
        navigator as Navigator & {
          readonly scheduling?: { readonly isInputPending?: () => boolean };
        }
      ).scheduling;
      return scheduling?.isInputPending?.() === true;
    };
    const isPureStreamingTextBatch = (events: ReadonlyArray<OrchestrationEvent>): boolean =>
      events.length > 0 &&
      events.every(
        (event) =>
          event.type === "thread.message-sent" &&
          event.payload.role === "assistant" &&
          event.payload.streaming === true,
      );
    const immediatelyFlushedAssistantMessageIds = new Set<string>();
    // Set while a batched cursor-resume replay is being queued: the batch ends
    // with one synchronous flush, so no event inside it may flush on its own.
    let queueingThreadReplayBatch = false;
    let providerDiscoveryInvalidationFingerprint: string | null = null;
    let shellSnapshotSequence = -1;
    let awaitingShellFence = true;
    let shellSubscriptionGeneration = 0;
    let shellSnapshotReceivedGeneration = -1;
    let pendingShellEvents: OrchestrationShellStreamEvent[] = [];
    const threadStates = new ThreadSubscriptionRegistry();
    let nextThreadSubscriptionGeneration = 0;
    let reconcileThreadSubscriptionsChain = Promise.resolve();

    const armThreadProjectionTerminalFence = (threadId: ThreadId, sequence: number): void => {
      threadStates.armTerminalFence(threadId, sequence, Date.now());
      threadStates.set(
        threadId,
        "nextProjectionReconcileAt",
        Date.now() + THREAD_DETAIL_TERMINAL_FENCE_RECONCILE_DELAY_MS,
      );
    };

    const clearThreadProjectionTerminalFence = (threadId: ThreadId): void => {
      threadStates.clear(threadId, "terminalFence");
    };

    const isDraftThreadAwaitingProjection = (threadId: ThreadId): boolean => {
      if (useComposerDraftStore.getState().draftThreadsByThreadId[threadId] === undefined) {
        return false;
      }
      return (
        threadStates.get(threadId, "snapshotSequence") === undefined ||
        getThreadFromState(useStore.getState(), threadId) === undefined
      );
    };

    const resolveThreadCatchupBackoff = (threadId: ThreadId): ThreadCatchupBackoff => {
      const turnId = getThreadFromState(useStore.getState(), threadId)?.latestTurn?.turnId ?? null;
      let entry = threadStates.get(threadId, "catchupBackoff");
      if (entry === undefined || entry.turnId !== turnId) {
        entry = {
          turnId,
          replayNoopStreak: 0,
          nextReplayAt: 0,
          reconcileNoopStreak: 0,
          appliedEventSerial: 0,
          emptyReplayAtEventSerial: null,
          lastProjectionReconciledAt: null,
          liveDeferralAnchorAt: null,
        };
        threadStates.set(threadId, "catchupBackoff", entry);
      }
      return entry;
    };
    const noteThreadReplayResult = (threadId: ThreadId, appliedEventCount: number): void => {
      const entry = resolveThreadCatchupBackoff(threadId);
      if (appliedEventCount > 0) {
        entry.replayNoopStreak = 0;
        entry.nextReplayAt = 0;
        return;
      }
      entry.emptyReplayAtEventSerial = entry.appliedEventSerial;
      entry.replayNoopStreak = Math.min(
        entry.replayNoopStreak + 1,
        THREAD_DETAIL_REPLAY_MAX_NOOP_STREAK,
      );
      entry.nextReplayAt =
        Date.now() + THREAD_DETAIL_CATCHUP_INTERVAL_MS * 2 ** entry.replayNoopStreak;
    };
    const noteThreadReconcileResult = (threadId: ThreadId, wasNoop: boolean): void => {
      const entry = resolveThreadCatchupBackoff(threadId);
      entry.reconcileNoopStreak = wasNoop
        ? Math.min(
            entry.reconcileNoopStreak + 1,
            THREAD_DETAIL_PROJECTION_RECONCILE_MAX_NOOP_STREAK,
          )
        : 0;
    };
    // An unsent local draft without an active dispatch is not out of sync; let its poll back off instead of polling SQLite every 5s.
    const hasThreadProjectionRepairPending = (threadId: ThreadId): boolean =>
      threadStates.get(threadId, "terminalFence") !== undefined || hasPendingTurnDispatch(threadId);
    const nextThreadProjectionReconcileDelayMs = (threadId: ThreadId): number => {
      if (hasThreadProjectionRepairPending(threadId)) {
        const entry = resolveThreadCatchupBackoff(threadId);
        entry.reconcileNoopStreak = 0;
        return THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS;
      }
      const entry = resolveThreadCatchupBackoff(threadId);
      return THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS * 2 ** entry.reconcileNoopStreak;
    };

    const backgroundShellUpdates = createBackgroundShellBatch((batch) => {
      applyShellEvents(batch);
      if (batch.some(({ thread }) => thread.archivedAt != null))
        removeOrphanedTerminalsForCurrentState();
    }, PENDING_SHELL_EVENT_BUFFER_LIMIT);

    const beginThreadSubscription = (threadId: ThreadId) => {
      backgroundShellUpdates.flush();
      // Seed the live cursor on resume so events apply at once; buffering for a snapshot caused the resubscribe race that re-shipped history.
      const resumeCursor = getThreadDetailResumeCursor(threadId);
      nextThreadSubscriptionGeneration += 1;
      threadStates.beginSubscription(threadId, {
        resumeCursor,
        pendingEvents: createPreSnapshotThreadEventBuffer(),
        subscriptionGeneration: nextThreadSubscriptionGeneration,
        nextProjectionReconcileAt: Date.now() + THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS,
      });
    };

    const threadOverflowToastId = (threadId: ThreadId) => `stream-overflow:thread:${threadId}`;

    // The reducer ignores detail events for threads the store lacks; advancing the cursor first would vouch for events that never landed.
    const openLiveArtifact = createArtifactPaneOpener();
    const applyFencedThreadEvent = (
      threadId: ThreadId,
      event: OrchestrationEvent,
      source: "stream" | "replay",
    ): boolean => {
      const state = useStore.getState();
      if (!getThreadFromState(state, threadId)) {
        threadStates.clear(threadId, "snapshotSequence");
        threadStates.clear(threadId, "pendingEvents");
        clearThreadDetailResumeCursor(threadId);
        if (threadStates.isSubscribed(threadId)) {
          void reconcileThreadProjection(threadId).catch(() => undefined);
        }
        return false;
      }
      threadStates.set(threadId, "snapshotSequence", event.sequence);
      advanceThreadDetailResumeCursor(threadId, event.sequence);
      queueDomainEvent(event);
      if (
        source === "stream" &&
        event.type === "thread.activity-appended" &&
        event.payload.activity.kind === "visual.shown"
      ) {
        const access = queryClient.getQueryData(serverConfigQueryOptions().queryKey)?.artifacts;
        if (access?.access === "granted")
          openLiveArtifact(threadId, event.payload.activity, access.ownerScope);
      }
      // Catch-up replay can advance a dead stream's cursor; only that stream's
      // own delivery proves recovery and can dismiss its exhausted failure.
      if (source === "stream" && state.threadDetailSyncById?.[threadId] === "failed") {
        useStore.getState().clearThreadDetailSyncFailure(threadId);
        toastManager.close(threadOverflowToastId(threadId));
      }
      const backoff = threadStates.get(threadId, "catchupBackoff");
      if (backoff !== undefined) {
        backoff.replayNoopStreak = 0;
        backoff.nextReplayAt = 0;
        backoff.appliedEventSerial += 1;
      }
      if (source === "stream") threadStates.set(threadId, "lastLiveEventAt", Date.now());
      return true;
    };

    const flushThreadBuffer = (threadId: ThreadId, snapshotSequence: number) => {
      const { events, lostEvents } = drainPreSnapshotThreadEvents(
        threadStates.get(threadId, "pendingEvents"),
        threadStates.get(threadId, "snapshotSequence") ?? snapshotSequence,
      );
      threadStates.clear(threadId, "pendingEvents");
      if (lostEvents) {
        threadStates.clear(threadId, "snapshotSequence");
        threadStates.set(threadId, "pendingEvents", createPreSnapshotThreadEventBuffer());
        void refreshThreadSnapshot(threadId);
        return;
      }
      for (const event of events) {
        if (!applyFencedThreadEvent(threadId, event, "stream")) {
          return;
        }
      }
    };

    const flushShellBuffer = (snapshotSequence: number) => {
      const nextPending = pendingShellEvents
        .filter((event) => event.sequence > snapshotSequence)
        .toSorted((left, right) => left.sequence - right.sequence);
      pendingShellEvents = [];
      const last = nextPending.at(-1);
      if (!last) return;
      shellSnapshotSequence = Math.max(shellSnapshotSequence, last.sequence);
      applyShellEvents(nextPending);
      forgetRemovedThreadPanels(nextPending);
    };

    const reconcileThreadSubscriptions = async (threadIds: readonly ThreadId[]) => {
      const nextThreadIds = new Set(threadIds);
      const leasedBeforeRemovals = threadStates.subscribedThreadIds();
      const activeCountBeforeRemovals = leasedBeforeRemovals.length;
      const removals = leasedBeforeRemovals.filter((threadId) => !nextThreadIds.has(threadId));
      const additions = [...nextThreadIds].filter(
        (threadId) => !threadStates.isSubscribed(threadId),
      );
      if (removals.length === 0 && additions.length === 0) {
        return;
      }

      const mustReleaseBeforeSubscribing =
        removals.length > 0 &&
        activeCountBeforeRemovals + additions.length > WS_STREAM_LIMITS.threadPerClient;
      for (const threadId of removals) {
        threadStates.forget(threadId);
      }
      // A retention eviction can refresh a thread whose lease is dropping, so its snapshot may land after; free it or it stays forever.
      releaseOrphanedThreadDetail({ releasedThreadIds: removals });
      const unsubscribePromise =
        removals.length > 0
          ? Promise.all(
              removals.map((threadId) =>
                api.orchestration.unsubscribeThread({ threadId }).catch(() => undefined),
              ),
            )
          : null;
      if (mustReleaseBeforeSubscribing && unsubscribePromise) {
        await unsubscribePromise;
        if (disposed) return;
      }

      for (const threadId of additions) {
        beginThreadSubscription(threadId);
        threadStates.markSubscribed(threadId);
      }
      const subscribePromise =
        additions.length > 0
          ? Promise.all(
              additions.map((threadId) =>
                api.orchestration
                  .subscribeThread(buildThreadSubscribeInput(threadId))
                  .catch(() => undefined),
              ),
            )
          : null;
      if (subscribePromise) {
        await subscribePromise;
      }
      if (!mustReleaseBeforeSubscribing && unsubscribePromise) {
        await unsubscribePromise;
      }
    };

    const enqueueThreadSubscriptionOperation = (operation: () => Promise<void>) => {
      reconcileThreadSubscriptionsChain = reconcileThreadSubscriptionsChain
        .catch(() => undefined)
        .then(() => {
          if (!disposed) return operation();
        });
      return reconcileThreadSubscriptionsChain;
    };

    const unregisterThreadDetailSyncRetry = registerThreadDetailSyncRetry((threadId) =>
      enqueueThreadSubscriptionOperation(async () => {
        if (disposed || !threadStates.isSubscribed(threadId)) return;
        beginThreadSubscription(threadId);
        const generation = threadStates.get(threadId, "subscriptionGeneration");
        useStore.getState().clearThreadDetailSyncFailure(threadId);
        try {
          await api.orchestration.subscribeThread(buildThreadSubscribeInput(threadId));
        } catch {
          if (
            disposed ||
            !threadStates.isSubscribed(threadId) ||
            threadStates.get(threadId, "subscriptionGeneration") !== generation
          )
            return;
          useStore.getState().markThreadDetailSyncFailed(threadId);
          toastManager.add({
            id: `stream-overflow:retry-failed:${threadId}`,
            type: "error",
            title: t("common:unableToResumeThreadUpdates"),
            description: t("common:tryAgainWhenTheServerResponds"),
            data: { threadId },
          });
        }
      }),
    );

    const enqueueThreadSubscriptionReconcile = (threadIds: readonly ThreadId[]) => {
      const nextThreadIds = [...threadIds];
      return enqueueThreadSubscriptionOperation(() => reconcileThreadSubscriptions(nextThreadIds));
    };

    const refreshThreadSnapshot = (threadId: ThreadId): Promise<void> => {
      if (threadStates.get(threadId, "snapshotRequestInFlight")) {
        // The in-flight snapshot predates the trigger (e.g. an eviction), so re-arm instead of dropping it and leaving the thread blank.
        threadStates.set(threadId, "snapshotRefreshPending", true);
        return Promise.resolve();
      }
      threadStates.set(threadId, "snapshotRequestInFlight", true);
      return enqueueThreadSubscriptionOperation(async () => {
        if (disposed || !threadStates.isSubscribed(threadId)) {
          return;
        }
        await api.orchestration.unsubscribeThread({ threadId }).catch(() => undefined);
        if (disposed || !threadStates.isSubscribed(threadId)) {
          return;
        }
        clearThreadDetailResumeCursor(threadId);
        await api.orchestration.subscribeThread({ threadId }).catch(() => undefined);
      }).finally(() => {
        threadStates.clear(threadId, "snapshotRequestInFlight");
        if (!threadStates.take(threadId, "snapshotRefreshPending")) {
          return;
        }
        if (disposed || !threadStates.isSubscribed(threadId)) {
          return;
        }
        void refreshThreadSnapshot(threadId);
      });
    };

    const shouldApplyBootstrapShellSnapshot = (snapshot: OrchestrationShellSnapshot) => {
      if (disposed) {
        return false;
      }
      const currentState = useStore.getState();
      if (!currentState.threadsHydrated) {
        return true;
      }
      // Desktop can briefly hydrate from an empty startup stream before the
      // projection reader is fully ready. Let the later non-empty shell query win.
      return (
        (currentState.spaces.length === 0 && snapshot.spaces.length > 0) ||
        (currentState.projects.length === 0 && snapshot.projects.length > 0) ||
        ((currentState.threadIds?.length ?? 0) === 0 && snapshot.threads.length > 0)
      );
    };

    function collectSubscribedDraftsInShell(
      threads: ReadonlyArray<OrchestrationShellSnapshot["threads"][number]>,
    ): ThreadId[] {
      const draftsByThreadId = useComposerDraftStore.getState().draftThreadsByThreadId;
      return threads
        .map((thread) => thread.id)
        .filter((threadId) => threadStates.isSubscribed(threadId) && threadId in draftsByThreadId);
    }

    function reconcileMissingSubscribedThreadProjections(threadIds: readonly ThreadId[]) {
      for (const threadId of threadIds) {
        if (threadStates.get(threadId, "snapshotSequence") === undefined) {
          void reconcileThreadProjection(threadId).catch(() => undefined);
        }
      }
    }

    const applyAuthoritativeShellSnapshot = (snapshot: OrchestrationShellSnapshot) => {
      if (disposed) return false;
      backgroundShellUpdates.flush();
      const state = useStore.getState();
      const behindStore = snapshot.snapshotSequence < (state.shellSnapshotSequence ?? 0);
      if (
        snapshot.snapshotSequence < shellSnapshotSequence ||
        (behindStore && !state.awaitingNewServerSnapshot)
      ) {
        return false;
      }
      const reconcileIds = behindStore
        ? threadStates.subscribedThreadIds()
        : collectSubscribedDraftsInShell(snapshot.threads);
      awaitingShellFence = false;
      shellSnapshotSequence = snapshot.snapshotSequence;
      const previousThreadIds = state.threadIds ?? EMPTY_THREAD_IDS;
      syncServerShellSnapshot(snapshot);
      if (behindStore) {
        for (const threadId of reconcileIds) beginThreadSubscription(threadId);
      }
      reconcilePromotedDraftsFromShellThreads(snapshot.threads);
      flushShellBuffer(snapshot.snapshotSequence);
      forgetMissingThreadPanels(previousThreadIds);
      removeOrphanedTerminalsForCurrentState();
      reconcileMissingSubscribedThreadProjections(reconcileIds);
      return true;
    };

    const applyQueriedShellSnapshot = (snapshot: OrchestrationShellSnapshot) => {
      if (shouldApplyBootstrapShellSnapshot(snapshot)) {
        return applyAuthoritativeShellSnapshot(snapshot);
      }
      return (
        !disposed &&
        shellSnapshotSequence >= 0 &&
        snapshot.snapshotSequence >= shellSnapshotSequence &&
        snapshot.emptyThreadShellVerified === true &&
        snapshot.threads.length === 0
      );
    };

    // Each extra shell request ships the whole sidebar (about 1 MB per 600 threads) and queues behind the thread snapshot.
    const needsBootstrapShellSnapshot = (generation: number) =>
      shellSnapshotReceivedGeneration < generation;

    const loadBootstrapShellSnapshotIfMissing = async (generation: number) => {
      if (
        disposed ||
        generation !== shellSubscriptionGeneration ||
        !needsBootstrapShellSnapshot(generation)
      ) {
        return;
      }
      const snapshot = await api.orchestration.getShellSnapshot();
      if (
        disposed ||
        generation !== shellSubscriptionGeneration ||
        !needsBootstrapShellSnapshot(generation)
      ) {
        return;
      }
      if (applyAuthoritativeShellSnapshot(snapshot)) {
        shellSnapshotReceivedGeneration = generation;
      }
    };

    let shellSnapshotFallbackTimer: number | null = null;
    const scheduleShellSnapshotFallback = (generation: number) => {
      shellSnapshotFallbackTimer = window.setTimeout(() => {
        shellSnapshotFallbackTimer = null;
        void loadBootstrapShellSnapshotIfMissing(generation).catch(() => undefined);
      }, SHELL_SNAPSHOT_BOOTSTRAP_FALLBACK_DELAY_MS);
    };

    const unregisterShellSnapshotRefresh = registerShellSnapshotRefresh(async (minSequence) => {
      if (disposed) return false;
      backgroundShellUpdates.flush();
      if (shellSnapshotSequence >= minSequence) return true;
      const snapshot = await api.orchestration.getShellSnapshot();
      applyAuthoritativeShellSnapshot(snapshot);
      return !disposed && shellSnapshotSequence >= minSequence;
    });
    const unregisterEmptyRouteRestoreRefresh = registerEmptyRouteRestoreRefresh(() =>
      runEmptyRouteRestoreRefresh({
        getShellSnapshot: () => api.orchestration.getShellSnapshot(),
        getSnapshot: () => api.orchestration.getSnapshot(),
        repairState: () => api.orchestration.repairState(),
        applyShellSnapshot: applyQueriedShellSnapshot,
        hasThreads: () => (useStore.getState().threadIds?.length ?? 0) > 0,
      }),
    );

    let transportOpenCount = 0;
    let transportOpen = false;
    const unsubTransportOpenCount = addWsTransportStateListener(
      (state) => {
        if (state === "open" && !transportOpen) {
          transportOpenCount += 1;
          if (transportOpenCount > 1) {
            void refreshServerConfigAfterTransportOpen(queryClient).catch(() => undefined);
          }
        }
        transportOpen = state === "open";
      },
      { replayCurrent: true },
    );
    const currentTransportConnection = () =>
      transportOpen ? transportOpenCount : transportOpenCount + 1;
    let scopedSubscriptionConnection: number | null = null;
    let awaitingInitialWelcome = true;

    let scopedSubscriptionRefresh: Promise<void> | null = null;
    const ensureScopedSubscriptions = () => {
      if (scopedSubscriptionRefresh) {
        return scopedSubscriptionRefresh;
      }
      scopedSubscriptionConnection = currentTransportConnection();
      shellSubscriptionGeneration += 1;
      const generation = shellSubscriptionGeneration;
      if (shellSnapshotFallbackTimer !== null) {
        window.clearTimeout(shellSnapshotFallbackTimer);
        shellSnapshotFallbackTimer = null;
      }
      scheduleShellSnapshotFallback(generation);
      const refresh = settleAfter(
        async () => {
          backgroundShellUpdates.flush();
          // Keep the applied shellSnapshotSequence so a same-server `replay` applies without the 1.5s snapshot fallback.
          awaitingShellFence = true;
          pendingShellEvents = [];
          const subscribeShellPromise = api.orchestration
            .subscribeShell()
            .catch(() => loadBootstrapShellSnapshotIfMissing(generation));
          const reconcileThreadsPromise = enqueueThreadSubscriptionOperation(async () => {
            const previousThreadIds = threadStates.resetForReconnect();
            releaseOrphanedThreadDetail({
              releasedThreadIds: previousThreadIds,
              keptThreadIds: new Set(visibleThreadIdsRef.current),
            });
            await Promise.all(
              previousThreadIds.map((threadId) =>
                api.orchestration.unsubscribeThread({ threadId }).catch(() => undefined),
              ),
            );
            if (!disposed) await reconcileThreadSubscriptions(visibleThreadIdsRef.current);
          });
          await Promise.all([subscribeShellPromise, reconcileThreadsPromise]);
        },
        () => {
          if (scopedSubscriptionRefresh === refresh) {
            scopedSubscriptionRefresh = null;
          }
        },
      );
      scopedSubscriptionRefresh = refresh;
      return refresh;
    };

    const removeOrphanedTerminalsForCurrentState = () => {
      const draftThreadIds = Object.keys(
        useComposerDraftStore.getState().draftThreadsByThreadId,
      ) as ThreadId[];
      const { threadIds, threadShellById } = useStore.getState();
      const activeThreadIds = collectActiveTerminalThreadIds({
        snapshotThreads: (threadIds ?? EMPTY_THREAD_IDS).flatMap((id) => {
          const shell = threadShellById?.[id];
          return shell ? [{ id, deletedAt: null, archivedAt: shell.archivedAt ?? null }] : [];
        }),
        draftThreadIds,
      });
      // Snapshot first: the set is mutated while iterating.
      for (const activeThreadId of Array.from(activeThreadIds)) {
        activeThreadIds.add(dockTerminalThreadId(activeThreadId));
      }
      removeOrphanedTerminalStates(activeThreadIds);
      removeOrphanedTerminalRuntimes(activeThreadIds);
    };

    const clearBackgroundDomainEventFlushTimer = () => {
      if (backgroundDomainEventFlushTimer !== null) {
        window.clearTimeout(backgroundDomainEventFlushTimer);
        backgroundDomainEventFlushTimer = null;
      }
    };

    const drainAllBackgroundDomainEvents = (): OrchestrationEvent[] => {
      clearBackgroundDomainEventFlushTimer();
      if (pendingBackgroundDomainEventsByThread.size === 0) {
        return [];
      }
      const drained: OrchestrationEvent[] = [];
      for (const events of pendingBackgroundDomainEventsByThread.values()) {
        for (const event of events) {
          drained.push(event);
        }
      }
      pendingBackgroundDomainEventsByThread.clear();
      return drained;
    };

    const applyBackgroundDomainEventsAfterForeground = (backgroundEvents: OrchestrationEvent[]) => {
      if (backgroundEvents.length === 0) {
        return;
      }
      // Drain pendingDomainEvents first: background events arrived after queued non-deferrable ones, preserving per-thread order.
      if (pendingDomainEvents.length > 0) {
        const combined = [...pendingDomainEvents, ...backgroundEvents];
        pendingDomainEvents = [];
        applyOrchestrationEventsHotPath(coalesceOrchestrationUiEvents(combined));
        return;
      }
      applyOrchestrationEventsHotPath(coalesceOrchestrationUiEvents(backgroundEvents));
    };

    const flushPendingBackgroundDomainEvents = (onlyVisible = false) => {
      if (pendingBackgroundDomainEventsByThread.size === 0) {
        clearBackgroundDomainEventFlushTimer();
        return;
      }
      if (!onlyVisible) {
        const drained = drainAllBackgroundDomainEvents();
        applyBackgroundDomainEventsAfterForeground(drained);
        return;
      }
      const drained: OrchestrationEvent[] = [];
      for (const [threadId, events] of pendingBackgroundDomainEventsByThread) {
        if (!isThreadDetailVisible(threadId)) continue;
        pendingBackgroundDomainEventsByThread.delete(threadId);
        for (const event of events) {
          drained.push(event);
        }
      }
      if (pendingBackgroundDomainEventsByThread.size === 0) {
        clearBackgroundDomainEventFlushTimer();
      }
      applyBackgroundDomainEventsAfterForeground(drained);
    };

    const scheduleBackgroundDomainEventFlush = () => {
      if (backgroundDomainEventFlushTimer !== null || disposed) {
        return;
      }
      const delayMs =
        typeof document !== "undefined" && document.visibilityState === "hidden"
          ? BACKGROUND_DOMAIN_EVENT_FLUSH_HIDDEN_MS
          : BACKGROUND_DOMAIN_EVENT_FLUSH_VISIBLE_MS;
      backgroundDomainEventFlushTimer = window.setTimeout(() => {
        backgroundDomainEventFlushTimer = null;
        if (disposed) return;
        flushPendingBackgroundDomainEvents(false);
      }, delayMs);
    };

    const flushPendingQueryInvalidations = () => {
      if (needsProviderInvalidation) {
        needsProviderInvalidation = false;
        pendingProjectFileInvalidationThreadIds = new Set();
        pendingTurnDiffInvalidationThreadIds = new Set();
        void queryClient.invalidateQueries({ queryKey: providerQueryKeys.all });
        void queryClient.invalidateQueries({ queryKey: projectQueryKeys.all });
      } else if (pendingTurnDiffInvalidationThreadIds.size > 0) {
        const scoped = invalidateFinalizedTurnDiffQueries(
          queryClient,
          useStore.getState(),
          pendingTurnDiffInvalidationThreadIds,
        );
        pendingTurnDiffInvalidationThreadIds = new Set();
        if (!scoped) {
          pendingProjectFileInvalidationThreadIds = new Set();
        }
      }
      if (pendingProjectFileInvalidationThreadIds.size > 0) {
        const currentState = useStore.getState();
        const fileChangeCwds = new Set<string>();
        for (const threadId of pendingProjectFileInvalidationThreadIds) {
          const cwd = resolveGitInvalidationCwdForThreadId(currentState, threadId);
          if (cwd) {
            fileChangeCwds.add(cwd);
          }
        }
        pendingProjectFileInvalidationThreadIds = new Set();
        if (fileChangeCwds.size > 0) {
          invalidateProjectFileQueriesForCwdsAfterActivity(queryClient, fileChangeCwds);
        } else {
          void queryClient.invalidateQueries({ queryKey: projectQueryKeys.all });
        }
      }
      if (pendingStudioOutputInvalidationThreadIds.size > 0) {
        for (const threadId of pendingStudioOutputInvalidationThreadIds) {
          void queryClient.invalidateQueries({
            queryKey: serverQueryKeys.studioThreadOutputs(threadId),
          });
        }
        pendingStudioOutputInvalidationThreadIds = new Set();
      }
      if (needsBroadGitInvalidation) {
        needsBroadGitInvalidation = false;
        pendingGitInvalidationThreadIds = new Set();
        pendingLocalGitInvalidationThreadIds = new Set();
        void invalidateGitQueries(queryClient);
      } else if (
        pendingGitInvalidationThreadIds.size > 0 ||
        pendingLocalGitInvalidationThreadIds.size > 0
      ) {
        const currentState = useStore.getState();
        const scopedCwds = new Set<string>();
        const localCwds = new Set<string>();
        let hasUnresolvedThread = false;
        for (const [threadIds, cwds] of [
          [pendingGitInvalidationThreadIds, scopedCwds],
          [pendingLocalGitInvalidationThreadIds, localCwds],
        ] as const) {
          for (const threadId of threadIds) {
            const cwd = resolveGitInvalidationCwdForThreadId(currentState, threadId);
            if (cwd) {
              cwds.add(cwd);
            } else {
              hasUnresolvedThread = true;
            }
          }
        }
        pendingGitInvalidationThreadIds = new Set();
        pendingLocalGitInvalidationThreadIds = new Set();
        if (hasUnresolvedThread || (scopedCwds.size === 0 && localCwds.size === 0)) {
          void invalidateGitQueries(queryClient);
        } else {
          refreshGitQueriesForCwdsAfterActivity(queryClient, scopedCwds);
          refreshLocalGitQueriesForCwdsAfterActivity(
            queryClient,
            [...localCwds].filter((cwd) => !scopedCwds.has(cwd)),
          );
        }
      }
    };

    const queryInvalidationThrottler = new Throttler(
      () => {
        if (disposed) return;
        flushPendingQueryInvalidations();
      },
      {
        wait: QUERY_INVALIDATION_THROTTLE_MS,
        leading: false,
        trailing: true,
      },
    );

    const hasPendingQueryInvalidations = () =>
      needsProviderInvalidation ||
      needsBroadGitInvalidation ||
      pendingTurnDiffInvalidationThreadIds.size > 0 ||
      pendingProjectFileInvalidationThreadIds.size > 0 ||
      pendingStudioOutputInvalidationThreadIds.size > 0 ||
      pendingGitInvalidationThreadIds.size > 0 ||
      pendingLocalGitInvalidationThreadIds.size > 0;

    const flushPendingDomainEvents = (options?: { readonly includeBackground?: boolean }) => {
      if (inputYieldFlushTimer !== null) {
        window.clearTimeout(inputYieldFlushTimer);
        inputYieldFlushTimer = null;
      }
      consecutiveInputYieldDeferrals = 0;
      if (options?.includeBackground) {
        const backgroundEvents = drainAllBackgroundDomainEvents();
        if (backgroundEvents.length > 0) {
          pendingDomainEvents =
            pendingDomainEvents.length > 0
              ? [...pendingDomainEvents, ...backgroundEvents]
              : backgroundEvents;
        }
      }
      if (pendingDomainEvents.length > 0) {
        applyOrchestrationEventsHotPath(coalesceOrchestrationUiEvents(pendingDomainEvents));
        pendingDomainEvents = [];
      }
      if (
        options?.includeBackground ||
        needsProviderInvalidation ||
        pendingTurnDiffInvalidationThreadIds.size > 0
      ) {
        queryInvalidationThrottler.cancel();
        flushPendingQueryInvalidations();
      } else if (hasPendingQueryInvalidations()) {
        queryInvalidationThrottler.maybeExecute();
      }
    };

    // Queued events already advanced their cursor; flushing them after the snapshot would re-append deltas and regress session state.
    const flushQueuedDomainEventsBeforeSnapshot = () => {
      domainEventFlushThrottler.cancel();
      flushPendingDomainEvents({ includeBackground: true });
    };

    const queueDomainEvent = (event: OrchestrationEvent) => {
      const eventThreadId =
        "threadId" in event.payload ? ThreadId.makeUnsafe(String(event.payload.threadId)) : null;
      const isVisible = eventThreadId === null ? true : isThreadDetailVisible(eventThreadId);
      const deferBackground =
        !queueingThreadReplayBatch &&
        eventThreadId !== null &&
        isDeferrableBackgroundDomainEvent(event, isVisible);

      if (deferBackground) {
        const existing = pendingBackgroundDomainEventsByThread.get(eventThreadId);
        if (existing) {
          existing.push(event);
        } else {
          pendingBackgroundDomainEventsByThread.set(eventThreadId, [event]);
        }
      } else {
        if (eventThreadId !== null) {
          const buffered = pendingBackgroundDomainEventsByThread.get(eventThreadId);
          if (buffered && buffered.length > 0) {
            pendingBackgroundDomainEventsByThread.delete(eventThreadId);
            for (const bufferedEvent of buffered) {
              pendingDomainEvents.push(bufferedEvent);
            }
          }
          if (pendingBackgroundDomainEventsByThread.size === 0) {
            clearBackgroundDomainEventFlushTimer();
          }
        }
        pendingDomainEvents.push(event);
      }

      if (
        event.type === "thread.interaction-mode-set" &&
        event.payload.reason === "plan-approved"
      ) {
        useComposerDraftStore.getState().leavePlanInteractionMode(event.payload.threadId);
      }
      if (shouldInvalidateProviderQueriesForEvent(event)) {
        needsProviderInvalidation = true;
      }
      const turnDiffThreadId = getTurnDiffInvalidationThreadIdForEvent(event);
      if (turnDiffThreadId) {
        pendingTurnDiffInvalidationThreadIds.add(turnDiffThreadId);
      }
      const projectFileThreadId = getProjectFileInvalidationThreadIdForEvent(event);
      if (projectFileThreadId) {
        pendingProjectFileInvalidationThreadIds.add(projectFileThreadId);
      }
      const studioOutputThreadId = getStudioOutputInvalidationThreadIdForEvent(event);
      if (studioOutputThreadId) {
        pendingStudioOutputInvalidationThreadIds.add(studioOutputThreadId);
      }
      if (shouldInvalidateGitQueriesForEvent(event)) {
        const threadId = getGitInvalidationThreadIdForEvent(event);
        if (threadId && isLocalGitActivityInvalidationEvent(event)) {
          pendingLocalGitInvalidationThreadIds.add(threadId);
        } else if (threadId) {
          pendingGitInvalidationThreadIds.add(threadId);
        } else {
          needsBroadGitInvalidation = true;
        }
      }
      if (deferBackground) {
        scheduleBackgroundDomainEventFlush();
        if (needsProviderInvalidation || pendingTurnDiffInvalidationThreadIds.size > 0) {
          domainEventFlushThrottler.maybeExecute();
        } else if (hasPendingQueryInvalidations()) {
          queryInvalidationThrottler.maybeExecute();
        }
        return;
      }
      if (
        shouldFlushDomainEventImmediately(event, immediatelyFlushedAssistantMessageIds) &&
        !queueingThreadReplayBatch
      ) {
        domainEventFlushThrottler.cancel();
        flushPendingDomainEvents();
        return;
      }
      if (queueingThreadReplayBatch) {
        return;
      }
      domainEventFlushThrottler.maybeExecute();
    };

    // Null means the replay was skipped; callers driving the poll backoff must not count a skip as an empty poll.
    const replayThreadEvents = async (
      threadId: ThreadId,
      targetSequence?: number,
    ): Promise<number | null> => {
      const generation = threadStates.get(threadId, "subscriptionGeneration");
      if (
        disposed ||
        generation === undefined ||
        threadStates.get(threadId, "replayRequestInFlight")
      ) {
        return null;
      }
      const fromSequence = threadStates.get(threadId, "snapshotSequence");
      if (
        fromSequence === undefined ||
        (targetSequence !== undefined && fromSequence >= targetSequence)
      ) {
        return null;
      }
      const ownsReplay = () =>
        !disposed && threadStates.get(threadId, "subscriptionGeneration") === generation;
      threadStates.set(threadId, "replayRequestInFlight", true);
      return await api.orchestration
        .replayEvents(fromSequence, threadId)
        .then((replayedEvents) => {
          if (!ownsReplay()) return null;
          let appliedEventCount = 0;
          for (const event of replayedEvents
            .filter((candidate) => isThreadDetailEventForThread(candidate, threadId))
            .filter(
              (candidate) => targetSequence === undefined || candidate.sequence <= targetSequence,
            )
            .toSorted((left, right) => left.sequence - right.sequence)) {
            const latestThreadSequence = threadStates.get(threadId, "snapshotSequence");
            // A fault or eviction can invalidate the replay base without releasing the lease.
            if (latestThreadSequence === undefined || latestThreadSequence < fromSequence) {
              return null;
            }
            if (event.sequence <= latestThreadSequence) {
              continue;
            }
            if (!applyFencedThreadEvent(threadId, event, "replay")) {
              break;
            }
            appliedEventCount += 1;
          }
          if (appliedEventCount === 0) {
            // An empty replay raced by live events must not feed the no-op backoff.
            return threadStates.get(threadId, "snapshotSequence") === fromSequence ? 0 : null;
          }
          return appliedEventCount;
        })
        .finally(() => {
          if (ownsReplay()) threadStates.clear(threadId, "replayRequestInFlight");
        });
    };

    const reconcileThreadProjection = async (
      threadId: ThreadId,
      options?: { readonly queueIfInFlight?: boolean },
    ): Promise<void> => {
      const subscriptionGeneration = threadStates.get(threadId, "subscriptionGeneration");
      if (
        disposed ||
        !threadStates.isSubscribed(threadId) ||
        subscriptionGeneration === undefined
      ) {
        return;
      }
      if (threadStates.get(threadId, "projectionReconcileInFlight") !== undefined) {
        if (options?.queueIfInFlight === true) {
          threadStates.set(threadId, "projectionReconcilePending", subscriptionGeneration);
        }
        return;
      }
      threadStates.set(threadId, "projectionReconcileInFlight", subscriptionGeneration);
      let projectionConfirmed = false;
      let projectionSatisfiesTerminalFence = false;
      let projectionAttemptFailed = false;
      try {
        const snapshot = await api.orchestration.getThreadDetailSnapshot({ threadId });
        if (
          disposed ||
          threadStates.get(threadId, "subscriptionGeneration") !== subscriptionGeneration ||
          !canApplyThreadSnapshot({ threadId, leasedThreadIds: threadStates.leasedThreadIds() })
        ) {
          return;
        }
        if (snapshot === null) {
          if (isDraftThreadAwaitingProjection(threadId)) {
            noteThreadReconcileResult(threadId, true);
          }
          return;
        }
        const currentSequence = threadStates.get(threadId, "snapshotSequence") ?? -1;
        // An older projection is authoritative only for its own fence; applying it after the cursor advanced would roll the thread back.
        if (snapshot.snapshotSequence < currentSequence) {
          return;
        }
        const currentThread = getThreadFromState(useStore.getState(), threadId);
        const projectionRepairsTerminalFence =
          threadStates.get(threadId, "terminalFence") !== undefined;
        const projectionSettlesCurrentTurn =
          currentThread?.latestTurn?.state === "running" &&
          snapshot.thread.latestTurn !== null &&
          snapshot.thread.latestTurn.turnId === currentThread.latestTurn.turnId &&
          snapshot.thread.latestTurn.state !== "running" &&
          snapshot.thread.latestTurn.completedAt !== null;
        const terminalFence = threadStates.get(threadId, "terminalFence");
        const fenceIsPending = terminalFence !== undefined;
        const fenceSequence = terminalFence?.sequence ?? -1;
        const fenceArmedAtMs = terminalFence?.armedAt ?? Date.now();
        projectionSatisfiesTerminalFence =
          fenceIsPending &&
          doesSnapshotSatisfyTerminalFence({
            snapshotSequence: snapshot.snapshotSequence,
            fenceSequence,
            sessionStatus: snapshot.thread.session?.status,
            latestTurn: snapshot.thread.latestTurn,
            messages: snapshot.thread.messages,
            armedAtMs: fenceArmedAtMs,
            nowMs: Date.now(),
          });
        threadStates.set(
          threadId,
          "snapshotSequence",
          Math.max(currentSequence, snapshot.snapshotSequence),
        );
        advanceThreadDetailResumeCursor(threadId, snapshot.snapshotSequence);
        // Resolve before applying: if this snapshot starts the next turn, the resync belongs to the turn that requested it.
        const catchupEntryBeforeApply = resolveThreadCatchupBackoff(threadId);
        flushQueuedDomainEventsBeforeSnapshot();
        // Apply even without cursor advance: the projection can repair a client that dropped a live event.
        const stateBeforeProjectionApply = useStore.getState();
        syncServerThreadDetailHotPath(
          snapshot.thread,
          snapshot.snapshotSequence,
          snapshot.historyRevisionSequence,
        );
        threadStates.clear(threadId, "resumeSeedSequence");
        reconcilePromotedDraftFromThreadDetail(snapshot.thread);
        flushThreadBuffer(threadId, snapshot.snapshotSequence);
        projectionConfirmed = true;
        catchupEntryBeforeApply.lastProjectionReconciledAt = Date.now();
        catchupEntryBeforeApply.liveDeferralAnchorAt = null;
        noteThreadReconcileResult(
          threadId,
          snapshot.snapshotSequence <= currentSequence &&
            useStore.getState() === stateBeforeProjectionApply,
        );
        if (projectionSettlesCurrentTurn || projectionRepairsTerminalFence) {
          pendingTurnDiffInvalidationThreadIds.add(threadId);
          pendingProjectFileInvalidationThreadIds.add(threadId);
          pendingGitInvalidationThreadIds.add(threadId);
          pendingStudioOutputInvalidationThreadIds.add(threadId);
          domainEventFlushThrottler.maybeExecute();
        }
      } catch (error) {
        projectionAttemptFailed = true;
        throw error;
      } finally {
        if (threadStates.get(threadId, "projectionReconcileInFlight") === subscriptionGeneration) {
          threadStates.clear(threadId, "projectionReconcileInFlight");
        }
        if (threadStates.get(threadId, "subscriptionGeneration") === subscriptionGeneration) {
          if (threadStates.get(threadId, "projectionReconcilePending") === subscriptionGeneration) {
            threadStates.clear(threadId, "projectionReconcilePending");
            void reconcileThreadProjection(threadId).catch(() => undefined);
          } else {
            if (projectionAttemptFailed) {
              // A failed reconcile is not evidence of a quiet stream; retry at base cadence but keep backoff when merely superseded.
              resolveThreadCatchupBackoff(threadId).reconcileNoopStreak = 0;
            }
            // Never retire the fence on a still-running snapshot or one taken at
            // the exact session-set sequence before buffered assistant finals land.
            if (projectionConfirmed && projectionSatisfiesTerminalFence) {
              clearThreadProjectionTerminalFence(threadId);
            }
            if (
              threadStates.get(threadId, "terminalFence") !== undefined ||
              shouldReconcileThreadProjection(threadId) ||
              isDraftThreadAwaitingProjection(threadId)
            ) {
              threadStates.set(
                threadId,
                "nextProjectionReconcileAt",
                Date.now() + nextThreadProjectionReconcileDelayMs(threadId),
              );
            } else {
              threadStates.clear(threadId, "nextProjectionReconcileAt");
            }
          }
        }
      }
    };

    const flushAfterInput = () => {
      if (
        isPureStreamingTextBatch(pendingDomainEvents) &&
        hasPendingUserInput() &&
        consecutiveInputYieldDeferrals < MAX_CONSECUTIVE_INPUT_YIELD_DEFERRALS
      ) {
        consecutiveInputYieldDeferrals += 1;
        if (inputYieldFlushTimer === null) {
          inputYieldFlushTimer = window.setTimeout(() => {
            inputYieldFlushTimer = null;
            if (disposed) return;
            flushAfterInput();
          }, 16);
        }
        return;
      }
      flushPendingDomainEvents();
    };
    // Each flush re-renders every live chat: on the Infinity canvas that would stall a pan.
    const canvasMotionHold = createCanvasMotionHold(flushAfterInput);
    const domainEventFlushThrottler = new Throttler(canvasMotionHold.request, {
      wait: 100,
      leading: false,
      trailing: true,
    });

    reconcileThreadSubscriptionsRef.current = (threadIds) =>
      enqueueThreadSubscriptionReconcile(threadIds);

    // Subscribe as soon as navigation begins so snapshot IO overlaps React rendering instead of waiting for the post-commit effect.
    const unsubRouterBeforeLoad = router.subscribe(
      "onBeforeLoad",
      ({ toLocation, pathChanged }) => {
        if (disposed || !pathChanged) {
          return;
        }
        const match = /^\/([^/]+)$/.exec(toLocation.pathname);
        if (!match) {
          return;
        }
        let candidateId: ThreadId;
        try {
          candidateId = ThreadId.makeUnsafe(decodeURIComponent(match[1]!));
        } catch {
          return;
        }
        const state = useStore.getState();
        if (!state.threadShellById?.[candidateId] || threadStates.isSubscribed(candidateId)) {
          return;
        }
        const nextIds = resolveThreadDetailSubscriptionLeaseIds({
          visibleThreadIds: [candidateId, ...currentVisibleThreadIdsRef.current],
          retainedThreadIds: getRetainedThreadDetailIdsSnapshot().filter(
            (id) => !isSidechatThread(state.sidebarThreadSummaryById[id] ?? {}),
          ),
          serverThreadIds: new Set(state.threadIds ?? EMPTY_THREAD_IDS),
        });
        void enqueueThreadSubscriptionReconcile(nextIds);
      },
    );

    const unsubExecutionGeneration = onExecutionGenerationChanged(() => {
      backgroundShellUpdates.flush();
      shellSnapshotSequence = -1;
      awaitingShellFence = true;
      pendingShellEvents = [];
      flushQueuedDomainEventsBeforeSnapshot();
      for (const threadId of threadStates.subscribedThreadIds()) beginThreadSubscription(threadId);
      useStore.setState({ awaitingNewServerSnapshot: true });
    });
    const unsubShellEvent = api.orchestration.onShellEvent((item) => {
      if (item.kind === "replay") backgroundShellUpdates.flush();
      if (item.kind === "snapshot") {
        if (disposed) return;
        toastManager.close("stream-overflow:shell");
        shellSnapshotReceivedGeneration = shellSubscriptionGeneration;
        if (!applyAuthoritativeShellSnapshot(item.snapshot)) {
          // A lagging stream snapshot still ends bootstrap. Resume live events at the newer fence.
          awaitingShellFence = false;
          shellSnapshotSequence = Math.max(
            shellSnapshotSequence,
            useStore.getState().shellSnapshotSequence ?? 0,
          );
          flushShellBuffer(shellSnapshotSequence);
          return;
        }
        if (pathnameRef.current === "/") {
          const rawSearch = window.location.hash.includes("?")
            ? window.location.hash.slice(window.location.hash.indexOf("?"))
            : window.location.search;
          const splitViewState = useSplitViewStore.getState();
          const storeState = useStore.getState();
          const threadIds = storeState.threadIds ?? EMPTY_THREAD_IDS;
          const lastThreadRoute = readSidebarUiState().lastThreadRoute;
          if (
            !new URLSearchParams(rawSearch).has("space") &&
            splitViewState.hasHydrated &&
            threadIds.length > 0 &&
            lastThreadRoute
          ) {
            const workspacePaths = useWorkspacePathsStore.getState();
            const groupProjectIds = collectGroupProjectIds(storeState.projects, workspacePaths);
            const draftProjectIdByThreadId = new Map<string, ProjectId>();
            for (const [draftThreadId, draft] of Object.entries(
              useComposerDraftStore.getState().draftThreadsByThreadId,
            )) {
              if (draft.entryPoint === "chat" && draft.promotedTo === undefined) {
                draftProjectIdByThreadId.set(draftThreadId, draft.projectId);
              }
            }
            const availableSplitViewIds = new Set(
              Object.keys(splitViewState.splitViewsById).filter(
                (splitViewId) => splitViewState.splitViewsById[splitViewId],
              ),
            );
            const rememberedSplitView = lastThreadRoute.splitViewId
              ? splitViewState.splitViewsById[lastThreadRoute.splitViewId]
              : undefined;
            const restorableRoute = resolveChatIndexRestoreRoute({
              lastThreadRoute,
              availableSplitViewIds,
              threadIds,
              sidebarThreadSummaryById: storeState.sidebarThreadSummaryById,
              groupProjectIds,
              summariesByProjectId: useProjectAgentSummariesStore.getState().summariesByProjectId,
              draftProjectIdByThreadId,
              rememberedSplitViewThreadIds: rememberedSplitView
                ? resolveSplitViewThreadIds(rememberedSplitView)
                : undefined,
              landingSpace: null,
            });
            if (restorableRoute) {
              void navigate({
                to: "/$threadId",
                params: { threadId: ThreadId.makeUnsafe(restorableRoute.threadId) },
                replace: true,
                search: () => ({ splitViewId: restorableRoute.splitViewId }),
              });
            }
          }
        }
        return;
      }

      if (item.kind === "replay") {
        toastManager.close("stream-overflow:shell");
        if (shellSnapshotSequence < 0) {
          for (const event of item.events) {
            appendBounded(pendingShellEvents, event, PENDING_SHELL_EVENT_BUFFER_LIMIT);
          }
          return;
        }
        awaitingShellFence = false;
        shellSnapshotReceivedGeneration = shellSubscriptionGeneration;
        const replay: OrchestrationShellStreamEvent[] = [];
        for (const event of item.events) {
          if (event.sequence <= shellSnapshotSequence) {
            continue;
          }
          shellSnapshotSequence = event.sequence;
          replay.push(event);
        }
        applyShellEvents(replay);
        forgetRemovedThreadPanels(replay);
        if (item.highWaterSequence > shellSnapshotSequence) {
          shellSnapshotSequence = item.highWaterSequence;
        }
        flushShellBuffer(shellSnapshotSequence);
        removeOrphanedTerminalsForCurrentState();
        return;
      }

      if (awaitingShellFence || shellSnapshotSequence < 0) {
        appendBounded(pendingShellEvents, item, PENDING_SHELL_EVENT_BUFFER_LIMIT);
        return;
      }
      if (item.sequence <= shellSnapshotSequence) {
        return;
      }
      shellSnapshotSequence = item.sequence;
      toastManager.close("stream-overflow:shell");
      // A subscribed thread needs each session transition for its terminal fence. Draft promotion is also synchronous.
      if (
        item.kind === "thread-upserted" &&
        !threadStates.isSubscribed(item.thread.id) &&
        !isThreadDetailVisible(item.thread.id) &&
        !useComposerDraftStore.getState().draftThreadsByThreadId[item.thread.id] &&
        canBatchBackgroundShell(useStore.getState(), item.thread)
      ) {
        backgroundShellUpdates.push(item);
        return;
      }
      backgroundShellUpdates.flush();
      const previousSessionStatus =
        item.kind === "thread-upserted"
          ? (useStore.getState().threadSessionById?.[item.thread.id]?.status ?? null)
          : null;
      applyShellEvent(item);
      forgetRemovedThreadPanels([item]);
      if (item.kind === "thread-upserted") {
        reconcilePromotedDraftsFromShellThreads([item.thread]);
      }
      if (
        item.kind === "thread-removed" ||
        item.kind === "project-removed" ||
        (item.kind === "thread-upserted" && item.thread.archivedAt != null)
      ) {
        removeOrphanedTerminalsForCurrentState();
      }
      if (
        item.kind === "thread-upserted" &&
        threadStates.isSubscribed(item.thread.id) &&
        item.thread.session !== null &&
        isTerminalThreadSessionStatus(item.thread.session.status)
      ) {
        if (
          previousSessionStatus === null ||
          !isTerminalThreadSessionStatus(previousSessionStatus)
        ) {
          armThreadProjectionTerminalFence(item.thread.id, item.sequence);
        }
      } else if (
        item.kind === "thread-upserted" &&
        threadStates.isSubscribed(item.thread.id) &&
        item.thread.session !== null
      ) {
        // A new turn needs its own fence and hold clock; an unresolved fence from the previous turn must not carry over.
        clearThreadProjectionTerminalFence(item.thread.id);
      }
      if (
        item.kind === "thread-upserted" &&
        threadStates.isSubscribed(item.thread.id) &&
        threadStates.get(item.thread.id, "snapshotSequence") === undefined
      ) {
        // A draft's stream may wait on a snapshot started before the projection existed; read the projection directly, not restart the stream.
        void reconcileThreadProjection(item.thread.id).catch(() => undefined);
      }
      if (
        item.kind === "thread-upserted" &&
        threadStates.isSubscribed(item.thread.id) &&
        isPendingInteractionDetailMissing(item.thread.id)
      ) {
        // A shell summary can expose an approval before its detail event arrives (orchestrator-created threads); fetch detail at once.
        void reconcileThreadProjection(item.thread.id, { queueIfInFlight: true }).catch(
          () => undefined,
        );
      }
      if (item.kind === "thread-upserted" && threadStates.isSubscribed(item.thread.id)) {
        void replayThreadEvents(item.thread.id, item.sequence).catch(() => undefined);
      }
    });
    const applyThreadStreamEvent = (event: OrchestrationEvent) => {
      const threadId = ThreadId.makeUnsafe(String(event.aggregateId));
      const latestThreadSequence = threadStates.get(threadId, "snapshotSequence");
      if (latestThreadSequence === undefined) {
        const pendingThreadEvents =
          threadStates.get(threadId, "pendingEvents") ?? createPreSnapshotThreadEventBuffer();
        bufferPreSnapshotThreadEvent(pendingThreadEvents, event, PENDING_THREAD_EVENT_BUFFER_LIMIT);
        threadStates.set(threadId, "pendingEvents", pendingThreadEvents);
        if (
          event.type === "thread.session-set" &&
          isTerminalThreadSessionStatus(event.payload.session.status)
        ) {
          // Arm even while buffered: the immediate reconcile below may return a
          // premature session-set snapshot, and the fence must outlive it (#548).
          armThreadProjectionTerminalFence(threadId, event.sequence);
        } else if (event.type === "thread.session-set") {
          clearThreadProjectionTerminalFence(threadId);
        }
        if (threadStates.isSubscribed(threadId)) {
          void reconcileThreadProjection(threadId).catch(() => undefined);
        }
        return;
      }
      if (event.sequence <= latestThreadSequence) {
        return;
      }
      if (!applyFencedThreadEvent(threadId, event, "stream")) {
        return;
      }
      if (
        event.type === "thread.session-set" &&
        isTerminalThreadSessionStatus(event.payload.session.status)
      ) {
        // Arm after the generic post-event schedule so the fast first-reconcile delay is not overwritten.
        armThreadProjectionTerminalFence(threadId, event.sequence);
      } else {
        if (event.type === "thread.session-set") {
          clearThreadProjectionTerminalFence(threadId);
        }
        threadStates.set(
          threadId,
          "nextProjectionReconcileAt",
          Date.now() + THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS,
        );
      }
    };
    const unsubThreadEvent = api.orchestration.onThreadEvent((item) => {
      if (item.kind === "snapshot") {
        const threadId = item.snapshot.thread.id;
        threadStates.clear(threadId, "snapshotRequestInFlight");
        if (
          !canApplyThreadSnapshot({ threadId, leasedThreadIds: threadStates.leasedThreadIds() })
        ) {
          threadStates.clear(threadId, "snapshotSequence");
          threadStates.clear(threadId, "pendingEvents");
          clearThreadDetailResumeCursor(threadId);
          return;
        }
        // A slower stream snapshot can land after a projection read or live events moved the cursor; applying it would roll the thread back.
        if (
          !shouldApplyThreadStreamSnapshot({
            snapshotSequence: item.snapshot.snapshotSequence,
            appliedSequence: threadStates.get(threadId, "snapshotSequence"),
            resumeSeedSequence: threadStates.get(threadId, "resumeSeedSequence"),
          })
        ) {
          return;
        }
        flushQueuedDomainEventsBeforeSnapshot();
        syncServerThreadDetailHotPath(
          item.snapshot.thread,
          item.snapshot.snapshotSequence,
          item.snapshot.historyRevisionSequence,
        );
        // The projection can discard a tombstoned snapshot; committing the cursor first would vouch for detail that was never stored.
        if (useStore.getState().threadDetailSyncById?.[threadId] !== "synced") {
          threadStates.clear(threadId, "snapshotSequence");
          threadStates.clear(threadId, "pendingEvents");
          clearThreadDetailResumeCursor(threadId);
          return;
        }
        threadStates.set(threadId, "snapshotSequence", item.snapshot.snapshotSequence);
        threadStates.clear(threadId, "resumeSeedSequence");
        toastManager.close(threadOverflowToastId(threadId));
        threadStates.clear(threadId, "snapshotNotFoundRetryAttempted");
        // Snapshots replace cached detail wholesale, so overwrite the cursor
        // even when it is lower than the previous one (server-side reset).
        setThreadDetailResumeCursor(threadId, item.snapshot.snapshotSequence);
        threadStates.set(
          threadId,
          "nextProjectionReconcileAt",
          Date.now() + THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS,
        );
        reconcilePromotedDraftFromThreadDetail(item.snapshot.thread);
        flushThreadBuffer(threadId, item.snapshot.snapshotSequence);
        return;
      }

      if (item.kind === "preview") {
        return;
      }
      if (item.kind === "replay") {
        // Commit a cursor-resume gap in one store update so a stale cached turn does not flicker through intermediate states.
        queueingThreadReplayBatch = true;
        runThenSettle(
          () => {
            for (const event of item.events) {
              applyThreadStreamEvent(event);
            }
          },
          () => {
            queueingThreadReplayBatch = false;
          },
        );
        domainEventFlushThrottler.cancel();
        flushPendingDomainEvents({ includeBackground: true });
        return;
      }
      applyThreadStreamEvent(item.event);
    });
    const unsubShellStreamFailure = onShellStreamFailure(() => {
      if (disposed) return;
      const toastId = "stream-overflow:shell";
      toastManager.add({
        id: toastId,
        type: "error",
        title: t("common:workspaceUpdatesPaused"),
        description: t("common:theUpdateStreamCouldNotKeepUpAfterRepeated"),
        timeout: 0,
        actionProps: {
          children: "Retry updates",
          onClick: () => {
            toastManager.close(toastId);
            if (disposed) return;
            backgroundShellUpdates.flush();
            shellSnapshotSequence = -1;
            pendingShellEvents = [];
            const generation = shellSubscriptionGeneration;
            void api.orchestration.subscribeShell().catch(() => {
              if (disposed || shellSubscriptionGeneration !== generation) return;
              toastManager.add({
                id: "stream-overflow:shell:retry-failed",
                type: "error",
                title: t("common:unableToResumeWorkspaceUpdates"),
                description: t("common:tryAgainWhenTheServerResponds"),
              });
            });
          },
        },
      });
    });
    const unsubThreadStreamFailure = onThreadStreamFailure((failure) => {
      const threadId = ThreadId.makeUnsafe(failure.threadId);
      if (disposed || !threadStates.isSubscribed(threadId)) {
        return;
      }
      // Overflow retries preserve the last applied cursor, including exhaustion.
      // Other terminal faults still request a fresh snapshot on resubscribe.
      if (failure.code !== ORCHESTRATION_STREAM_OVERFLOW_CODE) {
        clearThreadDetailResumeCursor(threadId);
        threadStates.clear(threadId, "snapshotSequence");
      }
      threadStates.clear(threadId, "snapshotRequestInFlight");
      threadStates.clear(threadId, "snapshotRefreshPending");
      useStore.getState().markThreadDetailSyncFailed(threadId);
      if (failure.code === ORCHESTRATION_STREAM_OVERFLOW_CODE) {
        const toastId = threadOverflowToastId(threadId);
        const threadTitle = getThreadFromState(useStore.getState(), threadId)?.title;
        const threadLabel = threadTitle
          ? t("common:symbol4", { value0: threadTitle })
          : t("common:thisThread");
        toastManager.add({
          id: toastId,
          type: "error",
          title: t("common:threadUpdatesPaused"),
          description: t("common:theUpdateStreamForCouldNotKeepUpAfter", { value0: threadLabel }),
          timeout: 0,
          data: { threadId },
          actionProps: {
            children: "Retry updates",
            onClick: () => {
              toastManager.close(toastId);
              if (disposed || !threadStates.isSubscribed(threadId)) return;
              void retryThreadDetailSync(threadId).catch(() => undefined);
            },
          },
        });
      }

      if (
        failure.code === "THREAD_SNAPSHOT_NOT_FOUND" &&
        !threadStates.get(threadId, "snapshotNotFoundRetryAttempted") &&
        getThreadFromState(useStore.getState(), threadId)
      ) {
        threadStates.set(threadId, "snapshotNotFoundRetryAttempted", true);
        useStore.getState().clearThreadDetailSyncFailure(threadId);
        void refreshThreadSnapshot(threadId);
      }
    });
    // Restart an evicted thread's stream only if it is opened or retained again while still leased; a background one is about to lose its lease.
    const refreshEvictedLeasesStillInUse = () => {
      for (const threadId of threadStates.subscribedThreadIds()) {
        if (
          threadStates.get(threadId, "evictedLease") &&
          (isThreadDetailVisible(threadId) || isThreadDetailRetained(threadId))
        ) {
          threadStates.clear(threadId, "evictedLease");
          void refreshThreadSnapshot(threadId);
        }
      }
    };
    const unsubThreadDetailEviction = subscribeThreadDetailEvictions((threadId) => {
      if (disposed || !threadStates.isSubscribed(threadId)) {
        return;
      }
      threadStates.clear(threadId, "snapshotSequence");
      threadStates.set(threadId, "pendingEvents", createPreSnapshotThreadEventBuffer());
      threadStates.set(threadId, "evictedLease", true);
      refreshEvictedLeasesStillInUse();
    });
    const unsubRetainedThreadDetailIds = subscribeRetainedThreadDetailIds(() => {
      if (!disposed) refreshEvictedLeasesStillInUse();
    });
    const pendingHibernatedTerminalAckBytes = new Map<
      string,
      { threadId: string; terminalId: string; bytes: number }
    >();
    let hibernatedTerminalAckTimer: number | null = null;
    const flushHibernatedTerminalAcks = () => {
      if (hibernatedTerminalAckTimer !== null) {
        window.clearTimeout(hibernatedTerminalAckTimer);
        hibernatedTerminalAckTimer = null;
      }
      if (pendingHibernatedTerminalAckBytes.size === 0) return;
      const entries = [...pendingHibernatedTerminalAckBytes.values()];
      pendingHibernatedTerminalAckBytes.clear();
      const ackOutput = api.terminal.ackOutput;
      if (typeof ackOutput !== "function") return;
      for (const entry of entries) {
        void ackOutput(entry).catch(() => undefined);
      }
    };
    const unsubTerminalEvent = api.terminal.onEvent((event) => {
      if (
        event.type === "output" &&
        !terminalEventDispatcher.hasListeners(event.threadId, event.terminalId)
      ) {
        // Keep backend PTY flow control moving when a background thread's xterm
        // runtime is hibernated/disposed so background commands never stall.
        const bytes = event.byteLength ?? event.data.length;
        if (bytes > 0) {
          const key = `${event.threadId}::${event.terminalId}`;
          const existing = pendingHibernatedTerminalAckBytes.get(key);
          if (existing) {
            existing.bytes += bytes;
          } else {
            pendingHibernatedTerminalAckBytes.set(key, {
              threadId: event.threadId,
              terminalId: event.terminalId,
              bytes,
            });
          }
          if ((existing?.bytes ?? bytes) >= 32_768) {
            flushHibernatedTerminalAcks();
          } else if (hibernatedTerminalAckTimer === null) {
            hibernatedTerminalAckTimer = window.setTimeout(flushHibernatedTerminalAcks, 200);
          }
        }
        return;
      }
      const terminalThreadId = ThreadId.makeUnsafe(event.threadId);
      if (event.type === "activity") {
        const terminalStore = useTerminalStateStore.getState();
        const currentCliKind =
          selectThreadTerminalState(terminalStore.terminalStateByThreadId, terminalThreadId)
            .terminalCliKindsById[event.terminalId] ?? null;
        if (event.cliKind || currentCliKind !== null) {
          terminalStore.setTerminalMetadata(terminalThreadId, event.terminalId, {
            cliKind: event.cliKind,
            label: event.cliKind
              ? defaultTerminalTitleForCliKind(event.cliKind)
              : t("workspace:viewportPane_terminal"),
          });
        }
      }
      const activity = terminalActivityFromEvent(event);
      if (activity === null) {
        return;
      }
      useTerminalStateStore.getState().setTerminalActivity(terminalThreadId, event.terminalId, {
        hasRunningSubprocess: activity.hasRunningSubprocess,
        agentState: activity.agentState,
      });
    });
    const invalidateLocalServers = () => {
      void queryClient.invalidateQueries({ queryKey: serverQueryKeys.localServers() });
    };
    const unsubDevServerEvent = api.projects.onDevServerEvent((event) => {
      const store = useProjectRunStore.getState();
      if (event.type === "snapshot") {
        store.replaceAll(event.servers);
      } else if (event.type === "upserted") {
        store.upsertRun(event.server);
      } else {
        store.removeRun(event.projectId);
      }
      invalidateLocalServers();
    });
    const seedDevServers = () => {
      // The initial snapshot may arrive before this listener registers, so seed from the authoritative registry.
      void api.projects
        .listDevServers()
        .then(({ servers }) => {
          if (disposed) {
            return;
          }
          useProjectRunStore.getState().replaceAll(servers);
          invalidateLocalServers();
        })
        .catch(() => undefined);
    };
    const unsubWelcome = onServerWelcome((payload) => {
      void (async () => {
        setServerWorkspacePaths({
          homeDir: payload.homeDir,
          chatWorkspaceRoot: payload.chatWorkspaceRoot,
          studioWorkspaceRoot: payload.studioWorkspaceRoot,
          groupsWorkspaceRoot: payload.groupsWorkspaceRoot,
        });
        // The first welcome on the connection the mount-time bootstrap subscribed carries nothing new; resubscribing would load the open chat twice.
        const coveredByBootstrap =
          awaitingInitialWelcome && scopedSubscriptionConnection === currentTransportConnection();
        awaitingInitialWelcome = false;
        if (coveredByBootstrap) {
          await scopedSubscriptionRefresh;
        } else {
          await ensureScopedSubscriptions();
        }
        if (disposed) {
          return;
        }

        if (!payload.bootstrapProjectId || !payload.bootstrapThreadId) {
          return;
        }
        setProjectExpanded(payload.bootstrapProjectId, true);

        if (pathnameRef.current !== "/") {
          return;
        }
        if (handledBootstrapThreadIdRef.current === payload.bootstrapThreadId) {
          return;
        }
        await navigate({
          to: "/$threadId",
          params: { threadId: payload.bootstrapThreadId },
          replace: true,
        });
        handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
      })().catch(() => undefined);
    });
    // onServerConfigUpdated replays the cached value synchronously on subscribe; skip that replay so effect re-runs do not toast twice.
    const unsubWorkspaceKeybindings = subscribeWorkspaceKeybindings(
      queryClient,
      serverQueryKeys.config(),
    );
    let subscribed = false;
    const unsubServerConfigUpdated = onServerConfigUpdated((payload) => {
      const streamSnapshot = readLatestServerConfigSnapshot();
      if (streamSnapshot !== null) {
        queryClient.setQueryData<ServerConfig>(serverQueryKeys.config(), (current) => {
          const hydrated = withWorkspaceKeybindings(streamSnapshot);
          return current ? { ...hydrated, providers: current.providers } : hydrated;
        });
      } else {
        void queryClient.invalidateQueries({ queryKey: serverQueryKeys.config() });
      }
      if (!subscribed) return;
      const issue = payload.issues.find((entry) => entry.kind.startsWith("keybindings."));
      if (!issue) {
        return;
      }

      toastManager.add({
        type: "warning",
        title: t("common:common_invalidKeybindingsConfig"),
        description: issue.message,
        actionProps: {
          children: "Open keybindings.json",
          onClick: () => {
            void queryClient
              .ensureQueryData(serverConfigQueryOptions())
              .then((config) => {
                const editor = resolveAndPersistPreferredEditor(config.availableEditors);
                if (!editor) {
                  throw new Error("No available editors found.");
                }
                return api.shell.openInEditor(config.keybindingsConfigPath, editor);
              })
              .catch((error) => {
                toastManager.add({
                  type: "error",
                  title: t("common:advanced_unableToOpenKeybindings"),
                  description:
                    error instanceof Error
                      ? error.message
                      : t("common:common_unknownErrorOpeningFile"),
                });
              });
          },
        },
      });
    });
    const unsubProviderStatusesUpdated = onServerProviderStatusesUpdated((payload) => {
      const nextProviderDiscoveryFingerprint = providerModelDiscoveryInvalidationFingerprint(
        payload.providers,
      );
      const currentConfig = queryClient.getQueryData<ServerConfig>(serverQueryKeys.config());
      const previousProviderDiscoveryFingerprint =
        providerDiscoveryInvalidationFingerprint ??
        (currentConfig
          ? providerModelDiscoveryInvalidationFingerprint(currentConfig.providers)
          : null);
      const shouldInvalidateProviderDiscovery =
        previousProviderDiscoveryFingerprint !== null &&
        previousProviderDiscoveryFingerprint !== nextProviderDiscoveryFingerprint;
      providerDiscoveryInvalidationFingerprint = nextProviderDiscoveryFingerprint;

      void reconcileServerProviderStatuses(queryClient, payload.providers).catch(() => undefined);
      if (shouldInvalidateProviderDiscovery) {
        void queryClient.invalidateQueries({
          queryKey: ["provider-discovery", "models", "opencode"],
        });
        void queryClient.invalidateQueries({
          queryKey: ["provider-discovery", "models", "cursor"],
        });
        void queryClient.invalidateQueries({
          queryKey: ["provider-discovery", "models", "claudeAgent"],
        });
        void queryClient.invalidateQueries({
          queryKey: providerDiscoveryQueryKeys.agentsForProvider("opencode"),
        });
      }
    });
    const unsubControllerState = onControllerStateChange((state) => {
      if (state === "open") void invalidateAccountStatus(queryClient).catch(() => undefined);
    });
    const unsubServerSettingsUpdated = onServerSettingsUpdated((payload) => {
      const previousSettings = queryClient.getQueryData<ServerSettingsView>(
        serverQueryKeys.settings(),
      );
      queryClient.setQueryData(serverQueryKeys.settings(), payload.settings);
      if (didProviderEnablementChange(previousSettings, payload.settings)) {
        void queryClient.invalidateQueries({ queryKey: providerDiscoveryQueryKeys.all });
        void invalidateProviderUsageQueries(queryClient);
      } else if (didProviderCommandDiscoverySettingsChange(previousSettings, payload.settings)) {
        void queryClient.invalidateQueries({ queryKey: providerDiscoveryQueryKeys.all });
      }
      // A composer pick only moves new-chat defaults, which the push already carries whole; hydration already cached the snapshot.
      if (
        previousSettings !== undefined &&
        settingsChangedBeyondNewThreadDefaults(previousSettings, payload.settings)
      ) {
        void queryClient.invalidateQueries({
          queryKey: serverSettingsQueryOptions().queryKey,
        });
      }
    });
    subscribed = true;
    void ensureScopedSubscriptions().finally(() => {
      if (!disposed) {
        seedDevServers();
      }
    });
    const unsubscribeVisibleThreads = subscribeVisibleThreadDetailIds(() => {
      if (disposed) return;
      backgroundShellUpdates.flush();
      flushPendingBackgroundDomainEvents(true);
      refreshEvictedLeasesStillInUse();
    });
    let hiddenCatchupTickCount = 0;
    const THREAD_DETAIL_CATCHUP_IDLE_INTERVAL_MS = 30_000;
    let threadDetailCatchupTimer: number | null = null;
    let threadDetailCatchupSleepingIdle = false;

    const hasActiveThreadDetailCatchupWork = (): boolean => {
      for (const threadId of threadStates.subscribedThreadIds()) {
        if (
          shouldPollThreadDetailCatchup(threadId) ||
          threadStates.get(threadId, "terminalFence") !== undefined ||
          shouldReconcileThreadProjection(threadId) ||
          isDraftThreadAwaitingProjection(threadId)
        ) {
          return true;
        }
      }
      return false;
    };

    const scheduleThreadDetailCatchupTick = (forceActive = false) => {
      if (disposed) return;
      const hasWork = forceActive || hasActiveThreadDetailCatchupWork();
      if (threadDetailCatchupTimer !== null) {
        if (threadDetailCatchupSleepingIdle === !hasWork) return;
        window.clearInterval(threadDetailCatchupTimer);
      }
      threadDetailCatchupSleepingIdle = !hasWork;
      const delayMs = hasWork
        ? THREAD_DETAIL_CATCHUP_INTERVAL_MS
        : THREAD_DETAIL_CATCHUP_IDLE_INTERVAL_MS;
      threadDetailCatchupTimer = window.setInterval(() => {
        if (disposed) return;
        runThreadDetailCatchupTick();
        scheduleThreadDetailCatchupTick();
      }, delayMs);
    };

    const wakeThreadDetailCatchupIfIdle = () => {
      if (disposed || !threadDetailCatchupSleepingIdle) return;
      if (hasActiveThreadDetailCatchupWork()) {
        scheduleThreadDetailCatchupTick(true);
      }
    };

    const unsubscribeCatchupStoreWake = useStore.subscribe(wakeThreadDetailCatchupIfIdle);
    const unsubscribeDispatchWake = subscribePendingTurnDispatch(wakeThreadDetailCatchupIfIdle);

    const handleDocumentVisibilityChange = () => {
      if (disposed || document.visibilityState !== "visible") return;
      hiddenCatchupTickCount = 0;
      backgroundShellUpdates.flush();
      flushPendingBackgroundDomainEvents(true);
      wakeThreadDetailCatchupIfIdle();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleDocumentVisibilityChange);
    }
    const runThreadDetailCatchupTick = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        hiddenCatchupTickCount += 1;
        let hasUrgentPendingDispatch = false;
        for (const threadId of threadStates.subscribedThreadIds()) {
          if (hasPendingTurnDispatch(threadId)) {
            hasUrgentPendingDispatch = true;
            break;
          }
        }
        // Throttle non-urgent catch-up ticks while hidden: agent work runs server-side and Remote/iOS clients connect directly.
        if (!hasUrgentPendingDispatch && hiddenCatchupTickCount % 5 !== 0) {
          return;
        }
      } else {
        hiddenCatchupTickCount = 0;
      }
      const now = Date.now();
      let availableProjectionReconcileSlots = Math.max(
        0,
        THREAD_DETAIL_PROJECTION_RECONCILE_MAX_CONCURRENCY -
          threadStates.countProjectionReconcilesInFlight(),
      );
      for (const threadId of threadStates.subscribedThreadIds()) {
        const draftThreadAwaitingProjection = isDraftThreadAwaitingProjection(threadId);
        if (shouldPollThreadDetailCatchup(threadId)) {
          if (threadStates.get(threadId, "snapshotSequence") === undefined) {
            void reconcileThreadProjection(threadId).catch(() => undefined);
          } else if (
            // A pending dispatch is the lost-event failure this poll repairs, so it always polls at base cadence.
            hasPendingTurnDispatch(threadId) ||
            (now >= resolveThreadCatchupBackoff(threadId).nextReplayAt &&
              !isLiveThreadStreamDelivering(
                threadStates.get(threadId, "lastLiveEventAt") ?? null,
                now,
                THREAD_DETAIL_CATCHUP_INTERVAL_MS,
              ))
          ) {
            // A late replay result must not recreate backoff state for a thread whose lease was dropped or re-leased.
            const replaySubscriptionGeneration = threadStates.get(
              threadId,
              "subscriptionGeneration",
            );
            void replayThreadEvents(threadId)
              .then((appliedEventCount) => {
                if (
                  appliedEventCount !== null &&
                  threadStates.get(threadId, "subscriptionGeneration") ===
                    replaySubscriptionGeneration
                ) {
                  noteThreadReplayResult(threadId, appliedEventCount);
                }
              })
              .catch(() => undefined);
          }
        }
        if (
          threadStates.get(threadId, "terminalFence") === undefined &&
          !shouldReconcileThreadProjection(threadId) &&
          !draftThreadAwaitingProjection
        ) {
          threadStates.clear(threadId, "nextProjectionReconcileAt");
          continue;
        }
        const nextProjectionReconcileAt =
          threadStates.get(threadId, "nextProjectionReconcileAt") ?? now;
        const catchupBackoff = resolveThreadCatchupBackoff(threadId);
        if (
          now >= nextProjectionReconcileAt &&
          threadStates.get(threadId, "projectionReconcileInFlight") === undefined &&
          !hasThreadProjectionRepairPending(threadId) &&
          catchupBackoff.lastProjectionReconciledAt !== null &&
          now <
            catchupBackoff.lastProjectionReconciledAt +
              THREAD_DETAIL_PROJECTION_RECONCILE_MAX_INTERVAL_MS &&
          catchupBackoff.reconcileNoopStreak < THREAD_DETAIL_PROJECTION_RECONCILE_MAX_NOOP_STREAK &&
          isThreadDetailVerifiedInSync(catchupBackoff)
        ) {
          noteThreadReconcileResult(threadId, true);
          threadStates.set(
            threadId,
            "nextProjectionReconcileAt",
            Math.min(
              now + nextThreadProjectionReconcileDelayMs(threadId),
              catchupBackoff.lastProjectionReconciledAt +
                THREAD_DETAIL_PROJECTION_RECONCILE_MAX_INTERVAL_MS,
            ),
          );
          continue;
        }
        if (
          now >= nextProjectionReconcileAt &&
          threadStates.get(threadId, "projectionReconcileInFlight") === undefined &&
          shouldDeferProjectionReconcileForActiveLiveStream({
            hasSnapshot: threadStates.get(threadId, "snapshotSequence") !== undefined,
            hasRepairPending: hasThreadProjectionRepairPending(threadId),
            draftAwaitingProjection: draftThreadAwaitingProjection,
            lastLiveEventAt: threadStates.get(threadId, "lastLiveEventAt") ?? null,
            nowMs: now,
            liveWindowMs: THREAD_DETAIL_CATCHUP_INTERVAL_MS,
            lastProjectionReconciledAt: catchupBackoff.lastProjectionReconciledAt,
            deferralAnchorAt: catchupBackoff.liveDeferralAnchorAt,
            maxIntervalMs: THREAD_DETAIL_PROJECTION_RECONCILE_MAX_INTERVAL_MS,
          })
        ) {
          catchupBackoff.liveDeferralAnchorAt ??= now;
          const deadlineAnchorAt =
            catchupBackoff.lastProjectionReconciledAt ?? catchupBackoff.liveDeferralAnchorAt;
          threadStates.set(
            threadId,
            "nextProjectionReconcileAt",
            Math.min(
              now + nextThreadProjectionReconcileDelayMs(threadId),
              deadlineAnchorAt + THREAD_DETAIL_PROJECTION_RECONCILE_MAX_INTERVAL_MS,
            ),
          );
          continue;
        }
        if (
          availableProjectionReconcileSlots > 0 &&
          threadStates.get(threadId, "projectionReconcileInFlight") === undefined &&
          now >= nextProjectionReconcileAt
        ) {
          availableProjectionReconcileSlots -= 1;
          void reconcileThreadProjection(threadId).catch(() => undefined);
        }
      }
    };
    scheduleThreadDetailCatchupTick();

    return () => {
      backgroundShellUpdates.flush();
      flushPendingDomainEvents({ includeBackground: true });
      disposed = true;
      clearBackgroundDomainEventFlushTimer();
      flushHibernatedTerminalAcks();
      unsubscribeVisibleThreads();
      unsubscribeCatchupStoreWake();
      unsubscribeDispatchWake();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleDocumentVisibilityChange);
      }
      if (shellSnapshotFallbackTimer !== null) {
        window.clearTimeout(shellSnapshotFallbackTimer);
        shellSnapshotFallbackTimer = null;
      }
      if (threadDetailCatchupTimer !== null) {
        window.clearInterval(threadDetailCatchupTimer);
        threadDetailCatchupTimer = null;
      }
      needsProviderInvalidation = false;
      needsBroadGitInvalidation = false;
      pendingGitInvalidationThreadIds = new Set();
      pendingLocalGitInvalidationThreadIds = new Set();
      pendingTurnDiffInvalidationThreadIds = new Set();
      pendingStudioOutputInvalidationThreadIds = new Set();
      threadStates.resetForDispose();
      domainEventFlushThrottler.cancel();
      canvasMotionHold.cancel();
      queryInvalidationThrottler.cancel();
      if (inputYieldFlushTimer !== null) {
        window.clearTimeout(inputYieldFlushTimer);
        inputYieldFlushTimer = null;
      }
      reconcileThreadSubscriptionsRef.current = null;
      unregisterEmptyRouteRestoreRefresh();
      unregisterShellSnapshotRefresh();
      unregisterThreadDetailSyncRetry();
      void api.orchestration.unsubscribeShell().catch(() => undefined);
      releaseOrphanedThreadDetail({
        releasedThreadIds: threadStates.subscribedThreadIds(),
        keptThreadIds: new Set(visibleThreadIdsRef.current),
      });
      void Promise.all(
        threadStates
          .subscribedThreadIds()
          .map((threadId) =>
            api.orchestration.unsubscribeThread({ threadId }).catch(() => undefined),
          ),
      );
      unsubShellEvent();
      unsubThreadEvent();
      unsubRouterBeforeLoad();
      unsubThreadStreamFailure();
      unsubExecutionGeneration();
      unsubShellStreamFailure();
      unsubThreadDetailEviction();
      unsubRetainedThreadDetailIds();
      unsubTerminalEvent();
      unsubDevServerEvent();
      unsubWelcome();
      unsubServerConfigUpdated();
      unsubWorkspaceKeybindings?.();
      unsubProviderStatusesUpdated();
      unsubControllerState();
      unsubTransportOpenCount();
      unsubServerSettingsUpdated();
    };
  }, [
    applyOrchestrationEventsHotPath,
    applyShellEvent,
    applyShellEvents,
    navigate,
    queryClient,
    removeOrphanedTerminalStates,
    router,
    setProjectExpanded,
    setServerWorkspacePaths,
    syncServerShellSnapshot,
    syncServerThreadDetailHotPath,
  ]);

  useLayoutEffect(() => {
    const reconcile = reconcileThreadSubscriptionsRef.current;
    if (!reconcile) {
      return;
    }
    void reconcile(subscribedThreadIds);
  }, [subscribedThreadIds]);

  return null;
}

let lastRecoveryHydrated = false;
let lastRecoveryProjects: AppState["projects"] | undefined;
let lastRecoveryThreadIds: AppState["threadIds"] | undefined;
let lastRecoveryThreadShellById: AppState["threadShellById"] | undefined;
let lastRecoveryResult = false;

function selectNeedsDesktopProjectRecovery(state: AppState): boolean {
  if (!state.threadsHydrated) {
    lastRecoveryHydrated = false;
    lastRecoveryResult = false;
    return false;
  }
  if (
    lastRecoveryHydrated &&
    state.projects === lastRecoveryProjects &&
    state.threadIds === lastRecoveryThreadIds &&
    state.threadShellById === lastRecoveryThreadShellById
  ) {
    return lastRecoveryResult;
  }
  lastRecoveryHydrated = true;
  lastRecoveryProjects = state.projects;
  lastRecoveryThreadIds = state.threadIds;
  lastRecoveryThreadShellById = state.threadShellById;
  if (state.projects.length === 0) {
    lastRecoveryResult = true;
    return true;
  }
  const projectIds = new Set<string>();
  for (let i = 0; i < state.projects.length; i += 1) {
    projectIds.add(state.projects[i]!.id);
  }
  const threadIds = state.threadIds ?? [];
  const threadShellById = state.threadShellById;
  if (!threadShellById) {
    lastRecoveryResult = false;
    return false;
  }
  for (let i = 0; i < threadIds.length; i += 1) {
    const shell = threadShellById[threadIds[i]!];
    if (shell && !projectIds.has(shell.projectId)) {
      lastRecoveryResult = true;
      return true;
    }
  }
  lastRecoveryResult = false;
  return false;
}

function DesktopProjectBootstrap() {
  const syncServerReadModel = useStore((store) => store.syncServerReadModel);
  const needsRecovery = useStore(selectNeedsDesktopProjectRecovery);
  const projects = useStore((store) => (needsRecovery ? store.projects : null));
  const threadIds = useStore((store) => (needsRecovery ? store.threadIds : null));
  const [recoveryAttemptGate] = useState(createDesktopProjectRecoveryAttemptGate);

  useEffect(() => {
    let disposed = false;
    const api = readNativeApi();
    if (!api || !needsRecovery) {
      return;
    }

    const attempt = recoveryAttemptGate.begin();
    if (!attempt) return;
    const ownsAttempt = () => !disposed && attempt.isCurrent();

    void api.orchestration
      .getShellSnapshot()
      .then((snapshot) => {
        if (!ownsAttempt()) return;
        const needsRepair = shouldRepairDesktopProjectSnapshot(snapshot);
        if (!needsRepair) {
          if (!ownsAttempt() || !attempt.complete()) return;
          useStore.getState().syncServerShellSnapshot(snapshot);
          return;
        }
        return api.orchestration.repairState().then((repairedSnapshot) => {
          if (!ownsAttempt() || !attempt.complete()) return;
          syncServerReadModel(repairedSnapshot);
        });
      })
      .catch(() => {
        attempt.release();
      });

    return () => {
      disposed = true;
      attempt.release();
    };
  }, [needsRecovery, projects, recoveryAttemptGate, syncServerReadModel, threadIds]);

  return null;
}
