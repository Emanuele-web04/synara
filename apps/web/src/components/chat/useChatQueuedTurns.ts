import { ThreadId } from "@synara/contracts";
import { isProviderDeliveryBlockDetail } from "@synara/shared/providerDeliveryBlock";
import type { RefObject } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { collapseExpandedComposerCursor, detectComposerTrigger } from "../../composer-logic";
import { resolveComputerControlMode } from "../../computerControlMode";
import {
  type QueuedComposerTurn,
  queuedComposerTurnHasPendingImages,
  useComposerDraftStore,
} from "../../composerDraftStore";
import {
  cloneComposerImageAttachment,
  SAVED_COMPOSER_IMAGE_RESTORE_ERROR,
} from "../../lib/composerSend";
import {
  armQueuedComposerSteerGate,
  canResumeClosedQueuedComposerSession,
  claimQueuedComposerAutoDispatch,
  clearQueuedComposerAutoDispatchRetry,
  clearQueuedComposerSteerGate,
  getQueuedComposerAutoDispatchRetryDelay,
  getQueuedComposerSteerGate,
  isQueuedComposerAwaitingTurnStart,
  recordQueuedComposerAutoDispatchFailure,
  releaseQueuedComposerAutoDispatch,
  runLockedQueuedComposerAutoDispatch,
  tryBeginQueuedComposerAutoDispatch,
} from "../../lib/queuedComposerDrain";
import { deriveQueuedComposerPause } from "../../lib/queuedComposerPause";
import { derivePhase } from "../../session-logic";
import { useStore } from "../../store";
import { getThreadFromState } from "../../threadDerivation";
import { type ChatMessage, type Thread } from "../../types";
import { addWsTransportStateListener, readLatestWsTransportState } from "../../wsTransportEvents";
import {
  resolveQueuedComposerAutoDispatchHold,
  resolveQueuedSteerGateTransition,
  retargetQueuedTurnToThreadProvider,
  type QueuedSteerGate,
} from "../ChatView.logic";
import { toastManager } from "../ui/toast";
import { useChatComposerDraft } from "./useChatComposerDraft";
import type { useChatLocalDispatch } from "./useChatLocalDispatch";
import { useChatPendingInteractions } from "./useChatPendingInteractions";
import { useComposerReferences } from "./useComposerReferences";
import type { LateComposerSendHandlers } from "./chatSendTypes";
const EMPTY_MESSAGES: ChatMessage[] = [];
interface ChatQueuedTurnsInput {
  threadId: ThreadId;
  queuedComposerTurns: ReturnType<typeof useChatComposerDraft>["queuedComposerTurns"];
  activeThread: Thread | undefined;
  promptRef: ReturnType<typeof useChatComposerDraft>["promptRef"];
  clearComposerDraftContent: ReturnType<typeof useChatComposerDraft>["clearComposerDraftContent"];
  setComposerDraftPrompt: ReturnType<typeof useChatComposerDraft>["setComposerDraftPrompt"];
  setDraftThreadContext: ReturnType<typeof useChatComposerDraft>["setDraftThreadContext"];
  addComposerImagesToDraft: ReturnType<typeof useChatComposerDraft>["addComposerImagesToDraft"];
  addComposerFilesToDraft: ReturnType<typeof useChatComposerDraft>["addComposerFilesToDraft"];
  addComposerAssistantSelectionToDraft: ReturnType<
    typeof useChatComposerDraft
  >["addComposerAssistantSelectionToDraft"];
  addComposerDraftBrowserAnnotations: ReturnType<
    typeof useChatComposerDraft
  >["addComposerDraftBrowserAnnotations"];
  addComposerFileCommentToDraft: ReturnType<
    typeof useChatComposerDraft
  >["addComposerFileCommentToDraft"];
  addComposerTerminalContextsToDraft: ReturnType<
    typeof useChatComposerDraft
  >["addComposerTerminalContextsToDraft"];
  addComposerPastedTextsToDraft: ReturnType<
    typeof useChatComposerDraft
  >["addComposerPastedTextsToDraft"];
  addComposerPullRequestContextsToDraft: ReturnType<
    typeof useChatComposerDraft
  >["addComposerPullRequestContextsToDraft"];
  updateSelectedComposerSkills: ReturnType<
    typeof useComposerReferences
  >["updateSelectedComposerSkills"];
  updateSelectedComposerMentions: ReturnType<
    typeof useComposerReferences
  >["updateSelectedComposerMentions"];
  setRestoredQueuedSourceProposedPlan: ReturnType<
    typeof useChatComposerDraft
  >["setRestoredQueuedSourceProposedPlan"];
  setComposerDraftModelSelection: ReturnType<
    typeof useChatComposerDraft
  >["setComposerDraftModelSelection"];
  setComposerDraftRuntimeMode: ReturnType<
    typeof useChatComposerDraft
  >["setComposerDraftRuntimeMode"];
  setComposerDraftInteractionMode: ReturnType<
    typeof useChatComposerDraft
  >["setComposerDraftInteractionMode"];
  setComposerDraftComputerControlMode: ReturnType<
    typeof useChatComposerDraft
  >["setComposerDraftComputerControlMode"];
  setComposerDraftComputerControl: ReturnType<
    typeof useChatComposerDraft
  >["setComposerDraftComputerControl"];
  setComposerCursor: ReturnType<typeof useChatComposerDraft>["setComposerCursor"];
  setComposerTrigger: ReturnType<typeof useChatComposerDraft>["setComposerTrigger"];
  scheduleComposerFocus: () => void;
  removeQueuedComposerTurnFromDraft: ReturnType<
    typeof useChatComposerDraft
  >["removeQueuedComposerTurnFromDraft"];
  lateComposerSendHandlersRef: RefObject<LateComposerSendHandlers | null>;
  insertQueuedComposerTurn: ReturnType<typeof useChatComposerDraft>["insertQueuedComposerTurn"];
  phase: ReturnType<typeof derivePhase>;
  localDispatch: ReturnType<typeof useChatLocalDispatch>["localDispatch"];
  isLocalDraftThread: boolean;
  activeLatestTurn: Thread["latestTurn"];
  isConnecting: boolean;
  activePendingApproval: ReturnType<typeof useChatPendingInteractions>["activePendingApproval"];
  hasPendingCacheReview?: boolean;
  activePendingProgress: ReturnType<typeof useChatPendingInteractions>["activePendingProgress"];
  pendingUserInputs: ReturnType<typeof useChatPendingInteractions>["pendingUserInputs"];
  sendInFlightRef: RefObject<boolean>;
  sendPreflightInFlightRef: RefObject<boolean>;
}

export function useChatQueuedTurns({
  threadId,
  queuedComposerTurns,
  activeThread,
  promptRef,
  clearComposerDraftContent,
  setComposerDraftPrompt,
  setDraftThreadContext,
  addComposerImagesToDraft,
  addComposerFilesToDraft,
  addComposerAssistantSelectionToDraft,
  addComposerDraftBrowserAnnotations,
  addComposerFileCommentToDraft,
  addComposerTerminalContextsToDraft,
  addComposerPastedTextsToDraft,
  addComposerPullRequestContextsToDraft,
  updateSelectedComposerSkills,
  updateSelectedComposerMentions,
  setRestoredQueuedSourceProposedPlan,
  setComposerDraftModelSelection,
  setComposerDraftRuntimeMode,
  setComposerDraftInteractionMode,
  setComposerDraftComputerControlMode,
  setComposerCursor,
  setComposerTrigger,
  scheduleComposerFocus,
  removeQueuedComposerTurnFromDraft,
  lateComposerSendHandlersRef,
  phase,
  localDispatch,
  isLocalDraftThread,
  activeLatestTurn,
  isConnecting,
  activePendingApproval,
  hasPendingCacheReview: hasPendingCacheReviewInput,
  activePendingProgress,
  pendingUserInputs,
  sendInFlightRef,
  sendPreflightInFlightRef,
}: ChatQueuedTurnsInput) {
  const hasPendingCacheReview =
    hasPendingCacheReviewInput === true || activeThread?.claudeCacheReview != null;
  const queueResumedTurnId = useComposerDraftStore(
    (store) => store.draftsByThreadId[threadId]?.queueResumedTurnId ?? null,
  );
  const queueStoppedTurnId = useComposerDraftStore(
    (store) => store.draftsByThreadId[threadId]?.queueStoppedTurnId ?? null,
  );
  // A stop, failure, or usage limit pauses the queue until Resume or a new turn ends normally.
  const queuePause = useMemo(
    () =>
      deriveQueuedComposerPause({
        latestTurn: activeLatestTurn,
        usageLimitRecovery: activeThread?.usageLimitRecovery,
        activities: activeThread?.activities ?? [],
        threadError: activeThread?.error,
        queuedTurnCount: queuedComposerTurns.length,
        stoppedTurnId: queueStoppedTurnId,
        resumedTurnId: queueResumedTurnId,
      }),
    [
      activeLatestTurn,
      activeThread?.activities,
      activeThread?.usageLimitRecovery,
      activeThread?.error,
      queueResumedTurnId,
      queueStoppedTurnId,
      queuedComposerTurns.length,
    ],
  );
  const queuedComposerTurnsRef = useRef<QueuedComposerTurn[]>([]);

  const autoDispatchingQueuedTurnRef = useRef(false);

  // Holds queued-composer auto-dispatch through a non-natively-steerable
  // provider steer's interrupt→re-dispatch gap; see
  // resolveQueuedSteerGateTransition. Seed from the shared map so a remount
  // during the interrupt gap still sees the gate the watcher has been holding.

  const [queuedSteerGate, setQueuedSteerGate] = useState<QueuedSteerGate | null>(() =>
    getQueuedComposerSteerGate(threadId),
  );
  // Bumped to re-evaluate auto-dispatch when only non-reactive guards (refs)
  // blocked it; nothing else re-triggers the effect once they reset.
  const [queuedAutoDispatchTick, setQueuedAutoDispatchTick] = useState(0);
  const [transportState, setTransportState] = useState(readLatestWsTransportState);

  useEffect(() => addWsTransportStateListener(setTransportState, { replayCurrent: true }), []);

  useEffect(() => {
    queuedComposerTurnsRef.current = queuedComposerTurns;
  }, [queuedComposerTurnsRef, queuedComposerTurns]);

  useEffect(() => {
    autoDispatchingQueuedTurnRef.current = false;
  }, [autoDispatchingQueuedTurnRef, threadId]);

  useLayoutEffect(() => {
    claimQueuedComposerAutoDispatch(threadId);
    setQueuedSteerGate(getQueuedComposerSteerGate(threadId));
    return () => {
      releaseQueuedComposerAutoDispatch(threadId);
    };
  }, [setQueuedSteerGate, threadId]);

  const restoreQueuedTurnToComposer = useCallback(
    (queued: QueuedComposerTurn) => {
      if (!activeThread) {
        return;
      }
      const queuedTurn = retargetQueuedTurnToThreadProvider(queued, activeThread);
      const nextPrompt = queuedTurn.kind === "chat" ? queuedTurn.prompt : queuedTurn.text;
      const restoredImages =
        queuedTurn.kind === "chat" ? queuedTurn.images.map(cloneComposerImageAttachment) : [];
      const restoredFiles = queuedTurn.kind === "chat" ? queuedTurn.files : [];
      const restoredAssistantSelections =
        queuedTurn.kind === "chat" ? queuedTurn.assistantSelections : [];
      const restoredBrowserAnnotations =
        queuedTurn.kind === "chat" ? queuedTurn.browserAnnotations : [];
      const restoredFileComments = queuedTurn.kind === "chat" ? queuedTurn.fileComments : [];
      promptRef.current = nextPrompt;
      clearComposerDraftContent(activeThread.id);
      setComposerDraftPrompt(activeThread.id, nextPrompt);
      // Editing a queued turn should recreate the same draft state the user queued.
      setDraftThreadContext(activeThread.id, {
        runtimeMode: queuedTurn.runtimeMode,
        interactionMode: queuedTurn.interactionMode,
        ...(queuedTurn.kind === "chat" ? { envMode: queuedTurn.envMode } : {}),
      });
      if (queuedTurn.kind === "chat") {
        if (restoredImages.length > 0) {
          addComposerImagesToDraft(restoredImages);
        }
        if (restoredFiles.length > 0) {
          addComposerFilesToDraft(restoredFiles);
        }
        for (const selection of restoredAssistantSelections) {
          addComposerAssistantSelectionToDraft(selection);
        }
        if (restoredBrowserAnnotations.length > 0) {
          addComposerDraftBrowserAnnotations(activeThread.id, restoredBrowserAnnotations);
        }
        for (const comment of restoredFileComments) {
          addComposerFileCommentToDraft(comment);
        }
        if (queuedTurn.terminalContexts.length > 0) {
          addComposerTerminalContextsToDraft(queuedTurn.terminalContexts);
        }
        if (queuedTurn.pastedTexts.length > 0) {
          addComposerPastedTextsToDraft(queuedTurn.pastedTexts);
        }
        addComposerPullRequestContextsToDraft(queuedTurn.pullRequestContexts);
        updateSelectedComposerSkills(queuedTurn.skills);
        updateSelectedComposerMentions(queuedTurn.mentions);
      } else {
        updateSelectedComposerSkills([]);
        updateSelectedComposerMentions([]);
      }
      setRestoredQueuedSourceProposedPlan(
        activeThread.id,
        queuedTurn.kind === "chat" && queuedTurn.sourceProposedPlan
          ? {
              threadId: activeThread.id,
              restoredPrompt: nextPrompt,
              sourceProposedPlan: queuedTurn.sourceProposedPlan,
            }
          : null,
      );
      setComposerDraftModelSelection(activeThread.id, queuedTurn.modelSelection);
      setComposerDraftRuntimeMode(activeThread.id, queuedTurn.runtimeMode);
      setComposerDraftInteractionMode(activeThread.id, queuedTurn.interactionMode);
      // Restore the frozen switch plus its revocation generation.
      const restoredComputerMode = resolveComputerControlMode(
        queuedTurn.computerControlMode,
        queuedTurn.enableComputerControl,
      );
      setComposerDraftComputerControlMode(activeThread.id, restoredComputerMode, {
        generation: queuedTurn.computerControlGeneration ?? 0,
      });
      setComposerCursor(collapseExpandedComposerCursor(nextPrompt, nextPrompt.length));
      setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
      scheduleComposerFocus();
    },
    [
      promptRef,
      setComposerCursor,
      setComposerTrigger,
      activeThread,
      addComposerAssistantSelectionToDraft,
      addComposerDraftBrowserAnnotations,
      addComposerFileCommentToDraft,
      addComposerFilesToDraft,
      addComposerImagesToDraft,
      addComposerTerminalContextsToDraft,
      addComposerPastedTextsToDraft,
      addComposerPullRequestContextsToDraft,
      clearComposerDraftContent,
      scheduleComposerFocus,
      setDraftThreadContext,
      setRestoredQueuedSourceProposedPlan,
      setComposerDraftInteractionMode,
      setComposerDraftComputerControlMode,
      setComposerDraftModelSelection,
      setComposerDraftPrompt,
      setComposerDraftRuntimeMode,
      updateSelectedComposerMentions,
      updateSelectedComposerSkills,
    ],
  );

  const removeQueuedComposerTurn = useCallback(
    (queuedTurnId: string) => {
      removeQueuedComposerTurnFromDraft(threadId, queuedTurnId);
    },
    [removeQueuedComposerTurnFromDraft, threadId],
  );

  const dispatchQueuedComposerTurn = useCallback(
    async (queued: QueuedComposerTurn, dispatchMode: "queue" | "steer"): Promise<boolean> => {
      const thread = getThreadFromState(useStore.getState(), threadId);
      if (
        hasPendingCacheReview ||
        isProviderDeliveryBlockDetail(thread?.error) ||
        thread?.claudeCacheReview != null ||
        thread?.usageLimitRecovery != null
      ) {
        return false;
      }
      const lateSendHandlers = lateComposerSendHandlersRef.current;
      if (!lateSendHandlers) {
        return false;
      }
      const queuedTurn = thread ? retargetQueuedTurnToThreadProvider(queued, thread) : queued;
      if (queuedTurn.kind === "chat") {
        return lateSendHandlers.send(undefined, dispatchMode, queuedTurn);
      }
      return lateSendHandlers.submitPlanFollowUp({
        text: queuedTurn.text,
        interactionMode: queuedTurn.interactionMode,
        dispatchMode,
        queuedTurn,
      });
    },
    [hasPendingCacheReview, lateComposerSendHandlersRef, threadId],
  );

  const onSteerQueuedComposerTurn = useCallback(
    async (queuedTurn: QueuedComposerTurn) => {
      if (
        hasPendingCacheReview ||
        getThreadFromState(useStore.getState(), threadId)?.claudeCacheReview != null
      ) {
        return;
      }
      const queuedTurnForSend = useComposerDraftStore
        .getState()
        .draftsByThreadId[threadId]?.queuedTurns.find((entry) => entry.id === queuedTurn.id);
      if (
        !queuedTurnForSend ||
        queuedComposerTurnHasPendingImages(queuedTurnForSend) ||
        !tryBeginQueuedComposerAutoDispatch(threadId)
      ) {
        return;
      }
      await runLockedQueuedComposerAutoDispatch({
        threadId,
        run: async () => {
          const succeeded = await dispatchQueuedComposerTurn(queuedTurnForSend, "steer");
          if (succeeded) {
            clearQueuedComposerAutoDispatchRetry(threadId);
            removeQueuedComposerTurnFromDraft(threadId, queuedTurnForSend.id);
            return;
          }
          if (
            getThreadFromState(useStore.getState(), threadId)?.claudeCacheReview == null &&
            getThreadFromState(useStore.getState(), threadId)?.usageLimitRecovery == null
          ) {
            recordQueuedComposerAutoDispatchFailure(threadId, queuedTurnForSend.id);
          }
          setQueuedAutoDispatchTick((tick) => tick + 1);
        },
      });
    },
    [
      setQueuedAutoDispatchTick,
      dispatchQueuedComposerTurn,
      hasPendingCacheReview,
      removeQueuedComposerTurnFromDraft,
      threadId,
    ],
  );

  const onEditQueuedComposerTurn = useCallback(
    (queuedTurn: QueuedComposerTurn) => {
      const current = useComposerDraftStore
        .getState()
        .draftsByThreadId[threadId]?.queuedTurns.find((entry) => entry.id === queuedTurn.id);
      if (!current || !activeThread) return;
      if (current.kind === "chat" && current.pendingBlobImages?.length) {
        // An explicit edit can recover the prompt and surviving images after loss is confirmed.
        if (
          current.pendingBlobImages.some(
            (image) => !image.blobKey || !current.missingBlobImageKeys?.includes(image.blobKey),
          )
        ) {
          toastManager.add({ type: "warning", title: SAVED_COMPOSER_IMAGE_RESTORE_ERROR });
          return;
        }
        toastManager.add({ type: "warning", title: SAVED_COMPOSER_IMAGE_RESTORE_ERROR });
      }
      removeQueuedComposerTurn(current.id);
      restoreQueuedTurnToComposer(current);
    },
    [activeThread, removeQueuedComposerTurn, restoreQueuedTurnToComposer, threadId],
  );

  const onResumeQueuedComposerTurns = useCallback(() => {
    if (!queuePause || activeThread?.usageLimitRecovery) {
      return;
    }
    useComposerDraftStore.getState().resumeQueuedTurns(threadId, queuePause.turnId);
  }, [activeThread?.usageLimitRecovery, queuePause, threadId]);

  // Edit on the paused notice takes the next queued message back into the composer;
  // the rest stays paused until that message is sent and its turn ends normally.
  const onEditPausedQueuedComposerTurn = useCallback(() => {
    const nextQueuedTurn = queuedComposerTurnsRef.current[0];
    if (nextQueuedTurn) {
      onEditQueuedComposerTurn(nextQueuedTurn);
    }
  }, [onEditQueuedComposerTurn]);

  // Advance/expire the steer gate as the session moves through the
  // interrupt→steered-turn handoff (or fails out of it).
  const sessionErroredForSteerGate = activeThread?.session?.status === "error";
  const activeTurnIdForSteerGate = activeThread?.session?.activeTurnId ?? null;

  useEffect(() => {
    if (!queuedSteerGate) {
      return;
    }
    const transition = resolveQueuedSteerGateTransition({
      gate: queuedSteerGate,
      phase,
      sessionErrored: sessionErroredForSteerGate,
      activeTurnId: activeTurnIdForSteerGate,
      now: Date.now(),
    });
    if (transition.kind === "clear") {
      setQueuedSteerGate(null);
      clearQueuedComposerSteerGate(threadId);
      return;
    }
    if (
      transition.gate.sawInterruptGap !== queuedSteerGate.sawInterruptGap ||
      transition.gate.gapStartedAt !== queuedSteerGate.gapStartedAt ||
      transition.gate.armedActiveTurnId !== queuedSteerGate.armedActiveTurnId
    ) {
      setQueuedSteerGate(transition.gate);
      armQueuedComposerSteerGate(threadId, transition.gate);
      return;
    }
    if (transition.expiresInMs === null) {
      return;
    }
    const timer = window.setTimeout(() => {
      setQueuedSteerGate(null);
      clearQueuedComposerSteerGate(threadId);
    }, transition.expiresInMs);
    return () => window.clearTimeout(timer);
  }, [
    setQueuedSteerGate,
    activeTurnIdForSteerGate,
    phase,
    queuedSteerGate,
    sessionErroredForSteerGate,
    threadId,
  ]);

  // A server thread that has never run (a side chat created with its first question queued) has
  // no session yet, which reads as "disconnected"; its first send is the normal start, not a
  // reconnect to wait for, so it drains like a draft does.
  const isUnstartedThread =
    !isLocalDraftThread &&
    activeThread != null &&
    activeThread.session == null &&
    activeThread.messages.length === 0 &&
    activeLatestTurn == null;

  const isQueuePaused = queuePause !== null || isProviderDeliveryBlockDetail(activeThread?.error);
  const canResumeClosedSession = canResumeClosedQueuedComposerSession(
    activeThread,
    queueResumedTurnId,
  );

  useEffect(() => {
    if (hasPendingCacheReview || activeThread?.usageLimitRecovery) {
      clearQueuedComposerAutoDispatchRetry(threadId);
      return;
    }
    if (
      isQueuePaused ||
      (transportState !== null && transportState !== "open") ||
      isQueuedComposerAwaitingTurnStart(threadId) ||
      resolveQueuedComposerAutoDispatchHold({
        localDispatch,
        // A mini-composer submission queues the first turn before the draft has a session.
        phase: isLocalDraftThread || isUnstartedThread || canResumeClosedSession ? "ready" : phase,
        latestTurn: activeLatestTurn,
        session: activeThread?.session ?? null,
        messages: activeThread?.messages ?? EMPTY_MESSAGES,
        isConnecting,
        queuedSteerGate: getQueuedComposerSteerGate(threadId) ?? queuedSteerGate,
        hasPendingApproval: activePendingApproval !== null,
        hasPendingProgress: activePendingProgress !== null,
        hasPendingUserInput: pendingUserInputs.length > 0,
        queuedTurnCount: queuedComposerTurns.length,
        threadError: activeThread?.error,
        now: Date.now(),
      })
    ) {
      return;
    }
    if (
      autoDispatchingQueuedTurnRef.current ||
      sendInFlightRef.current ||
      sendPreflightInFlightRef.current
    ) {
      // These guards are refs, so nothing re-triggers this effect once they
      // reset; poll until the in-flight send settles instead of leaving the
      // queue stuck at the end of a turn.
      const timer = window.setTimeout(() => setQueuedAutoDispatchTick((tick) => tick + 1), 250);
      return () => window.clearTimeout(timer);
    }
    const nextQueuedTurn = queuedComposerTurns[0];
    // A restored turn waits for its images; their arrival changes the queue and re-runs this.
    if (!nextQueuedTurn || queuedComposerTurnHasPendingImages(nextQueuedTurn)) {
      return;
    }
    const retryDelay = getQueuedComposerAutoDispatchRetryDelay(threadId, nextQueuedTurn.id);
    if (retryDelay === null) {
      return;
    }
    if (retryDelay !== undefined && retryDelay > 0) {
      const timer = window.setTimeout(
        () => setQueuedAutoDispatchTick((tick) => tick + 1),
        retryDelay,
      );
      return () => window.clearTimeout(timer);
    }
    if (!tryBeginQueuedComposerAutoDispatch(threadId)) {
      // The watcher already owns this thread's queue head (background drain
      // started before this ChatView claimed). Poll until that send settles.
      const timer = window.setTimeout(() => setQueuedAutoDispatchTick((tick) => tick + 1), 250);
      return () => window.clearTimeout(timer);
    }
    autoDispatchingQueuedTurnRef.current = true;
    void runLockedQueuedComposerAutoDispatch({
      threadId,
      run: async () => {
        const succeeded = await dispatchQueuedComposerTurn(nextQueuedTurn, "queue");
        if (succeeded) {
          clearQueuedComposerAutoDispatchRetry(threadId);
          removeQueuedComposerTurnFromDraft(threadId, nextQueuedTurn.id);
          return;
        }
        if (
          getThreadFromState(useStore.getState(), threadId)?.claudeCacheReview == null &&
          getThreadFromState(useStore.getState(), threadId)?.usageLimitRecovery == null
        ) {
          recordQueuedComposerAutoDispatchFailure(threadId, nextQueuedTurn.id);
        }
        setQueuedAutoDispatchTick((tick) => tick + 1);
      },
      onSettled: () => {
        autoDispatchingQueuedTurnRef.current = false;
      },
    });
  }, [
    autoDispatchingQueuedTurnRef,
    setQueuedAutoDispatchTick,
    sendInFlightRef,
    sendPreflightInFlightRef,
    activeLatestTurn,
    activePendingApproval,
    activePendingProgress,
    activeThread?.error,
    activeThread?.messages,
    activeThread?.session,
    activeThread?.usageLimitRecovery,
    dispatchQueuedComposerTurn,
    hasPendingCacheReview,
    isConnecting,
    isLocalDraftThread,
    isQueuePaused,
    canResumeClosedSession,
    isUnstartedThread,
    localDispatch,
    pendingUserInputs.length,
    phase,
    queuedAutoDispatchTick,
    queuedComposerTurns,
    queuedSteerGate,
    removeQueuedComposerTurnFromDraft,
    threadId,
    transportState,
  ]);
  return {
    setQueuedSteerGate,
    removeQueuedComposerTurn,
    onSteerQueuedComposerTurn,
    onEditQueuedComposerTurn,
    queuePause,
    // A steer on a provider without native mid-turn steering interrupts the live
    // turn before re-dispatching. The composer must keep its working presentation
    // through that gap instead of flashing back to an idle Send button.
    steerInFlight: queuedSteerGate !== null,
    onResumeQueuedComposerTurns,
    onEditPausedQueuedComposerTurn,
  };
}
