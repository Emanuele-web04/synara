// FILE: RunningChatsQuitCoordinator.tsx
// Purpose: Answers Electron quit requests with the running-chats confirmation, and
//          quits straight away when nothing is running and the question is off.
// Layer: Root web coordinator
// Depends on: Desktop bridge quit IPC, the orchestration store, and the quit-resume RPC.

import {
  ORCHESTRATION_WS_METHODS,
  ThreadId,
  type DesktopQuitConfirmationReference,
  type NativeApi,
  type OrchestrationShellSnapshot,
} from "@synara/contracts";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { useAppSettings } from "~/appSettings";
import { APP_DISPLAY_NAME } from "~/branding";
import { getConnectionClients } from "~/lib/hosts/connectionClients";
import { readExecutionContext } from "~/lib/hosts/executionContext";
import {
  listRunningChatsFromDesktopStore,
  listRunningChatsForQuit,
  quitResumeContinuationPrompt,
  stopRunningChatsForQuit,
  type RunningChatQuitSummary,
} from "~/lib/runningChatsQuitConfirmation";
import { newCommandId } from "~/lib/utils";
import { readNativeApi } from "~/nativeApi";
import { useStore } from "~/store";

import { RunningChatsQuitDialog, type RunningChatsQuitDecision } from "./RunningChatsQuitDialog";

const LOCAL_QUIT_SNAPSHOT_TIMEOUT_MS = 750;
type QuitOrchestration = Pick<NativeApi["orchestration"], "dispatchCommand" | "prepareQuitResume">;

function listRunningLocalChats(snapshot: OrchestrationShellSnapshot) {
  return listRunningChatsForQuit(
    snapshot.threads.map((thread) => ({
      id: thread.id,
      title: thread.title,
      hasLiveTailWork:
        thread.latestTurn?.state === "running" ||
        (thread.session?.status !== "error" && thread.session?.activeTurnId != null),
      pendingBackgroundWorkCount: thread.pendingBackgroundTaskCount,
      session: thread.session,
    })),
  );
}

interface ResolvedLocalQuitState {
  readonly chats: ReadonlyArray<RunningChatQuitSummary>;
  readonly known: boolean;
  readonly getOrchestration: () => QuitOrchestration | undefined;
}

/** Re-read the desktop-owned backend immediately before commit so a stale or unknown list never quits work unseen. */
async function resolveLocalQuitState(): Promise<ResolvedLocalQuitState> {
  if (readExecutionContext()?.remote) {
    // The selected execution store belongs to the remote host. Desktop
    // shutdown only owns the controller's local backend.
    const { controller } = getConnectionClients();
    const orchestration: QuitOrchestration = {
      dispatchCommand: (command) =>
        controller.request(ORCHESTRATION_WS_METHODS.dispatchCommand, { command }),
      prepareQuitResume: (input) =>
        controller.request(ORCHESTRATION_WS_METHODS.prepareQuitResume, input),
    };
    try {
      const snapshot = await controller.request<OrchestrationShellSnapshot>(
        ORCHESTRATION_WS_METHODS.getShellSnapshot,
        undefined,
        { timeoutMs: LOCAL_QUIT_SNAPSHOT_TIMEOUT_MS },
      );
      return {
        chats: listRunningLocalChats(snapshot),
        known: true,
        getOrchestration: () => orchestration,
      };
    } catch {
      return { chats: [], known: false, getOrchestration: () => orchestration };
    }
  }

  const state = useStore.getState();
  return {
    chats: listRunningChatsFromDesktopStore(state),
    known: state.threadsHydrated,
    getOrchestration: () =>
      readExecutionContext()?.remote ? undefined : readNativeApi()?.orchestration,
  };
}

export function RunningChatsQuitCoordinator() {
  const { settings, updateSettings } = useAppSettings();
  const settingsRef = useRef(settings);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const [chats, setChats] = useState<ReadonlyArray<RunningChatQuitSummary> | null>(null);
  // True while the resume record is being written: the dialog stays up (inert) so the
  // user does not see a bare window for the bounded wait before the desktop hides it.
  const [quitting, setQuitting] = useState(false);
  const [quietQuit, setQuietQuit] = useState(false);
  const pendingRequestIdRef = useRef<string | null>(null);
  const settlingRequestIdRef = useRef<string | null>(null);
  const chatsRef = useRef<ReadonlyArray<RunningChatQuitSummary> | null>(null);
  const quitOrchestrationRef = useRef<(() => QuitOrchestration | undefined) | undefined>(undefined);

  const clearQuestion = useCallback(() => {
    pendingRequestIdRef.current = null;
    settlingRequestIdRef.current = null;
    chatsRef.current = null;
    quitOrchestrationRef.current = undefined;
    setChats(null);
    setQuitting(false);
  }, []);

  // Stops the running chats and, when asked, writes the resume record the desktop
  // waits for. False means main had already closed the question — it expired or
  // was withdrawn — so nothing was stopped and the caller must not reply.
  const commitAndStopChats = useCallback(
    async (
      chatsToStop: ReadonlyArray<RunningChatQuitSummary>,
      resume: boolean,
    ): Promise<boolean> => {
      const requestId = pendingRequestIdRef.current;
      if (!requestId) {
        return false;
      }
      const getOrchestration = quitOrchestrationRef.current;
      // Stopping chats is not withdrawable, so the desktop accepts the quit
      // first. A build without the channel keeps the old behavior.
      const beginCommit = window.desktopBridge?.beginQuitConfirmation;
      if (beginCommit) {
        try {
          if (!(await beginCommit({ requestId }))) return false;
        } catch {
          // Do not stop chats without an acknowledgement. Main ignores a denial
          // if it did receive the commit and will finish by its own deadline.
          window.desktopBridge?.replyQuitConfirmation({
            requestId,
            phase: "decision",
            allow: false,
          });
          return false;
        }
      }

      await stopRunningChatsForQuit({
        chats: chatsToStop,
        dispatchInterrupt: (threadId) =>
          getOrchestration?.()?.dispatchCommand({
            type: "thread.turn.interrupt",
            commandId: newCommandId(),
            threadId: ThreadId.makeUnsafe(threadId),
            requestedBy: "user",
            createdAt: new Date().toISOString(),
          }),
        record: {
          prepare: (threadIds) => {
            const orchestration = getOrchestration?.();
            if (!orchestration) {
              return Promise.reject(new Error("Native API unavailable"));
            }
            return orchestration.prepareQuitResume({
              threadIds: threadIds.map((threadId) => ThreadId.makeUnsafe(threadId)),
              continuationPrompt: quitResumeContinuationPrompt(APP_DISPLAY_NAME),
              resume,
            });
          },
        },
      });
      return true;
    },
    [],
  );

  const settle = async (decision: RunningChatsQuitDecision | null) => {
    const requestId = pendingRequestIdRef.current;
    if (!requestId || settlingRequestIdRef.current === requestId) {
      return;
    }
    settlingRequestIdRef.current = requestId;

    const reply = (allow: boolean) => {
      window.desktopBridge?.replyQuitConfirmation({
        requestId,
        phase: "decision",
        allow,
      });
    };

    if (!decision) {
      clearQuestion();
      reply(false);
      return;
    }

    setQuitting(true);
    const current = await resolveLocalQuitState();

    // A newer question may have replaced this one while the current desktop
    // state was being read; leave it alone.
    if (pendingRequestIdRef.current !== requestId) {
      return;
    }
    if (!current.known) {
      clearQuestion();
      reply(false);
      return;
    }
    quitOrchestrationRef.current = current.getOrchestration;
    chatsRef.current = current.chats;
    const committed = await commitAndStopChats(current.chats, decision.resume);

    // A newer question may have replaced this one while the resume record was
    // being written; leave it alone.
    if (pendingRequestIdRef.current !== requestId) {
      return;
    }
    if (committed && quietQuit) {
      // The renderer can close as soon as main receives the allow reply.
      flushSync(() => updateSettings({ askBeforeQuitting: false }));
    }
    clearQuestion();
    if (committed) reply(true);
  };

  useEffect(() => {
    const subscribe = window.desktopBridge?.onQuitConfirmationRequest;
    const reply = window.desktopBridge?.replyQuitConfirmation;
    if (typeof subscribe !== "function" || typeof reply !== "function") {
      return;
    }

    return subscribe(async (request) => {
      pendingRequestIdRef.current = request.requestId;
      settlingRequestIdRef.current = null;
      chatsRef.current = null;
      quitOrchestrationRef.current = undefined;
      setChats(null);
      setQuitting(false);
      setQuietQuit(false);
      const current = await resolveLocalQuitState();
      if (pendingRequestIdRef.current !== request.requestId) return;
      const running = current.chats;
      const localStateKnown = current.known;
      quitOrchestrationRef.current = current.getOrchestration;

      // The question appears when work is in flight, and only while the person
      // still wants to be asked. An unhydrated store cannot prove nothing is
      // running, so it asks.
      const ask = settingsRef.current.askBeforeQuitting && (running.length > 0 || !localStateKnown);
      if (!ask) {
        if (!localStateKnown) {
          clearQuestion();
          reply({ requestId: request.requestId, phase: "decision", allow: false });
          return;
        }
        if (running.length === 0) {
          clearQuestion();
          reply({ requestId: request.requestId, phase: "decision", allow: true });
          return;
        }
        // No question, but the person turned it off while expecting their chats
        // back: the resume record still has to be written before the desktop goes.
        settlingRequestIdRef.current = request.requestId;
        void commitAndStopChats(running, settingsRef.current.resumeChatsAfterQuit).then(
          (committed) => {
            if (pendingRequestIdRef.current !== request.requestId) return;
            clearQuestion();
            if (committed) {
              reply({ requestId: request.requestId, phase: "decision", allow: true });
            }
          },
        );
        return;
      }

      chatsRef.current = running;
      setQuietQuit(false);
      reply({ requestId: request.requestId, phase: "ready" });
      setChats(running);
    });
  }, [clearQuestion, commitAndStopChats]);

  // A repeated ⌘Q confirms the same open question, including the choices
  // currently set in it.
  const confirmRepeat = useEffectEvent((reference: DesktopQuitConfirmationReference) => {
    if (pendingRequestIdRef.current !== reference.requestId) return;
    void settle({ resume: settings.resumeChatsAfterQuit });
  });
  useEffect(() => {
    return window.desktopBridge?.onQuitConfirmationRepeat?.(confirmRepeat);
  }, []);

  // The app withdrew a question it stopped waiting on, such as one left open
  // when the window closes. Take it down without quitting.
  useEffect(() => {
    const subscribe = window.desktopBridge?.onQuitConfirmationWithdrawn;
    if (typeof subscribe !== "function") return;
    return subscribe((withdrawal) => {
      if (pendingRequestIdRef.current !== withdrawal.requestId) return;
      clearQuestion();
    });
  }, [clearQuestion]);

  return (
    <RunningChatsQuitDialog
      chats={chats}
      quitting={quitting}
      quietQuit={quietQuit}
      onQuietQuitChange={setQuietQuit}
      onStay={() => void settle(null)}
      onQuit={(decision) => void settle(decision)}
    />
  );
}
