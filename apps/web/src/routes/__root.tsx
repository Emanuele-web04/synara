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
import { isBetaFeatureOn, MATES_ON } from "../betaFeatures";
import { DesktopWindowControls } from "../components/DesktopWindowControls";
import { RunningChatsQuitCoordinator } from "../components/RunningChatsQuitCoordinator";
import { AppSnapCoordinator } from "../components/AppSnapCoordinator";
import { ComposerImageBlobCoordinator } from "../components/ComposerImageBlobCoordinator";
import { useOnboarding } from "../onboarding/useOnboarding";
import { RemoteAnnouncementDialog } from "../remoteAnnouncements/RemoteAnnouncementDialog";
import { ProductAnalyticsAnnouncement } from "../components/ProductAnalyticsAnnouncement";
import { useProjectImportDialogStore } from "../projectImport/projectImportDialogStore";
import { FeatureTourDialog } from "../components/FeatureTourDialog";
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
import type { FeedbackThreadContext } from "../feedback";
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
import { createThreadSelector } from "../storeSelectors";
import { selectThreadTerminalState, useTerminalStateStore } from "../terminalStateStore";
import { terminalActivityFromEvent } from "../terminalActivity";
import { withWorkspaceKeybindings } from "../lib/hosts/workspaceKeybindings";
import {
  onServerConfigUpdated,
  onServerProviderStatusesUpdated,
  onServerSettingsUpdated,
  onServerWelcome,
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
import { useProjectRunStore } from "../projectRunStore";
import { dockTerminalThreadId } from "../lib/dockTerminalScope";
import { TaskCompletionNotifications } from "../notifications/taskCompletion";
import { MatesDesktopBridge } from "../components/mates/MatesDesktopBridge";
import { isMatesPagePath, matesPageThreadIds } from "../mates/matesState.logic";
import { useMatesPageThreadIds } from "../mates/useMatesPageThreadIds";
import { useMatesStore } from "../mates/matesStore";
import { CanvasEventBridge } from "../components/canvas/useCanvasLibrary";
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
  type PreSnapshotThreadEventBuffer,
} from "./-threadDetailSnapshotOrdering";
import {
  doesSnapshotSatisfyTerminalFence,
  isTerminalThreadSessionStatus,
} from "./-threadTerminalFence";
import { getThreadFromState, getThreadsFromState } from "../threadDerivation";
import {
  coalesceOrchestrationUiEvents,
  isDeferrableBackgroundDomainEvent,
} from "../orchestrationEventCoalescing";
import {
  isLiveThreadStreamDelivering,
  isThreadDetailVerifiedInSync,
} from "../threadDetailCatchupPolicy";
import { useAppDensity } from "../hooks/useAppDensity";
import { useChatWidth } from "../hooks/useChatWidth";
import { useCommittedPathname } from "../hooks/useCommittedPathname";
import { useDesktopAppIcon } from "../hooks/useDesktopAppIcon";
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
import { runThenSettle } from "~/lib/settle";

const SHELL_SNAPSHOT_BOOTSTRAP_FALLBACK_DELAY_MS = 1_500;
const THREAD_DETAIL_CATCHUP_INTERVAL_MS = 1_500;
const THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS = 4_500;
/** First terminal-fence reconcile runs quickly so post-settle finals are not left hanging. */
const THREAD_DETAIL_TERMINAL_FENCE_RECONCILE_DELAY_MS = 500;
const THREAD_DETAIL_PROJECTION_RECONCILE_MAX_CONCURRENCY = 2;
// Bounded backoff for the periodic catch-up polls while a healthy live stream
// keeps delivering everything: consecutive empty replays stretch the 1.5s poll
// toward 6s, and consecutive no-op projection reconciles stretch the 4.5s
// reconcile toward 18s. Both reset on a new turn, any applied event, or any
// repair signal (missing snapshot, pending dispatch, terminal fence, draft
// promotion), so recovery paths always run at base cadence.
const THREAD_DETAIL_REPLAY_MAX_NOOP_STREAK = 2;
// Full projection reconciles are the belt-and-braces resync of a running thread. After
// the turn's first authoritative resync, a thread the replay poll proves current (see
// threadDetailCatchupPolicy) skips the fetch and stretches the cadence 4.5s -> 9s -> 18s
// -> 36s -> 72s. Skips share a deadline measured from the last actual resync, so their
// accumulated delays cannot postpone that resync beyond 72s.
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

  // Single mount point for the Windows caption buttons. The cluster is pinned to the
  // window's top-right corner (frameless Windows/Linux shell; a GNOME button layout can
  // move buttons to the top-left or drop some) and renders nothing on macOS
  // or the web build, so it is safe to mount unconditionally here — including on
  // the pre-backend "connecting" screen, so the window stays closable before the
  // renderer connects. Top bars reserve space for it via
  // useDesktopTopBarWindowControlsGutterClassName().
  //
  // MUST render LAST: Electron builds the OS drag region by walking elements with
  // `-webkit-app-region` in DOM order, unioning `drag` rects and subtracting `no-drag`
  // rects in sequence. The route headers are full-width `drag-region`s that extend under
  // this cluster, so the cluster's `no-drag` rect has to be subtracted AFTER those drag
  // rects are added — otherwise the OS reclaims the corner as title-bar caption and
  // swallows the click as a window drag (the buttons render but do nothing). Rendering
  // it last in document order guarantees that subtraction wins. (z above dialogs/toasts
  // so it also stays clickable while a modal is open.)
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
          {/* Mounted globally because the host it asks about registers itself
              at sign-in, wherever the user happens to be in the app. */}
          {!readWorkspaceFrame() && <HostDiscoverabilityPrompt />}
          {!readWorkspaceFrame() && <GlobalWhatsNewSurface />}
          <TaskCompletionNotifications />
          {MATES_ON && !readWorkspaceFrame() ? <MatesDesktopBridge /> : null}
          {/* Subscribes only while the host serves the canvas (Synara Pro). */}
          <CanvasEventBridge />
          <QueuedComposerDrainCoordinator />
          <NewThreadDefaultsSyncCoordinator />
          {!readWorkspaceFrame() && (
            <>
              {/* Mirrors the accent-tinted agent cursor to the desktop host. */}
              <AgentCursorDesktopSync />
              {/* First launch shows onboarding only. The tour and Safari setup open
                  on request from Settings; feature launches do not pop sheets.
                  Remote notices come only from the published announcement feed. */}
              <SafariAccessOnboarding />
              <FeatureTourDialog />
              <GlobalOnboardingDialog />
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

/** Lets toasts for the Mates page's chat and open task show while that page is on screen. */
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

  // The update coordinator includes the same focus/visibility refresh. Keep the
  // auth-only loop for the setting-off case so enabling update checks never
  // launches duplicate provider probes on focus.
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

  // Provider latest-version checks are slow/network-backed, so keep this cadence
  // coarse while still honoring the automatic update-check setting.
  useProviderStatusRefresh({
    enabled: providerUpdateRefreshEnabled,
    initialDelayMs: PROVIDER_UPDATE_INITIAL_REFRESH_DELAY_MS,
    intervalMs: PROVIDER_UPDATE_REFRESH_INTERVAL_MS,
    minIntervalMs: PROVIDER_AUTH_REFRESH_MIN_INTERVAL_MS,
    refreshOnFocus: true,
    onRefreshSuccess: markLiveVersionCheckCompleted,
  });

  // Keep the notifier mounted while the transport is interrupted. Dropping the
  // gate makes it close any active prompt before a reconnect can reuse cached data.
  return (
    <ProviderUpdateNotifications
      liveVersionCheckCompleted={providerUpdateRefreshEnabled && liveVersionCheckCompleted}
    />
  );
}

function ProviderModelDiscoveryWarmer() {
  // OMP is the only provider with no static model fallback whose catalog also
  // takes ~3s to fetch (`omp models --json` cold-start), so it is the lone
  // provider that doesn't render instantly when the model picker opens. Warm it
  // at app startup — ahead of the picker opening — so the catalog is ready by
  // the time the user browses to OMP. The server caches that catalog globally
  // (keyed by account, binary path and agent dir), and the picker shares this
  // account-global query across projects.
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
      // Build options from the two primitive fields the omp query reads:
      // `settings` is rebuilt every render, so depending on it would re-fire the
      // query (and its retry chain against a failing binary) on every render.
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

// Extracted to module scope so its run-always cleanup can stay a try/finally: the
// React Compiler does not compile module functions, so the finally block is fine
// here even though it would bail out the component body.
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
    // Refresh is best-effort UI sync; it must not keep the progress toast alive.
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
    // Surface the exact manual commands so a user whose one-click update
    // failed (EACCES on global npm, PATH/package-manager mismatch, etc.) can
    // copy and run them in a terminal instead of being stuck.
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

    // Key the prompt by the complete provider/version set so a partial refresh
    // cannot stack a second "Update all" prompt on top of the first one.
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
  const { activeProject, focusedThreadId } = useFocusedChatContext();
  const isOpen = useFeedbackDialogStore((state) => state.isOpen);
  // The report describes the live thread, transcript counts included; only follow it while
  // the dialog is open so a closed dialog does not re-render for every streamed token.
  const activeThread = useStore(
    useMemo(() => createThreadSelector(isOpen ? focusedThreadId : null), [focusedThreadId, isOpen]),
  );
  const requestedContext = useFeedbackDialogStore((state) => state.context);
  const setOpen = useFeedbackDialogStore((state) => state.setOpen);
  const context: FeedbackThreadContext = requestedContext ?? {
    provider: activeThread?.modelSelection.provider ?? null,
    model: activeThread?.modelSelection.model ?? null,
    projectKind: activeProject?.kind ?? null,
    environmentMode: activeThread?.envMode ?? null,
    runtimeMode: activeThread?.runtimeMode ?? null,
    interactionMode: activeThread?.interactionMode ?? null,
    sessionStatus: activeThread?.session?.status ?? null,
    latestTurnState: activeThread?.latestTurn?.state ?? null,
    messageCount: activeThread?.messages.length ?? 0,
    activityCount: activeThread?.activities.length ?? 0,
    hasPendingApproval: activeThread?.hasPendingApprovals === true,
    hasPendingUserInput: activeThread?.hasPendingUserInput === true,
    hasThreadError: Boolean(activeThread?.error),
  };

  const [hasOpened, setHasOpened] = useState(false);
  if (isOpen && !hasOpened) setHasOpened(true);

  if (!hasOpened) return null;

  return (
    <Suspense fallback={null}>
      <FeedbackDialog open={isOpen} context={context} onOpenChange={setOpen} />
    </Suspense>
  );
}

// The dialog pulls in the provider sign-in terminal (xterm and addons), so it stays out
// of the eager router graph and only loads the first time the tour actually opens.
const OnboardingDialog = lazy(() =>
  import("../onboarding/OnboardingDialog").then((module) => ({
    default: module.OnboardingDialog,
  })),
);

function GlobalOnboardingDialog() {
  const onboarding = useOnboarding();
  // Stay mounted after the first open so the close animation can play and a replay
  // from Settings does not re-suspend.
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
  // Single mount point per app session. The hook owns the "popout visible" and
  // "dialog open" booleans and the seen-marker persistence; this component is
  // just the plumbing that renders them together so they share one entry.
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
    // Silent-bootstrap or noop — nothing to render on either surface.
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

// Both catch-up predicates also honor the composer's pending-dispatch signal:
// the store-derived checks describe what the client already believes, and the
// exact failure being repaired is a lost `thread.session-set(running)` event
// that leaves that belief stale. A turn dispatched with no observed echo must
// force re-sync regardless of what the store says.
//
// A store-derived busy state may belong to an earlier queued turn, so it cannot
// safely retire the marker for the new dispatch. The marker therefore remains
// independent until its age cap expires or the dispatch site proves that no
// server turn remains.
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

/**
 * Frees the detail of threads whose stream lease just dropped and that nothing
 * else owns. Batched into one store write because every write re-runs the
 * retention reconcile.
 */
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
  // The store's detail-wipe transition also drops each thread's resume cursor,
  // so a resubscribe after this release fetches a fresh snapshot.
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
  const hostThreadIds = useMemo(
    () =>
      activeSplitView
        ? resolveSplitViewThreadIds(activeSplitView)
        : routeThreadId
          ? [routeThreadId]
          : [],
    [activeSplitView, routeThreadId],
  );
  // Right-dock sidechat panes render a full ChatView for their embedded thread,
  // so they need a detail lease exactly like split-view panes: without one the
  // sidechat's snapshot never syncs and its transcript stays on the loading state.
  // The Inbox route (`/pull-requests`) hosts a thread-less dock for standalone side chats.
  const dockStateByThreadId = useRightDockStore((store) => store.dockStateByThreadId);
  const isGitHubInboxRoute = pathname === "/pull-requests" || pathname === "/pull-requests/";
  // The Mates page shows a mate's chat and a task beside it without a `$threadId` route, so it
  // names them here: on screen, they lease ahead of retained threads like any chat route's.
  const isMatesRoute = isMatesPagePath(pathname);
  const matesSearchMate = useSearch({
    strict: false,
    select: (search) => (typeof search.mate === "string" ? search.mate : null),
  });
  const matesSearchTask = useSearch({
    strict: false,
    select: (search) => (typeof search.task === "string" ? search.task : null),
  });
  const matesData = useMatesStore((store) => store.data);
  const matesPageThreads = useMemo(
    () =>
      isMatesRoute
        ? matesPageThreadIds(matesData, { mate: matesSearchMate, task: matesSearchTask })
        : EMPTY_THREAD_IDS,
    [isMatesRoute, matesData, matesSearchMate, matesSearchTask],
  );
  const visibleThreadIds = useMemo(
    () => [
      ...hostThreadIds,
      ...matesPageThreads,
      ...resolveVisibleDockSidechatThreadIds({
        dockRendered: routeSearch.view !== "editor",
        dockStateByThreadId,
        hostThreadIds: isGitHubInboxRoute
          ? [...hostThreadIds, GITHUB_INBOX_DOCK_HOST_ID]
          : canvasWorkId
            ? [...hostThreadIds, canvasDockHostId(canvasWorkId)]
            : hostThreadIds,
      }),
    ],
    [
      canvasWorkId,
      dockStateByThreadId,
      hostThreadIds,
      isGitHubInboxRoute,
      matesPageThreads,
      routeSearch.view,
    ],
  );
  const retainedThreadIds = useRetainedThreadDetailIds();
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const serverThreadIdSet = useMemo(() => new Set(serverThreadIds), [serverThreadIds]);
  // Pipeline the remembered landing thread's detail subscription alongside
  // `subscribeShell` when cold-booting onto `/`. Keeping the speculative lease
  // alive once hydrated (if the thread exists in the shell snapshot) avoids a
  // drop/resubscribe flicker in the single tick before `RestoreOrCreateChatRoute`
  // navigates to `/$threadId`.
  const speculativeRestoredThreadId = useMemo(() => {
    if (pathname !== "/" || hostThreadIds.length > 0) {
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
  }, [hostThreadIds.length, pathname, serverThreadIdSet, threadsHydrated]);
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
        serverThreadIds.filter((threadId) =>
          isSidechatThread(sidebarThreadSummaryById[threadId] ?? {}),
        ),
      ),
    [serverThreadIds, sidebarThreadSummaryById],
  );
  const sidechatThreadIdSetRef = useRef(sidechatThreadIdSet);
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
  // Stabilize the lease array by content: `serverThreads` re-emits on every
  // streaming update, and an identity-changing lease list would enqueue a no-op
  // subscription reconcile per render onto the serialized subscribe chain.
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

  // Latest-value mirrors read by the subscription effect's post-commit async
  // callbacks (welcome handler, scoped-subscription reconcile, terminal cleanup).
  // The refs are seeded via useRef init, so mount reads stay correct before this
  // runs; subsequent renders refresh them here instead of during render.
  useEffect(() => {
    pathnameRef.current = pathname;
    visibleThreadIdsRef.current = subscribedThreadIds;
    currentVisibleThreadIdsRef.current = visibleThreadIds;
    sidechatThreadIdSetRef.current = sidechatThreadIdSet;
    // Retention must know what is on screen: an evicted visible thread keeps its
    // shell row and renders as an empty conversation until a snapshot lands.
    setVisibleThreadDetailIds(visibleThreadIds);
  }, [pathname, sidechatThreadIdSet, subscribedThreadIds, visibleThreadIds]);

  // Every viewed saved thread enters the bounded 15-minute LRU cache while
  // visible so switching away releases its refCount to 0 without immediately
  // wiping cached detail or interrupting-and-resubscribing its live stream.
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
    // Tool completions: local Git state only (no GitHub repository / pull-request reads).
    let pendingLocalGitInvalidationThreadIds = new Set<ThreadId>();
    let pendingProjectFileInvalidationThreadIds = new Set<ThreadId>();
    let pendingTurnDiffInvalidationThreadIds = new Set<ThreadId>();
    let pendingStudioOutputInvalidationThreadIds = new Set<ThreadId>();
    let pendingDomainEvents: OrchestrationEvent[] = [];
    // Background threads' streaming deltas/activities coalesce at a lower cadence
    // so offscreen agents keep running on the server without forcing 10Hz store
    // commits in the renderer. Drained synchronously whenever a thread becomes
    // visible or receives a non-deferrable lifecycle event.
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
    let shellSubscriptionGeneration = 0;
    let shellSnapshotReceivedGeneration = -1;
    let pendingShellEvents: OrchestrationShellStreamEvent[] = [];
    const subscribedThreadIds = new Set<ThreadId>();
    const threadSnapshotSequenceById = new Map<ThreadId, number>();
    const pendingThreadEventsById = new Map<
      ThreadId,
      PreSnapshotThreadEventBuffer<OrchestrationEvent>
    >();
    // Cached resume cursor each subscription started from, until a current
    // snapshot confirms the subscription. Before that, a lower snapshot can be a server reset.
    const threadResumeSeedSequenceById = new Map<ThreadId, number>();
    const threadSnapshotRequestInFlight = new Set<ThreadId>();
    const threadSnapshotRefreshPending = new Set<ThreadId>();
    const evictedLeasedThreadIds = new Set<ThreadId>();
    const threadSnapshotNotFoundRetryAttempted = new Set<ThreadId>();
    const threadReplayRequestInFlight = new Set<ThreadId>();
    const threadProjectionReconcileInFlight = new Map<ThreadId, number>();
    const threadProjectionReconcilePendingById = new Map<ThreadId, number>();
    const threadProjectionTerminalFencePending = new Set<ThreadId>();
    // Sequence of the session-set / shell upsert that armed each terminal fence.
    // Cleared only once a detail snapshot proves post-settle assistant finals
    // have been projected (see doesSnapshotSatisfyTerminalFence).
    const threadProjectionTerminalFenceSequenceById = new Map<ThreadId, number>();
    const threadProjectionTerminalFenceArmedAtById = new Map<ThreadId, number>();
    const threadSubscriptionGenerationById = new Map<ThreadId, number>();
    const nextThreadProjectionReconcileAtById = new Map<ThreadId, number>();
    let nextThreadSubscriptionGeneration = 0;
    let reconcileThreadSubscriptionsChain = Promise.resolve();

    const armThreadProjectionTerminalFence = (threadId: ThreadId, sequence: number): void => {
      threadProjectionTerminalFencePending.add(threadId);
      // Keep the earliest arming sequence / clock: a later ready upsert must not
      // raise the bar past finals that already landed after the first settle.
      const previousSequence = threadProjectionTerminalFenceSequenceById.get(threadId);
      if (previousSequence === undefined || sequence < previousSequence) {
        threadProjectionTerminalFenceSequenceById.set(threadId, sequence);
      }
      if (!threadProjectionTerminalFenceArmedAtById.has(threadId)) {
        threadProjectionTerminalFenceArmedAtById.set(threadId, Date.now());
      }
      nextThreadProjectionReconcileAtById.set(
        threadId,
        Date.now() + THREAD_DETAIL_TERMINAL_FENCE_RECONCILE_DELAY_MS,
      );
    };

    const clearThreadProjectionTerminalFence = (threadId: ThreadId): void => {
      threadProjectionTerminalFencePending.delete(threadId);
      threadProjectionTerminalFenceSequenceById.delete(threadId);
      threadProjectionTerminalFenceArmedAtById.delete(threadId);
    };

    const isDraftThreadAwaitingProjection = (threadId: ThreadId): boolean => {
      if (useComposerDraftStore.getState().draftThreadsByThreadId[threadId] === undefined) {
        return false;
      }
      return (
        !threadSnapshotSequenceById.has(threadId) ||
        getThreadFromState(useStore.getState(), threadId) === undefined
      );
    };

    // Catch-up poll backoff, keyed by (threadId, turnId): a new turn resets the
    // cadence so fresh activity repairs fast, while consecutive no-op polls
    // during a healthy stream stretch toward their bounded caps.
    interface ThreadCatchupBackoff {
      turnId: string | null;
      replayNoopStreak: number;
      nextReplayAt: number;
      reconcileNoopStreak: number;
      /** Monotonic count of detail events applied (live or replayed) for this entry. */
      appliedEventSerial: number;
      /** `appliedEventSerial` when the latest replay resolved empty; null until one does. */
      emptyReplayAtEventSerial: number | null;
      /** Time a full projection snapshot was last applied during this turn. */
      lastProjectionReconciledAt: number | null;
    }
    const threadCatchupBackoffById = new Map<ThreadId, ThreadCatchupBackoff>();
    // When each subscribed thread's own live stream last applied an event; replay
    // polls wait for a delivering stream to go quiet (threadDetailCatchupPolicy).
    const lastLiveThreadEventAtById = new Map<ThreadId, number>();
    const resolveThreadCatchupBackoff = (threadId: ThreadId): ThreadCatchupBackoff => {
      const turnId = getThreadFromState(useStore.getState(), threadId)?.latestTurn?.turnId ?? null;
      let entry = threadCatchupBackoffById.get(threadId);
      if (entry === undefined || entry.turnId !== turnId) {
        entry = {
          turnId,
          replayNoopStreak: 0,
          nextReplayAt: 0,
          reconcileNoopStreak: 0,
          appliedEventSerial: 0,
          emptyReplayAtEventSerial: null,
          lastProjectionReconciledAt: null,
        };
        threadCatchupBackoffById.set(threadId, entry);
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
      // An empty replay is proof the client cursor sits at the server's detail head
      // as of the last applied event.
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
    // Repair paths never back off and never skip: they exist to fix a client that is
    // known (or suspected) to be out of sync, and delaying them delays recovery.
    // An unsent local draft without an active turn dispatch is not out of sync;
    // let its projection poll back off instead of polling SQLite every 5s forever.
    const hasThreadProjectionRepairPending = (threadId: ThreadId): boolean =>
      threadProjectionTerminalFencePending.has(threadId) || hasPendingTurnDispatch(threadId);
    const nextThreadProjectionReconcileDelayMs = (threadId: ThreadId): number => {
      if (hasThreadProjectionRepairPending(threadId)) {
        const entry = resolveThreadCatchupBackoff(threadId);
        entry.reconcileNoopStreak = 0;
        return THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS;
      }
      const entry = resolveThreadCatchupBackoff(threadId);
      return THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS * 2 ** entry.reconcileNoopStreak;
    };

    const beginThreadSubscription = (threadId: ThreadId) => {
      // Cursor resume delivers no snapshot: the stream replays only the gap on
      // top of the cached detail. Seed the live cursor so gap/live events apply
      // immediately instead of buffering while waiting for a snapshot — which
      // is also what previously triggered the unsubscribe-resubscribe race that
      // re-shipped full history.
      const resumeCursor = getThreadDetailResumeCursor(threadId);
      if (resumeCursor === undefined) {
        threadSnapshotSequenceById.delete(threadId);
        threadResumeSeedSequenceById.delete(threadId);
      } else {
        threadSnapshotSequenceById.set(threadId, resumeCursor);
        threadResumeSeedSequenceById.set(threadId, resumeCursor);
      }
      pendingThreadEventsById.set(threadId, createPreSnapshotThreadEventBuffer());
      threadSnapshotRequestInFlight.delete(threadId);
      threadSnapshotRefreshPending.delete(threadId);
      threadSnapshotNotFoundRetryAttempted.delete(threadId);
      threadProjectionReconcileInFlight.delete(threadId);
      threadProjectionReconcilePendingById.delete(threadId);
      clearThreadProjectionTerminalFence(threadId);
      threadCatchupBackoffById.delete(threadId);
      lastLiveThreadEventAtById.delete(threadId);
      nextThreadSubscriptionGeneration += 1;
      threadSubscriptionGenerationById.set(threadId, nextThreadSubscriptionGeneration);
      nextThreadProjectionReconcileAtById.set(
        threadId,
        Date.now() + THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS,
      );
    };

    const threadOverflowToastId = (threadId: ThreadId) => `stream-overflow:thread:${threadId}`;

    // Single choke point for handing a thread detail event to the reducer.
    // The reducer silently ignores detail events for a thread the store no
    // longer holds (pruned by a shell full sync, evicted, deleted), and domain
    // events never create thread records, so advancing the fence and resume
    // cursor first would vouch for events that never landed — a later cursor
    // resume would then skip them forever. When the thread is missing, drop
    // the resume bookkeeping and re-snapshot through the projection instead.
    const applyFencedThreadEvent = (
      threadId: ThreadId,
      event: OrchestrationEvent,
      source: "stream" | "replay",
    ): boolean => {
      const state = useStore.getState();
      if (!getThreadFromState(state, threadId)) {
        threadSnapshotSequenceById.delete(threadId);
        pendingThreadEventsById.delete(threadId);
        clearThreadDetailResumeCursor(threadId);
        if (subscribedThreadIds.has(threadId)) {
          void reconcileThreadProjection(threadId).catch(() => undefined);
        }
        return false;
      }
      threadSnapshotSequenceById.set(threadId, event.sequence);
      advanceThreadDetailResumeCursor(threadId, event.sequence);
      queueDomainEvent(event);
      // Catch-up replay can advance a dead stream's cursor; only that stream's
      // own delivery proves recovery and can dismiss its exhausted failure.
      if (source === "stream" && state.threadDetailSyncById?.[threadId] === "failed") {
        useStore.getState().clearThreadDetailSyncFailure(threadId);
        toastManager.close(threadOverflowToastId(threadId));
      }
      // Any applied event — live or replayed — is fresh activity: drop the
      // replay backoff so a subsequently lost event repairs at base cadence.
      const backoff = threadCatchupBackoffById.get(threadId);
      if (backoff !== undefined) {
        backoff.replayNoopStreak = 0;
        backoff.nextReplayAt = 0;
        backoff.appliedEventSerial += 1;
      }
      if (source === "stream") lastLiveThreadEventAtById.set(threadId, Date.now());
      return true;
    };

    const flushThreadBuffer = (threadId: ThreadId, snapshotSequence: number) => {
      const { events, lostEvents } = drainPreSnapshotThreadEvents(
        pendingThreadEventsById.get(threadId),
        threadSnapshotSequenceById.get(threadId) ?? snapshotSequence,
      );
      pendingThreadEventsById.delete(threadId);
      if (lostEvents) {
        // Buffer overflow dropped events the applied snapshot does not cover.
        // Applying the rest would leave a hole in streamed text, so keep the
        // snapshot, buffer live events again, and resync from a fresh snapshot.
        threadSnapshotSequenceById.delete(threadId);
        pendingThreadEventsById.set(threadId, createPreSnapshotThreadEventBuffer());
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
      for (const event of nextPending) {
        shellSnapshotSequence = Math.max(shellSnapshotSequence, event.sequence);
        applyShellEvent(event);
      }
    };

    const reconcileThreadSubscriptions = async (threadIds: readonly ThreadId[]) => {
      const nextThreadIds = new Set(threadIds);
      const activeCountBeforeRemovals = subscribedThreadIds.size;
      const removals = [...subscribedThreadIds].filter((threadId) => !nextThreadIds.has(threadId));
      const additions = [...nextThreadIds].filter((threadId) => !subscribedThreadIds.has(threadId));
      if (removals.length === 0 && additions.length === 0) {
        return;
      }

      // Release dropped leases before subscribing additions when the server's
      // per-client stream budget would otherwise be exceeded; when spare slots
      // exist, issue subscriptions in parallel so switches do not wait on teardown.
      const mustReleaseBeforeSubscribing =
        removals.length > 0 &&
        activeCountBeforeRemovals + additions.length > WS_STREAM_LIMITS.threadPerClient;
      for (const threadId of removals) {
        threadSnapshotSequenceById.delete(threadId);
        threadResumeSeedSequenceById.delete(threadId);
        pendingThreadEventsById.delete(threadId);
        threadSnapshotRequestInFlight.delete(threadId);
        threadSnapshotRefreshPending.delete(threadId);
        evictedLeasedThreadIds.delete(threadId);
        threadSnapshotNotFoundRetryAttempted.delete(threadId);
        threadReplayRequestInFlight.delete(threadId);
        threadProjectionReconcileInFlight.delete(threadId);
        threadProjectionReconcilePendingById.delete(threadId);
        clearThreadProjectionTerminalFence(threadId);
        threadSubscriptionGenerationById.delete(threadId);
        nextThreadProjectionReconcileAtById.delete(threadId);
        threadCatchupBackoffById.delete(threadId);
        lastLiveThreadEventAtById.delete(threadId);
        subscribedThreadIds.delete(threadId);
      }
      // A retention eviction can refresh a thread whose lease is dropping in the
      // same tick, so the refreshed snapshot may already have landed. Retention
      // no longer owns the entry, and eviction only runs from retention entries,
      // so without this the restored slices stay in the store forever.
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
      }

      for (const threadId of additions) {
        beginThreadSubscription(threadId);
        subscribedThreadIds.add(threadId);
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
        .then(operation);
      return reconcileThreadSubscriptionsChain;
    };

    const unregisterThreadDetailSyncRetry = registerThreadDetailSyncRetry((threadId) =>
      enqueueThreadSubscriptionOperation(async () => {
        if (disposed || !subscribedThreadIds.has(threadId)) return;
        // Both retry surfaces use the owner's normal cursor/fence initialization.
        beginThreadSubscription(threadId);
        const generation = threadSubscriptionGenerationById.get(threadId);
        useStore.getState().clearThreadDetailSyncFailure(threadId);
        try {
          await api.orchestration.subscribeThread(buildThreadSubscribeInput(threadId));
        } catch {
          if (
            disposed ||
            !subscribedThreadIds.has(threadId) ||
            threadSubscriptionGenerationById.get(threadId) !== generation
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
      if (threadSnapshotRequestInFlight.has(threadId)) {
        // The in-flight snapshot predates whatever triggered this call (a
        // retention eviction wiped detail the running request cannot know about),
        // so re-arm instead of dropping it and leaving the thread blank.
        threadSnapshotRefreshPending.add(threadId);
        return Promise.resolve();
      }
      threadSnapshotRequestInFlight.add(threadId);
      return enqueueThreadSubscriptionOperation(async () => {
        if (disposed || !subscribedThreadIds.has(threadId)) {
          return;
        }
        await api.orchestration.unsubscribeThread({ threadId }).catch(() => undefined);
        if (disposed || !subscribedThreadIds.has(threadId)) {
          return;
        }
        // Every caller of this restart wants authoritative history (wiped or
        // never-synced detail), so a cursor resume would skip exactly the
        // snapshot being requested.
        clearThreadDetailResumeCursor(threadId);
        await api.orchestration.subscribeThread({ threadId }).catch(() => undefined);
      }).finally(() => {
        threadSnapshotRequestInFlight.delete(threadId);
        if (!threadSnapshotRefreshPending.delete(threadId)) {
          return;
        }
        if (disposed || !subscribedThreadIds.has(threadId)) {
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
        .filter((threadId) => subscribedThreadIds.has(threadId) && threadId in draftsByThreadId);
    }

    function reconcileMissingSubscribedThreadProjections(threadIds: readonly ThreadId[]) {
      for (const threadId of threadIds) {
        if (!threadSnapshotSequenceById.has(threadId)) {
          void reconcileThreadProjection(threadId).catch(() => undefined);
        }
      }
    }

    const applyAuthoritativeShellSnapshot = (snapshot: OrchestrationShellSnapshot) => {
      if (disposed) return false;
      // A query can resolve after the live shell stream has already moved
      // forward. Never roll the store back behind the EventRouter fence.
      if (shellSnapshotSequence >= 0 && snapshot.snapshotSequence < shellSnapshotSequence) {
        return false;
      }
      const promotedDraftThreadIds = collectSubscribedDraftsInShell(snapshot.threads);
      shellSnapshotSequence = snapshot.snapshotSequence;
      syncServerShellSnapshot(snapshot);
      reconcilePromotedDraftsFromShellThreads(snapshot.threads);
      flushShellBuffer(snapshot.snapshotSequence);
      removeOrphanedTerminalsForCurrentState();
      reconcileMissingSubscribedThreadProjections(promotedDraftThreadIds);
      return true;
    };

    const applyQueriedShellSnapshot = (snapshot: OrchestrationShellSnapshot) => {
      if (shouldApplyBootstrapShellSnapshot(snapshot)) {
        return applyAuthoritativeShellSnapshot(snapshot);
      }
      // A fresh empty-shell proof can settle route recovery without replacing hydrated state.
      return (
        !disposed &&
        shellSnapshotSequence >= 0 &&
        snapshot.snapshotSequence >= shellSnapshotSequence &&
        snapshot.emptyThreadShellVerified === true &&
        snapshot.threads.length === 0
      );
    };

    // The live shell stream normally delivers the bootstrap snapshot. Only
    // fall back until either the stream or a query has returned one. Collection
    // emptiness is valid user state, so it cannot indicate whether bootstrap
    // succeeded. Every extra request recomputes and ships the whole sidebar
    // (about 1 MB per 600 threads) and queues behind the thread-detail snapshot
    // on the server's single SQLite connection.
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

    // Each subscription generation owns one fallback timer. Deferring it gives
    // the shell stream's snapshot time to land first, while replacing an older
    // generation's timer keeps reconnect recovery tied to the current stream.
    let shellSnapshotFallbackTimer: number | null = null;
    const scheduleShellSnapshotFallback = (generation: number) => {
      shellSnapshotFallbackTimer = window.setTimeout(() => {
        shellSnapshotFallbackTimer = null;
        void loadBootstrapShellSnapshotIfMissing(generation).catch(() => undefined);
      }, SHELL_SNAPSHOT_BOOTSTRAP_FALLBACK_DELAY_MS);
    };

    const unregisterShellSnapshotRefresh = registerShellSnapshotRefresh(async (minSequence) => {
      if (disposed) return false;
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

    // Counts successful socket opens so the first welcome can tell whether the
    // mount-time bootstrap already subscribed on the connection that sent it.
    // Requests issued while connecting land on the next open, hence `+ 1`.
    let transportOpenCount = 0;
    let transportOpen = false;
    const unsubTransportOpenCount = addWsTransportStateListener(
      (state) => {
        if (state === "open" && !transportOpen) {
          transportOpenCount += 1;
          // Boot hydrates from subscribeConfig. A reconnect must replace any
          // config left in React Query from the previous socket.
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
      const refresh = (async () => {
        shellSnapshotSequence = -1;
        pendingShellEvents = [];
        // Pipeline shell and active-thread subscriptions concurrently so the
        // initial transcript streams alongside the sidebar snapshot instead of
        // waiting an extra round trip.
        const subscribeShellPromise = api.orchestration
          .subscribeShell()
          .catch(() => loadBootstrapShellSnapshotIfMissing(generation));
        const reconcileThreadsPromise = enqueueThreadSubscriptionOperation(async () => {
          threadSnapshotSequenceById.clear();
          threadResumeSeedSequenceById.clear();
          pendingThreadEventsById.clear();
          threadSnapshotRequestInFlight.clear();
          threadSnapshotRefreshPending.clear();
          evictedLeasedThreadIds.clear();
          threadReplayRequestInFlight.clear();
          threadProjectionReconcileInFlight.clear();
          threadProjectionTerminalFencePending.clear();
          threadProjectionTerminalFenceSequenceById.clear();
          threadProjectionTerminalFenceArmedAtById.clear();
          threadSubscriptionGenerationById.clear();
          nextThreadProjectionReconcileAtById.clear();
          threadCatchupBackoffById.clear();
          lastLiveThreadEventAtById.clear();
          const previousThreadIds = [...subscribedThreadIds];
          subscribedThreadIds.clear();
          // Reconnect drops every lease at once, so the reconcile below sees no
          // removals to clean up. Free detail for threads that retention does not
          // own and the reconcile will not re-lease, while leaving the threads it
          // does re-lease untouched so a reconnect never blanks the open chat.
          releaseOrphanedThreadDetail({
            releasedThreadIds: previousThreadIds,
            keptThreadIds: new Set(visibleThreadIdsRef.current),
          });
          await Promise.all(
            previousThreadIds.map((threadId) =>
              api.orchestration.unsubscribeThread({ threadId }).catch(() => undefined),
            ),
          );
          await reconcileThreadSubscriptions(visibleThreadIdsRef.current);
        });
        await Promise.all([subscribeShellPromise, reconcileThreadsPromise]);
      })().finally(() => {
        if (scopedSubscriptionRefresh === refresh) {
          scopedSubscriptionRefresh = null;
        }
      });
      scopedSubscriptionRefresh = refresh;
      return refresh;
    };

    const removeOrphanedTerminalsForCurrentState = () => {
      const draftThreadIds = Object.keys(
        useComposerDraftStore.getState().draftThreadsByThreadId,
      ) as ThreadId[];
      const activeThreadIds = collectActiveTerminalThreadIds({
        snapshotThreads: getThreadsFromState(useStore.getState()).map((thread) => ({
          id: thread.id,
          deletedAt: null,
          archivedAt: thread.archivedAt ?? null,
        })),
        draftThreadIds,
      });
      // Right-dock terminals live under a synthetic scope derived from each active
      // thread; retain those scopes so docked terminals are not pruned mid-session.
      // Snapshot first: we mutate the set while iterating its prior membership.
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
      // Every event still in `pendingBackgroundDomainEventsByThread` arrived after
      // any queued non-deferrable event for that thread in `pendingDomainEvents`,
      // so drain `pendingDomainEvents` first to preserve strict per-thread order.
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
      // Deleting the entry being visited is safe during Map iteration.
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
        // Invalidate workspace entry queries so the @-mention file picker
        // reflects files created, deleted, or restored during this turn.
        void queryClient.invalidateQueries({ queryKey: projectQueryKeys.all });
      } else if (pendingTurnDiffInvalidationThreadIds.size > 0) {
        // Scoped to the finalized turns' threads; their file queries ride the
        // file-change pass below unless every project cache was already dropped.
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
        // Mid-turn file-change activities: refresh the editor file tree and
        // open file preview for just the affected workspaces.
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
        // File-change activities cover non-Git Studio chats; finalized checkpoints cover Git.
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
          // A full refresh for the same checkout already covers its local state.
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

    // Every queued event already advanced its thread cursor, so any snapshot the
    // router accepts (at or past that cursor) contains it. Apply the queue first:
    // flushing it on top of the snapshot would re-append streamed deltas and
    // regress newer session state.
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
        // Preserve per-thread event order: drain any buffered background deltas
        // for this thread ahead of a non-deferrable lifecycle/settled event.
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

    // Resolves the number of events actually applied, or null when the replay
    // was skipped (already in flight, no cursor, or target already reached) —
    // callers driving the poll backoff must not count a skip as an empty poll.
    const replayThreadEvents = async (
      threadId: ThreadId,
      targetSequence?: number,
    ): Promise<number | null> => {
      if (disposed || threadReplayRequestInFlight.has(threadId)) {
        return null;
      }
      const fromSequence = threadSnapshotSequenceById.get(threadId);
      if (
        fromSequence === undefined ||
        (targetSequence !== undefined && fromSequence >= targetSequence)
      ) {
        return null;
      }
      threadReplayRequestInFlight.add(threadId);
      // Promise chain keeps the run-always cleanup (finally) and lets a replay
      // rejection propagate to callers exactly as the try/finally did.
      return await api.orchestration
        .replayEvents(fromSequence, threadId)
        .then((replayedEvents) => {
          let appliedEventCount = 0;
          for (const event of replayedEvents
            .filter((candidate) => isThreadDetailEventForThread(candidate, threadId))
            .filter(
              (candidate) => targetSequence === undefined || candidate.sequence <= targetSequence,
            )
            .toSorted((left, right) => left.sequence - right.sequence)) {
            const latestThreadSequence = threadSnapshotSequenceById.get(threadId) ?? fromSequence;
            if (event.sequence <= latestThreadSequence) {
              continue;
            }
            if (!applyFencedThreadEvent(threadId, event, "replay")) {
              break;
            }
            appliedEventCount += 1;
          }
          if (appliedEventCount === 0) {
            // An empty replay is evidence of a quiet stream only if nothing
            // else moved the cursor while it ran. A replay raced by live
            // events (they applied first, so every replayed event was skipped)
            // must not feed the no-op backoff.
            const cursorAdvancedDuringReplay =
              (threadSnapshotSequenceById.get(threadId) ?? fromSequence) > fromSequence;
            return cursorAdvancedDuringReplay ? null : 0;
          }
          return appliedEventCount;
        })
        .finally(() => {
          threadReplayRequestInFlight.delete(threadId);
        });
    };

    const reconcileThreadProjection = async (
      threadId: ThreadId,
      options?: { readonly queueIfInFlight?: boolean },
    ): Promise<void> => {
      const subscriptionGeneration = threadSubscriptionGenerationById.get(threadId);
      if (disposed || !subscribedThreadIds.has(threadId) || subscriptionGeneration === undefined) {
        return;
      }
      if (threadProjectionReconcileInFlight.has(threadId)) {
        if (options?.queueIfInFlight === true) {
          threadProjectionReconcilePendingById.set(threadId, subscriptionGeneration);
        }
        return;
      }
      threadProjectionReconcileInFlight.set(threadId, subscriptionGeneration);
      let projectionConfirmed = false;
      let projectionSatisfiesTerminalFence = false;
      let projectionAttemptFailed = false;
      try {
        const snapshot = await api.orchestration.getThreadDetailSnapshot({ threadId });
        if (
          disposed ||
          threadSubscriptionGenerationById.get(threadId) !== subscriptionGeneration ||
          !canApplyThreadSnapshot({ threadId, leasedThreadIds: subscribedThreadIds })
        ) {
          return;
        }
        if (snapshot === null) {
          if (isDraftThreadAwaitingProjection(threadId)) {
            noteThreadReconcileResult(threadId, true);
          }
          return;
        }
        const currentSequence = threadSnapshotSequenceById.get(threadId) ?? -1;
        // The RPC response can race a newer stream event. An older projection is
        // authoritative only for its own fence; applying it after the live cursor
        // advances would roll the thread back and the already-consumed event is no
        // longer buffered to restore it.
        if (snapshot.snapshotSequence < currentSequence) {
          return;
        }
        const currentThread = getThreadFromState(useStore.getState(), threadId);
        const projectionRepairsTerminalFence = threadProjectionTerminalFencePending.has(threadId);
        const projectionSettlesCurrentTurn =
          currentThread?.latestTurn?.state === "running" &&
          snapshot.thread.latestTurn !== null &&
          snapshot.thread.latestTurn.turnId === currentThread.latestTurn.turnId &&
          snapshot.thread.latestTurn.state !== "running" &&
          snapshot.thread.latestTurn.completedAt !== null;
        const fenceIsPending = threadProjectionTerminalFencePending.has(threadId);
        const fenceSequence = threadProjectionTerminalFenceSequenceById.get(threadId) ?? -1;
        const fenceArmedAtMs = threadProjectionTerminalFenceArmedAtById.get(threadId) ?? Date.now();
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
        threadSnapshotSequenceById.set(
          threadId,
          Math.max(currentSequence, snapshot.snapshotSequence),
        );
        advanceThreadDetailResumeCursor(threadId, snapshot.snapshotSequence);
        // Resolve the entry before applying: when this snapshot is what starts the next
        // turn, the resync belongs to the turn that requested it, and the new turn must
        // still get its own.
        const catchupEntryBeforeApply = resolveThreadCatchupBackoff(threadId);
        flushQueuedDomainEventsBeforeSnapshot();
        // Apply even when the cursor did not advance. The projection is
        // authoritative and can repair a client that advanced its cursor while
        // dropping or failing to reduce one of the corresponding live events.
        const stateBeforeProjectionApply = useStore.getState();
        syncServerThreadDetailHotPath(
          snapshot.thread,
          snapshot.snapshotSequence,
          snapshot.historyRevisionSequence,
        );
        threadResumeSeedSequenceById.delete(threadId);
        reconcilePromotedDraftFromThreadDetail(snapshot.thread);
        flushThreadBuffer(threadId, snapshot.snapshotSequence);
        projectionConfirmed = true;
        catchupEntryBeforeApply.lastProjectionReconciledAt = Date.now();
        // No-op: the live stream had already delivered everything the snapshot
        // contains AND applying it changed nothing (no divergence repaired).
        // Any real work — cursor advance or a store change — resets the streak.
        noteThreadReconcileResult(
          threadId,
          snapshot.snapshotSequence <= currentSequence &&
            useStore.getState() === stateBeforeProjectionApply,
        );
        if (projectionSettlesCurrentTurn || projectionRepairsTerminalFence) {
          // Mirror terminal-event invalidation when recovery came from the
          // projection rather than the live stream.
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
        if (threadProjectionReconcileInFlight.get(threadId) === subscriptionGeneration) {
          threadProjectionReconcileInFlight.delete(threadId);
        }
        if (threadSubscriptionGenerationById.get(threadId) === subscriptionGeneration) {
          if (threadProjectionReconcilePendingById.get(threadId) === subscriptionGeneration) {
            threadProjectionReconcilePendingById.delete(threadId);
            void reconcileThreadProjection(threadId).catch(() => undefined);
          } else {
            if (projectionAttemptFailed) {
              // A failed reconcile is not evidence of a quiet healthy stream.
              // Retry it at the base cadence, while preserving backoff when the
              // snapshot was merely superseded by newer live events.
              resolveThreadCatchupBackoff(threadId).reconcileNoopStreak = 0;
            }
            // Never retire the fence on a still-running snapshot or one taken at
            // the exact session-set sequence before buffered assistant finals land.
            if (projectionConfirmed && projectionSatisfiesTerminalFence) {
              clearThreadProjectionTerminalFence(threadId);
            }
            if (
              threadProjectionTerminalFencePending.has(threadId) ||
              shouldReconcileThreadProjection(threadId) ||
              isDraftThreadAwaitingProjection(threadId)
            ) {
              nextThreadProjectionReconcileAtById.set(
                threadId,
                Date.now() + nextThreadProjectionReconcileDelayMs(threadId),
              );
            } else {
              nextThreadProjectionReconcileAtById.delete(threadId);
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
    const domainEventFlushThrottler = new Throttler(flushAfterInput, {
      wait: 100,
      leading: false,
      trailing: true,
    });

    reconcileThreadSubscriptionsRef.current = (threadIds) =>
      enqueueThreadSubscriptionReconcile(threadIds);

    // Kick off the target thread's detail subscription as soon as navigation begins,
    // overlapping snapshot IO with React rendering the chat surface instead of waiting
    // 15–35 ms for the post-commit layout effect to send subscribeThread.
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
        if (!state.threadShellById?.[candidateId] || subscribedThreadIds.has(candidateId)) {
          return;
        }
        const nextIds = resolveThreadDetailSubscriptionLeaseIds({
          visibleThreadIds: [candidateId, ...currentVisibleThreadIdsRef.current],
          retainedThreadIds: getRetainedThreadDetailIdsSnapshot(),
          serverThreadIds: new Set(state.threadIds ?? EMPTY_THREAD_IDS),
          retentionExcludedThreadIds: sidechatThreadIdSetRef.current,
        });
        void enqueueThreadSubscriptionReconcile(nextIds);
      },
    );

    const unsubShellEvent = api.orchestration.onShellEvent((item) => {
      if (item.kind === "snapshot") {
        toastManager.close("stream-overflow:shell");
        shellSnapshotReceivedGeneration = shellSubscriptionGeneration;
        const promotedDraftThreadIds = collectSubscribedDraftsInShell(item.snapshot.threads);
        shellSnapshotSequence = item.snapshot.snapshotSequence;
        syncServerShellSnapshot(item.snapshot);
        reconcilePromotedDraftsFromShellThreads(item.snapshot.threads);
        flushShellBuffer(item.snapshot.snapshotSequence);
        removeOrphanedTerminalsForCurrentState();
        reconcileMissingSubscribedThreadProjections(promotedDraftThreadIds);
        // When cold-booting onto `/`, kick off the remembered-thread route
        // transition in the same tick as shell+thread hydration so React mounts
        // Sidebar and ChatView in one commit instead of rendering `/` first.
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

      if (shellSnapshotSequence < 0) {
        appendBounded(pendingShellEvents, item, PENDING_SHELL_EVENT_BUFFER_LIMIT);
        return;
      }
      if (item.sequence <= shellSnapshotSequence) {
        return;
      }
      shellSnapshotSequence = item.sequence;
      toastManager.close("stream-overflow:shell");
      const previousSessionStatus =
        item.kind === "thread-upserted"
          ? (useStore.getState().threadSessionById?.[item.thread.id]?.status ?? null)
          : null;
      applyShellEvent(item);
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
        subscribedThreadIds.has(item.thread.id) &&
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
        subscribedThreadIds.has(item.thread.id) &&
        item.thread.session !== null
      ) {
        // A new turn needs its own terminal fence and hold clock. Do not let an
        // unresolved fence from the previous turn carry into the running one.
        clearThreadProjectionTerminalFence(item.thread.id);
      }
      if (
        item.kind === "thread-upserted" &&
        subscribedThreadIds.has(item.thread.id) &&
        !threadSnapshotSequenceById.has(item.thread.id)
      ) {
        // The draft's live stream may still be waiting on a snapshot request
        // that started before the thread projection existed. Read the now-real
        // projection directly instead of restarting that stream on every shell
        // update; repeated ready/running/meta updates can otherwise keep
        // cancelling hydration before a snapshot reaches the renderer.
        void reconcileThreadProjection(item.thread.id).catch(() => undefined);
      }
      if (
        item.kind === "thread-upserted" &&
        subscribedThreadIds.has(item.thread.id) &&
        isPendingInteractionDetailMissing(item.thread.id)
      ) {
        // A shell summary can expose an approval before its detail event reaches
        // the client (notably for orchestrator-created threads with no projected
        // session or turn yet). Fetch the authoritative detail immediately so
        // the composer does not remain an empty, unactionable conversation.
        void reconcileThreadProjection(item.thread.id, { queueIfInFlight: true }).catch(
          () => undefined,
        );
      }
      if (item.kind === "thread-upserted" && subscribedThreadIds.has(item.thread.id)) {
        void replayThreadEvents(item.thread.id, item.sequence).catch(() => undefined);
      }
    });
    const applyThreadStreamEvent = (event: OrchestrationEvent) => {
      const threadId = ThreadId.makeUnsafe(String(event.aggregateId));
      const latestThreadSequence = threadSnapshotSequenceById.get(threadId);
      if (latestThreadSequence === undefined) {
        const pendingThreadEvents =
          pendingThreadEventsById.get(threadId) ?? createPreSnapshotThreadEventBuffer();
        bufferPreSnapshotThreadEvent(pendingThreadEvents, event, PENDING_THREAD_EVENT_BUFFER_LIMIT);
        pendingThreadEventsById.set(threadId, pendingThreadEvents);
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
        if (subscribedThreadIds.has(threadId)) {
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
        // Arm after the generic post-event schedule so the fast first-reconcile
        // delay is not overwritten back to the slower cadence.
        armThreadProjectionTerminalFence(threadId, event.sequence);
      } else {
        if (event.type === "thread.session-set") {
          clearThreadProjectionTerminalFence(threadId);
        }
        nextThreadProjectionReconcileAtById.set(
          threadId,
          Date.now() + THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS,
        );
      }
    };
    const unsubThreadEvent = api.orchestration.onThreadEvent((item) => {
      if (item.kind === "snapshot") {
        const threadId = item.snapshot.thread.id;
        threadSnapshotRequestInFlight.delete(threadId);
        // The lease can drop while its refreshed snapshot is in flight. Applying it
        // then would restore detail slices that no retention entry owns, and since
        // eviction only runs from retention entries nothing would ever free them.
        if (!canApplyThreadSnapshot({ threadId, leasedThreadIds: subscribedThreadIds })) {
          threadSnapshotSequenceById.delete(threadId);
          pendingThreadEventsById.delete(threadId);
          clearThreadDetailResumeCursor(threadId);
          return;
        }
        // A slower stream snapshot can land after a projection read or live
        // events already moved the cursor past it. Applying it would roll the
        // thread back and move the cursor behind consumed events.
        if (
          !shouldApplyThreadStreamSnapshot({
            snapshotSequence: item.snapshot.snapshotSequence,
            appliedSequence: threadSnapshotSequenceById.get(threadId),
            resumeSeedSequence: threadResumeSeedSequenceById.get(threadId),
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
        // The projection can discard a tombstoned snapshot (deleted thread or
        // project) instead of applying it; committing the cursor or the stream
        // fence first would leave resume bookkeeping vouching for detail that
        // was never stored. `threadDetailSyncById` flips to "synced" only when
        // the detail was actually applied.
        if (useStore.getState().threadDetailSyncById?.[threadId] !== "synced") {
          threadSnapshotSequenceById.delete(threadId);
          pendingThreadEventsById.delete(threadId);
          clearThreadDetailResumeCursor(threadId);
          return;
        }
        threadSnapshotSequenceById.set(threadId, item.snapshot.snapshotSequence);
        threadResumeSeedSequenceById.delete(threadId);
        toastManager.close(threadOverflowToastId(threadId));
        threadSnapshotNotFoundRetryAttempted.delete(threadId);
        // Snapshots replace cached detail wholesale, so overwrite the cursor
        // even when it is lower than the previous one (server-side reset).
        setThreadDetailResumeCursor(threadId, item.snapshot.snapshotSequence);
        nextThreadProjectionReconcileAtById.set(
          threadId,
          Date.now() + THREAD_DETAIL_PROJECTION_RECONCILE_INTERVAL_MS,
        );
        reconcilePromotedDraftFromThreadDetail(item.snapshot.thread);
        flushThreadBuffer(threadId, item.snapshot.snapshotSequence);
        return;
      }

      if (item.kind === "replay") {
        // A cursor-resume gap delivered as one batch: queue every event through
        // the per-event path, then commit them in a single store update so a
        // stale cached turn does not flicker through its intermediate states.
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
            // Reset only the shell snapshot fence. Thread subscriptions and
            // their applied cursors stay on the existing connection.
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
      if (disposed || !subscribedThreadIds.has(threadId)) {
        return;
      }
      // Overflow retries preserve the last applied cursor, including exhaustion.
      // Other terminal faults still request a fresh snapshot on resubscribe.
      if (failure.code !== ORCHESTRATION_STREAM_OVERFLOW_CODE) {
        clearThreadDetailResumeCursor(threadId);
        threadSnapshotSequenceById.delete(threadId);
      }
      threadSnapshotRequestInFlight.delete(threadId);
      threadSnapshotRefreshPending.delete(threadId);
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
              if (disposed || !subscribedThreadIds.has(threadId)) return;
              void retryThreadDetailSync(threadId).catch(() => undefined);
            },
          },
        });
      }

      if (
        failure.code === "THREAD_SNAPSHOT_NOT_FOUND" &&
        !threadSnapshotNotFoundRetryAttempted.has(threadId) &&
        getThreadFromState(useStore.getState(), threadId)
      ) {
        threadSnapshotNotFoundRetryAttempted.add(threadId);
        useStore.getState().clearThreadDetailSyncFailure(threadId);
        void refreshThreadSnapshot(threadId);
      }
    });
    // Retention can evict a thread's detail slices while its stream lease is
    // still in `subscribedThreadIds`. The wiped messages never refresh on their
    // own, but an evicted background thread is about to lose its lease in the
    // reconcile this eviction triggers: restarting its stream here would fetch
    // a full snapshot only to discard it. Remember it instead, and restart the
    // stream only if the thread is opened or retained again while still leased.
    const refreshEvictedLeasesStillInUse = () => {
      for (const threadId of evictedLeasedThreadIds) {
        if (!subscribedThreadIds.has(threadId)) {
          evictedLeasedThreadIds.delete(threadId);
        } else if (isThreadDetailVisible(threadId) || isThreadDetailRetained(threadId)) {
          evictedLeasedThreadIds.delete(threadId);
          void refreshThreadSnapshot(threadId);
        }
      }
    };
    const unsubThreadDetailEviction = subscribeThreadDetailEvictions((threadId) => {
      // Retention already dropped the resume cursor when it wiped the detail;
      // here only the live-stream bookkeeping for leased threads remains.
      if (disposed || !subscribedThreadIds.has(threadId)) {
        return;
      }
      threadSnapshotSequenceById.delete(threadId);
      pendingThreadEventsById.set(threadId, createPreSnapshotThreadEventBuffer());
      evictedLeasedThreadIds.add(threadId);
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
    // Dev servers are first-class server processes; mirror their lifecycle into the
    // client store so the sidebar indicator survives reconnects and stays consistent
    // across tabs without owning any thread/terminal state.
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
      // The channel's initial snapshot may have arrived before this listener was
      // registered, so seed from the authoritative registry once the primary
      // orchestration subscriptions have been dispatched.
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
        // The first welcome of the connection the mount-time bootstrap already
        // subscribed on carries nothing new. Resubscribing would interrupt the open
        // chat's snapshot and load it twice; later welcomes still resynchronize.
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
    // onServerConfigUpdated replays the latest cached value synchronously
    // during subscribe. Skip the toast for that replay so effect re-runs
    // don't produce duplicate toasts.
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
        // Model and agent discovery can depend on auth, availability, and installed versions,
        // but not on every provider-status timestamp replay.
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
        // Another window toggled it; the local patch path already invalidates its own.
        void queryClient.invalidateQueries({ queryKey: providerDiscoveryQueryKeys.all });
      }
      // A composer pick only moves the shared new-chat defaults, which the push
      // already carries whole; refetching on each one would only add load.
      // Likewise, initial hydration (`previousSettings === undefined`) already
      // placed the authoritative server snapshot in cache via `setQueryData`.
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
      flushPendingBackgroundDomainEvents(true);
      refreshEvictedLeasesStillInUse();
    });
    let hiddenCatchupTickCount = 0;
    const THREAD_DETAIL_CATCHUP_IDLE_INTERVAL_MS = 30_000;
    let threadDetailCatchupTimer: number | null = null;
    let threadDetailCatchupSleepingIdle = false;

    const hasActiveThreadDetailCatchupWork = (): boolean => {
      for (const threadId of subscribedThreadIds) {
        if (
          shouldPollThreadDetailCatchup(threadId) ||
          threadProjectionTerminalFencePending.has(threadId) ||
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
        for (const threadId of subscribedThreadIds) {
          if (hasPendingTurnDispatch(threadId)) {
            hasUrgentPendingDispatch = true;
            break;
          }
        }
        // When the window is hidden/unfocused, throttle non-urgent catchup ticks
        // to every 5th tick (~7.5s instead of 1.5s). Agent work runs server-side
        // and Remote/iOS clients connect directly to the server.
        if (!hasUrgentPendingDispatch && hiddenCatchupTickCount % 5 !== 0) {
          return;
        }
      } else {
        hiddenCatchupTickCount = 0;
      }
      const now = Date.now();
      let availableProjectionReconcileSlots = Math.max(
        0,
        THREAD_DETAIL_PROJECTION_RECONCILE_MAX_CONCURRENCY - threadProjectionReconcileInFlight.size,
      );
      for (const threadId of subscribedThreadIds) {
        const draftThreadAwaitingProjection = isDraftThreadAwaitingProjection(threadId);
        if (shouldPollThreadDetailCatchup(threadId)) {
          if (!threadSnapshotSequenceById.has(threadId)) {
            // Missing snapshot is a repair path — never backed off.
            void reconcileThreadProjection(threadId).catch(() => undefined);
          } else if (
            // A pending dispatch is the exact lost-event failure this poll
            // repairs, so it always polls at base cadence; otherwise honor the
            // empty-replay backoff (reset on any applied event or a new turn)
            // and wait for a delivering live stream to go quiet first.
            hasPendingTurnDispatch(threadId) ||
            (now >= resolveThreadCatchupBackoff(threadId).nextReplayAt &&
              !isLiveThreadStreamDelivering(
                lastLiveThreadEventAtById.get(threadId) ?? null,
                now,
                THREAD_DETAIL_CATCHUP_INTERVAL_MS,
              ))
          ) {
            // A late replay result must not recreate backoff state for a thread
            // whose lease was dropped (cleanup deleted it) or re-leased (a new
            // generation starts fresh) while the request was in flight.
            const replaySubscriptionGeneration = threadSubscriptionGenerationById.get(threadId);
            void replayThreadEvents(threadId)
              .then((appliedEventCount) => {
                if (
                  appliedEventCount !== null &&
                  threadSubscriptionGenerationById.get(threadId) === replaySubscriptionGeneration
                ) {
                  noteThreadReplayResult(threadId, appliedEventCount);
                }
              })
              .catch(() => undefined);
          }
        }
        if (
          !threadProjectionTerminalFencePending.has(threadId) &&
          !shouldReconcileThreadProjection(threadId) &&
          !draftThreadAwaitingProjection
        ) {
          nextThreadProjectionReconcileAtById.delete(threadId);
          continue;
        }
        const nextProjectionReconcileAt = nextThreadProjectionReconcileAtById.get(threadId) ?? now;
        const catchupBackoff = resolveThreadCatchupBackoff(threadId);
        if (
          now >= nextProjectionReconcileAt &&
          !threadProjectionReconcileInFlight.has(threadId) &&
          !hasThreadProjectionRepairPending(threadId) &&
          catchupBackoff.lastProjectionReconciledAt !== null &&
          now <
            catchupBackoff.lastProjectionReconciledAt +
              THREAD_DETAIL_PROJECTION_RECONCILE_MAX_INTERVAL_MS &&
          catchupBackoff.reconcileNoopStreak < THREAD_DETAIL_PROJECTION_RECONCILE_MAX_NOOP_STREAK &&
          isThreadDetailVerifiedInSync(catchupBackoff)
        ) {
          // This turn already had one authoritative projection resync and the replay poll
          // has since proved the thread current, so re-shipping the full projection would
          // only repeat what the live stream delivered. Count it as a no-op reconcile and
          // let the cadence back off within the deadline from the last actual resync.
          // A skip must not restart that deadline; a new turn or repair bypasses it.
          noteThreadReconcileResult(threadId, true);
          nextThreadProjectionReconcileAtById.set(
            threadId,
            Math.min(
              now + nextThreadProjectionReconcileDelayMs(threadId),
              catchupBackoff.lastProjectionReconciledAt +
                THREAD_DETAIL_PROJECTION_RECONCILE_MAX_INTERVAL_MS,
            ),
          );
          continue;
        }
        if (
          availableProjectionReconcileSlots > 0 &&
          !threadProjectionReconcileInFlight.has(threadId) &&
          now >= nextProjectionReconcileAt
        ) {
          availableProjectionReconcileSlots -= 1;
          void reconcileThreadProjection(threadId).catch(() => undefined);
        }
      }
    };
    scheduleThreadDetailCatchupTick();

    return () => {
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
      threadProjectionReconcileInFlight.clear();
      threadProjectionTerminalFencePending.clear();
      threadProjectionTerminalFenceSequenceById.clear();
      threadProjectionTerminalFenceArmedAtById.clear();
      threadSubscriptionGenerationById.clear();
      nextThreadProjectionReconcileAtById.clear();
      threadCatchupBackoffById.clear();
      lastLiveThreadEventAtById.clear();
      evictedLeasedThreadIds.clear();
      domainEventFlushThrottler.cancel();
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
      // Same shape as reconnect: every lease drops at once, and a remount re-leases
      // only the visible threads. Keeping those avoids blanking the open chat, and
      // anything recently viewed is owned by retention, which evicts it on schedule.
      releaseOrphanedThreadDetail({
        releasedThreadIds: [...subscribedThreadIds],
        keptThreadIds: new Set(visibleThreadIdsRef.current),
      });
      void Promise.all(
        [...subscribedThreadIds].map((threadId) =>
          api.orchestration.unsubscribeThread({ threadId }).catch(() => undefined),
        ),
      );
      unsubShellEvent();
      unsubThreadEvent();
      unsubRouterBeforeLoad();
      unsubThreadStreamFailure();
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

function selectNeedsDesktopProjectRecovery(state: AppState): boolean {
  if (!state.threadsHydrated) return false;
  if (state.projects.length === 0) return true;
  const projectIds = new Set<string>();
  for (let i = 0; i < state.projects.length; i += 1) {
    projectIds.add(state.projects[i]!.id);
  }
  const threadIds = state.threadIds ?? [];
  const threadShellById = state.threadShellById;
  if (!threadShellById) return false;
  for (let i = 0; i < threadIds.length; i += 1) {
    const shell = threadShellById[threadIds[i]!];
    if (shell && !projectIds.has(shell.projectId)) {
      return true;
    }
  }
  return false;
}

function DesktopProjectBootstrap() {
  const syncServerReadModel = useStore((store) => store.syncServerReadModel);
  const needsRecovery = useStore(selectNeedsDesktopProjectRecovery);
  // Project inventory and thread membership can unblock a previously failed
  // recovery without changing the missing-project predicate or rerunning for deltas.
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

    // Shell subscriptions should normally hydrate the sidebar. If project rows
    // are missing while live threads exist, repair before accepting the snapshot.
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

  // Desktop hydration normally runs through EventRouter project + orchestration sync.
  return null;
}
