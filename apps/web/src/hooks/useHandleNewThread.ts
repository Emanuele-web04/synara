import { type ProjectId, type ProviderInstanceId, ThreadId } from "@synara/contracts";
import { getDefaultModel } from "@synara/shared/model";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  getProviderInstanceOptions,
  newChatDefaultForProvider,
  newChatDefaultInstanceIdFor,
  resolveSelectableProviderInstanceId,
  useAppSettings,
} from "../appSettings";
import { prefetchModelsForNewThread } from "../lib/providerModelPrefetch";
import { hasActiveComposerSend } from "../lib/composerSendOwnership";
import { useProviderStatusesForLocalConfig } from "../hooks/useProviderStatusesForLocalConfig";
import { useNewChatDefault } from "./useNewChatDefault";
import {
  hasReconciledServerProviderStatuses,
  serverConfigQueryOptions,
} from "../lib/serverReactQuery";
import {
  type ComposerThreadDraftState,
  type DraftThreadState,
  resolveNewThreadRuntimeMode,
  resolvePreferredComposerModelSelection,
  useComposerDraftStore,
} from "../composerDraftStore";
import {
  applyGroupWorkerRoutingDefaults,
  isGroupContainerThreadCandidate,
  resolveGroupContainerThreadDefaults,
} from "../lib/groupWorkerRouting";
import {
  findProviderStatus,
  findUsableProviderStatus,
  isProviderUsable,
  providerStatusInstanceKey,
  resolveAvailableProviderPreference,
} from "../lib/providerAvailability";
import {
  buildDraftThreadContextPatch,
  createActiveDraftThreadSnapshot,
  createActiveThreadSnapshot,
  createFreshDraftThreadSeed,
  resolveTerminalThreadCreationState,
  resolveThreadBootstrapPlan,
  type NewThreadOptions,
} from "../lib/threadBootstrap";
import { promoteThreadCreate } from "../lib/threadCreatePromotion";
import {
  draftNavigationSlotKey,
  runDraftNavigationOnce,
  stageDraftNavigation,
} from "../lib/stagedDraftNavigation";
import { newCommandId, newThreadId } from "../lib/utils";
import { readNativeApi } from "../nativeApi";
import { useFocusedChatContext } from "../focusedChatContext";
import { useStore } from "../store";
import { useProjectEnvironmentStore } from "../projectEnvironmentStore";
import { useTemporaryThreadStore } from "../temporaryThreadStore";
import { useTerminalStateStore } from "../terminalStateStore";
import { useTranslation } from "~/i18n";

export interface NewThreadNavigationOptions {
  signal?: AbortSignal;
  deferNavigation?: boolean;
  /**
   * With `deferNavigation`, a fresh draft that leaves the project's draft slot alone, so a
   * surface can hold several drafts of one project (Synara Infinity's panes). Without it the
   * new draft takes the slot and the previous one is dropped once nothing else maps it.
   */
  standalone?: boolean;
  /**
   * Search params applied when the hook navigates to the created thread.
   * Lets callers keep view-level state (e.g. the editor workspace view)
   * across the route change; default navigation clears all search params.
   */
  search?: (previous: Record<string, unknown>) => Record<string, unknown>;
}

// A draft still present is newer than the snapshot (typed, sent or re-selected during navigation) and must win.
const restoreComposerDraft = (threadId: ThreadId, draftState: ComposerThreadDraftState | null) => {
  if (!draftState) {
    return;
  }
  useComposerDraftStore.setState((state) => {
    if (state.draftsByThreadId[threadId] !== undefined) {
      return state;
    }
    return {
      draftsByThreadId: {
        ...state.draftsByThreadId,
        [threadId]: draftState,
      },
    };
  });
};

export function useHandleNewThread() {
  const { t } = useTranslation();

  const projects = useStore((store) => store.projects);
  const { settings, serverSettings } = useAppSettings();
  const providerInstances = useMemo(() => getProviderInstanceOptions(settings), [settings]);
  const newChatDefault = useNewChatDefault(settings);
  const resolveProviderForInstanceId = (instanceId: ProviderInstanceId) =>
    providerInstances.find((instance) => instance.instanceId === instanceId)?.provider ?? null;
  const queryClient = useQueryClient();
  const serverConfigQuery = useQuery(serverConfigQueryOptions());
  const serverCwd = serverConfigQuery.data?.cwd ?? null;
  const providerStatuses = useProviderStatusesForLocalConfig();
  const providerStatusesReconciled = hasReconciledServerProviderStatuses(queryClient);
  const navigate = useNavigate();
  const router = useRouter();
  const { activeDraftThread, activeProjectId, activeThread, focusedThreadId, routeThreadId } =
    useFocusedChatContext();
  const openChatThreadPage = useTerminalStateStore((store) => store.openChatThreadPage);
  const openTerminalThreadPage = useTerminalStateStore((store) => store.openTerminalThreadPage);
  const clearTerminalState = useTerminalStateStore((store) => store.clearTerminalState);
  const markTemporaryThread = useTemporaryThreadStore((store) => store.markTemporaryThread);
  const clearTemporaryThread = useTemporaryThreadStore((store) => store.clearTemporaryThread);

  const handleNewThread = (
    projectId: ProjectId,
    options?: NewThreadOptions,
    navigation?: NewThreadNavigationOptions,
  ): Promise<ThreadId | null> => {
    // Targets are not authoritative until hydration completes; read the store at call time so a stale UI callback cannot mint a draft.
    if (navigation?.signal?.aborted || !useStore.getState().threadsHydrated) {
      return Promise.resolve(null);
    }

    const entryPoint = options?.entryPoint ?? "chat";
    const defaultEnvMode =
      (entryPoint === "chat"
        ? useProjectEnvironmentStore.getState().envModeByProjectId[projectId]
        : undefined) ?? settings.defaultThreadEnvMode;
    if (entryPoint === "chat") {
      const draftStore = useComposerDraftStore.getState();
      const draftThread = draftStore.getDraftThreadByProjectId(projectId, "chat");
      const draftComposer = draftThread
        ? (draftStore.draftsByThreadId[draftThread.threadId] ?? null)
        : null;
      const project = useStore.getState().projects.find((candidate) => candidate.id === projectId);

      prefetchModelsForNewThread(queryClient, {
        settings,
        newChatDefault,
        serverSettings: serverSettings ?? null,
        hiddenProviders: settings.hiddenProviders,
        providerOverride: options?.provider ?? null,
        draftActiveProvider: draftComposer?.activeProvider ?? null,
        stickyActiveProvider: draftStore.stickyActiveProvider,
        projectDefaultProvider: project?.defaultModelSelection?.provider ?? null,
        projectCwd: project?.cwd ?? null,
        draftWorktreePath: draftThread?.worktreePath ?? null,
        worktreePath: options?.worktreePath ?? null,
        hasExplicitWorktreePath: options?.worktreePath !== undefined,
        fresh: options?.fresh === true,
        envMode: options?.envMode ?? draftThread?.envMode ?? defaultEnvMode,
        serverCwd,
        providerStatuses,
        statusesReconciled: providerStatusesReconciled,
        providerOrder: settings.providerOrder,
        includeDroid: true,
      });
    }
    const wantsTemporaryThread = options?.temporary === true;
    const applyProviderOverride = (threadId: ThreadId) => {
      if (!options?.provider) {
        return;
      }
      const defaultModel = getDefaultModel(options.provider);
      if (!defaultModel) {
        return;
      }
      setModelSelection(threadId, {
        provider: options.provider,
        instanceId: resolveSelectableProviderInstanceId(settings, options.provider),
        model: defaultModel,
      });
    };
    const activateThreadEntryPoint = (threadId: ThreadId) => {
      if (entryPoint === "terminal") {
        openTerminalThreadPage(threadId, { terminalOnly: true });
        return;
      }
      openChatThreadPage(threadId);
    };
    const {
      getDraftThread,
      getDraftThreadByProjectId,
      applyStickyState,
      clearDraftThread,
      registerDraftThread,
      setDraftThreadContext,
      setProjectDraftThreadId,
      setModelSelection,
    } = useComposerDraftStore.getState();
    const shouldForceFreshThread = options?.fresh === true;

    const storedDraftThreadCandidate = getDraftThreadByProjectId(projectId, entryPoint);
    const latestActiveDraftThreadCandidate: DraftThreadState | null = focusedThreadId
      ? getDraftThread(focusedThreadId)
      : null;
    const storedDraftThread =
      !shouldForceFreshThread &&
      !wantsTemporaryThread &&
      !(storedDraftThreadCandidate && hasActiveComposerSend(storedDraftThreadCandidate.threadId)) &&
      storedDraftThreadCandidate?.isTemporary !== true
        ? storedDraftThreadCandidate
        : null;
    const latestActiveDraftThread: DraftThreadState | null =
      !shouldForceFreshThread &&
      !wantsTemporaryThread &&
      !(focusedThreadId && hasActiveComposerSend(focusedThreadId)) &&
      latestActiveDraftThreadCandidate?.isTemporary !== true
        ? latestActiveDraftThreadCandidate
        : null;
    const bootstrapPlan = resolveThreadBootstrapPlan({
      storedDraftThread,
      latestActiveDraftThread,
      entryPoint,
      projectId,
      routeThreadId: focusedThreadId,
    });
    const projectDefaultModelSelection =
      useStore.getState().projects.find((project) => project.id === projectId)
        ?.defaultModelSelection ?? null;
    const applyUsableStickyState = (threadId: ThreadId) => {
      applyStickyState(threadId);
      if (options?.provider || !hasReconciledServerProviderStatuses(queryClient)) {
        return;
      }

      const draft = useComposerDraftStore.getState().draftsByThreadId[threadId] ?? null;
      const stickyProviderInstanceId = draft?.activeProvider ?? null;
      const stickyProvider = stickyProviderInstanceId
        ? resolveProviderForInstanceId(stickyProviderInstanceId)
        : null;
      if (
        !stickyProvider ||
        isProviderUsable(
          findProviderStatus(providerStatuses, stickyProvider, stickyProviderInstanceId),
        )
      ) {
        return;
      }

      const fallbackProvider = resolveAvailableProviderPreference({
        preferredProvider: projectDefaultModelSelection?.provider ?? newChatDefault.defaultProvider,
        statuses: providerStatuses,
        providerOrder: settings.providerOrder,
        hiddenProviders: settings.hiddenProviders,
      });
      const fallbackInstanceId = resolveSelectableProviderInstanceId(
        settings,
        fallbackProvider,
        projectDefaultModelSelection?.provider === fallbackProvider
          ? projectDefaultModelSelection.instanceId
          : newChatDefaultInstanceIdFor(
              newChatDefault,
              fallbackProvider,
              projectDefaultModelSelection?.provider,
            ),
      );
      const fallbackStatus = findUsableProviderStatus(
        providerStatuses,
        fallbackProvider,
        fallbackInstanceId,
        providerInstances,
      );
      if (!fallbackStatus) return;

      setModelSelection(
        threadId,
        resolvePreferredComposerModelSelection({
          draft: draft
            ? {
                modelSelectionByProvider: draft.modelSelectionByProvider,
                activeProvider: providerStatusInstanceKey(fallbackStatus),
              }
            : null,
          threadModelSelection: null,
          projectModelSelection: projectDefaultModelSelection,
          newChatDefault: newChatDefaultForProvider(fallbackProvider),
          resolveProviderForInstanceId,
        }),
      );
    };
    const activeThreadSnapshot = createActiveThreadSnapshot(activeThread, projectId);
    const activeDraftThreadSnapshot = createActiveDraftThreadSnapshot(activeDraftThread, projectId);
    const resolveCreationState = (
      targetThreadId: ThreadId,
      draftThread: DraftThreadState | null,
      creationOptions: NewThreadOptions | undefined,
    ) =>
      resolveTerminalThreadCreationState({
        activeDraftThread: activeDraftThreadSnapshot,
        activeThread: activeThreadSnapshot,
        newChatDefault: options?.provider
          ? newChatDefaultForProvider(options.provider)
          : newChatDefault,
        draftComposerState:
          useComposerDraftStore.getState().draftsByThreadId[targetThreadId] ?? null,
        draftThread,
        options: creationOptions,
        projectDefaultModelSelection,
        projectId,
        resolveProviderForInstanceId,
      });
    const createTerminalThread = async (
      threadId: ThreadId,
      creationState: ReturnType<typeof resolveCreationState>,
    ): Promise<void> => {
      const api = readNativeApi();
      if (!api) {
        return;
      }
      await promoteThreadCreate(
        {
          type: "thread.create",
          commandId: newCommandId(),
          threadId,
          projectId,
          title: t("chat:workspace_newTerminalButton"),
          modelSelection: creationState.modelSelection,
          runtimeMode: creationState.runtimeMode,
          interactionMode: creationState.interactionMode,
          envMode: creationState.envMode,
          branch: creationState.branch,
          worktreePath: creationState.worktreePath,
          workingDirectory: creationState.workingDirectory,
          lastKnownPr: creationState.lastKnownPr,
          createdAt: new Date().toISOString(),
        },
        api,
      );
    };
    if (bootstrapPlan.kind === "stored") {
      return (async (): Promise<ThreadId> => {
        if (wantsTemporaryThread) {
          markTemporaryThread(bootstrapPlan.threadId);
        }
        const preservedComposerDraft =
          useComposerDraftStore.getState().draftsByThreadId[bootstrapPlan.threadId] ?? null;
        let resolvedStoredDraftThread: DraftThreadState | null = bootstrapPlan.draftThread;
        const shouldPreserveStoredTerminalContext =
          entryPoint === "terminal" && bootstrapPlan.draftThread.entryPoint === "terminal";
        const draftContextPatch = shouldPreserveStoredTerminalContext
          ? null
          : buildDraftThreadContextPatch(entryPoint, options);
        const creationOptions = shouldPreserveStoredTerminalContext ? undefined : options;
        if (draftContextPatch) {
          setDraftThreadContext(bootstrapPlan.threadId, draftContextPatch);
          resolvedStoredDraftThread = getDraftThread(bootstrapPlan.threadId);
        }
        applyProviderOverride(bootstrapPlan.threadId);
        setProjectDraftThreadId(projectId, bootstrapPlan.threadId, { entryPoint });
        restoreComposerDraft(bootstrapPlan.threadId, preservedComposerDraft);
        activateThreadEntryPoint(bootstrapPlan.threadId);
        if (focusedThreadId === bootstrapPlan.threadId) {
          if (entryPoint === "terminal") {
            await createTerminalThread(
              bootstrapPlan.threadId,
              resolveCreationState(
                bootstrapPlan.threadId,
                resolvedStoredDraftThread,
                creationOptions,
              ),
            );
          }
          return bootstrapPlan.threadId;
        }
        if (!navigation?.deferNavigation) {
          await navigate({
            to: "/$threadId",
            params: { threadId: bootstrapPlan.threadId },
            ...(navigation?.search ? { search: navigation.search } : {}),
          });
        }
        restoreComposerDraft(bootstrapPlan.threadId, preservedComposerDraft);
        if (entryPoint === "terminal") {
          await createTerminalThread(
            bootstrapPlan.threadId,
            resolveCreationState(
              bootstrapPlan.threadId,
              resolvedStoredDraftThread,
              creationOptions,
            ),
          );
        }
        return bootstrapPlan.threadId;
      })();
    }

    if (bootstrapPlan.kind === "route") {
      return (async (): Promise<ThreadId> => {
        if (wantsTemporaryThread) {
          markTemporaryThread(bootstrapPlan.threadId);
        }
        const preservedComposerDraft =
          useComposerDraftStore.getState().draftsByThreadId[bootstrapPlan.threadId] ?? null;
        let resolvedActiveDraftThread: DraftThreadState | null = bootstrapPlan.draftThread;
        const draftContextPatch = buildDraftThreadContextPatch(entryPoint, options);
        if (draftContextPatch) {
          setDraftThreadContext(bootstrapPlan.threadId, draftContextPatch);
          resolvedActiveDraftThread = getDraftThread(bootstrapPlan.threadId);
        }
        applyProviderOverride(bootstrapPlan.threadId);
        setProjectDraftThreadId(projectId, bootstrapPlan.threadId, { entryPoint });
        restoreComposerDraft(bootstrapPlan.threadId, preservedComposerDraft);
        activateThreadEntryPoint(bootstrapPlan.threadId);
        if (entryPoint === "terminal") {
          await createTerminalThread(
            bootstrapPlan.threadId,
            resolveCreationState(bootstrapPlan.threadId, resolvedActiveDraftThread, options),
          );
        }
        return bootstrapPlan.threadId;
      })();
    }

    return runDraftNavigationOnce(draftNavigationSlotKey(projectId, entryPoint), async (signal) => {
      const navigationSignal = navigation?.signal
        ? AbortSignal.any([signal, navigation.signal])
        : signal;
      const threadId = newThreadId();
      if (wantsTemporaryThread) {
        markTemporaryThread(threadId);
      }
      const createdAt = new Date().toISOString();
      const draftSeed = createFreshDraftThreadSeed({
        createdAt,
        entryPoint,
        options,
        defaultEnvMode,
        defaultRuntimeMode: resolveNewThreadRuntimeMode(),
      });
      const containerDefaults = isGroupContainerThreadCandidate({
        projectId,
        entryPoint,
      })
        ? await resolveGroupContainerThreadDefaults({
            projectId,
            entryPoint,
          })
        : null;
      const committed = await stageDraftNavigation({
        signal: navigationSignal,
        // Keep the previous routed draft alive while the destination loads; replacing the primary slot earlier makes the route guard redirect to Home.
        stage: () => {
          registerDraftThread(threadId, { projectId, ...draftSeed });
          activateThreadEntryPoint(threadId);
          applyUsableStickyState(threadId);
          if (containerDefaults) {
            applyGroupWorkerRoutingDefaults({
              threadId,
              defaults: containerDefaults,
              providerStatuses: providerStatusesReconciled ? providerStatuses : [],
            });
          }
          applyProviderOverride(threadId);
        },
        navigate: () =>
          navigation?.deferNavigation
            ? Promise.resolve()
            : navigate({
                to: "/$threadId",
                params: { threadId },
                ...(navigation?.search ? { search: navigation.search } : {}),
              }),
        // TanStack resolves an older navigate() promise when a newer navigation supersedes it, so verify the committed route first.
        isDestinationActive: () =>
          navigation?.deferNavigation === true || router.state.location.pathname === `/${threadId}`,
        finalize: () => {
          if (navigation?.deferNavigation && navigation.standalone) return;
          setProjectDraftThreadId(projectId, threadId, draftSeed);
        },
        rollback: () => {
          clearDraftThread(threadId);
          clearTerminalState(threadId);
          if (wantsTemporaryThread) {
            clearTemporaryThread(threadId);
          }
        },
      });
      if (!committed) {
        return null;
      }
      if (entryPoint === "terminal") {
        await createTerminalThread(
          threadId,
          resolveCreationState(threadId, getDraftThread(threadId), options),
        );
      }
      return threadId;
    });
  };

  return {
    activeDraftThread,
    activeProjectId,
    activeThread,
    activeContextThreadId: focusedThreadId,
    handleNewThread,
    projects,
    routeThreadId,
  };
}
