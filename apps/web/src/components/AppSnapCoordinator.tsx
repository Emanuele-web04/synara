import { readExecutionContext } from "~/lib/hosts/executionContext";

import {
  type DesktopAppSnapCapture,
  type DesktopAppSnapShortcut,
  type DesktopBridge,
  type ThreadId,
} from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";

import { useAppSettings } from "../appSettings";
import {
  type AppSnapThreadTarget,
  type TimedAppSnapThreadTarget,
  didAppSnapHydrationInputsChange,
  hasHydratedAppSnapCapture,
  hasPersistedAppSnapCapture,
  persistedAppSnapCaptureBlobKeys,
  resolveAppSnapTarget,
} from "../appSnap.logic";
import { attachAppSnapCapture } from "../appSnapAttach";
import { sourceWithCachedIcon } from "../appSnapIntake";
import { useComposerDraftStore } from "../composerDraftStore";
import { hydratePersistedComposerImageBlobs } from "../composerImageBlobHydration";
import { requestComposerFocus } from "../composerFocusRequestStore";
import { useFocusedChatContext } from "../focusedChatContext";
import { useHandleNewChat } from "../hooks/useHandleNewChat";
import { readComposerImageBlob } from "../lib/composerImageBlobStore";
import { playAppSnapCaptureSound } from "../lib/appSnapSound";
import { isComposerAppSnapCaptureSource } from "../lib/composerImageSource";
import { resolveRecentThreadSplitActivation } from "../recentViewActivation.logic";
import { useSplitViewStore } from "../splitViewStore";
import { useStore } from "../store";
import { useTerminalStateStore } from "../terminalStateStore";
import { toastManager } from "./ui/toast";
import { useTranslation } from "~/i18n";

const MAX_REMEMBERED_CAPTURE_IDS = 100;

function captureTimestampMs(capture: DesktopAppSnapCapture): number {
  const parsed = Date.parse(capture.capturedAt);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function isThreadAvailable(threadId: ThreadId): boolean {
  const state = useStore.getState();
  if (state.sidebarThreadSummaryById[threadId]) return true;
  if (state.threadShellById?.[threadId]) return true;
  const draftState = useComposerDraftStore.getState();
  return Boolean(
    draftState.draftsByThreadId[threadId] || draftState.draftThreadsByThreadId[threadId],
  );
}

function rememberCaptureId(captureIds: Map<string, true>, captureId: string): boolean {
  if (captureIds.has(captureId)) return false;
  captureIds.set(captureId, true);
  while (captureIds.size > MAX_REMEMBERED_CAPTURE_IDS) {
    const oldest = captureIds.keys().next().value as string | undefined;
    if (!oldest) break;
    captureIds.delete(oldest);
  }
  return true;
}

const SETTLED_CAPTURE_QUEUE: Promise<void> = Promise.resolve();

// Module scope: React Compiler cannot lower a `throw` inside the caller's try/catch.
function requireReadyAppSnapAttach<Attach>(attach: Attach | null): Attach {
  if (!attach) throw new Error("The AppSnap composer is not ready yet.");
  return attach;
}

async function hydratePersistedAppSnaps(
  captureId: string | undefined,
  isDisposed: () => boolean,
): Promise<void> {
  await hydratePersistedComposerImageBlobs({
    include: (attachment) =>
      attachment.source?.kind === "appsnap" &&
      (captureId === undefined || isComposerAppSnapCaptureSource(attachment.source, captureId)),
    resolveSource: async (attachment) =>
      attachment.source?.kind === "appsnap" ? sourceWithCachedIcon(attachment.source) : undefined,
    isDisposed,
    label: "appsnap",
  });
}

export function AppSnapCoordinator() {
  return readExecutionContext()?.remote ? null : <LocalAppSnapCoordinator />;
}

function LocalAppSnapCoordinator() {
  const { t } = useTranslation();

  const navigate = useNavigate();
  const { settings } = useAppSettings();
  const { handleNewChat } = useHandleNewChat();
  const { focusedThreadId, splitView } = useFocusedChatContext();
  const openChatThreadPage = useTerminalStateStore((state) => state.openChatThreadPage);
  const focusedTargetRef = useRef<AppSnapThreadTarget | null>(null);
  const lastInteractionRef = useRef<TimedAppSnapThreadTarget | null>(null);
  const lastAppSnapRef = useRef<TimedAppSnapThreadTarget | null>(null);
  const captureIdsRef = useRef(new Map<string, true>());
  const captureQueueRef = useRef<Promise<void>>(SETTLED_CAPTURE_QUEUE);
  const hydratePersistedAppSnapsRef = useRef<(captureId?: string) => Promise<void>>(async () => {});
  const attachCaptureRef = useRef<
    | ((
        capture: DesktopAppSnapCapture,
        bridge: DesktopBridge["appSnap"],
        explicitTarget?: AppSnapThreadTarget,
      ) => Promise<"persisted" | "unverified">)
    | null
  >(null);
  // Read through a ref so toggling sound does not resubscribe the capture listener, which would re-deliver pending captures.
  const playCaptureSoundRef = useRef(settings.appSnapPlaySound);
  const enableAppSnapRef = useRef(settings.enableAppSnap);
  useEffect(() => {
    playCaptureSoundRef.current = settings.appSnapPlaySound;
    enableAppSnapRef.current = settings.enableAppSnap;
  }, [settings.appSnapPlaySound, settings.enableAppSnap]);

  useEffect(() => {
    let disposed = false;

    let hydrationQueue = Promise.resolve();
    const enqueueHydration = (captureId?: string) => {
      const hydration = hydrationQueue.then(() =>
        hydratePersistedAppSnaps(captureId, () => disposed),
      );
      hydrationQueue = hydration.catch(() => undefined);
      return hydration;
    };
    hydratePersistedAppSnapsRef.current = enqueueHydration;

    void enqueueHydration();
    const unsubscribe = useComposerDraftStore.subscribe((state, previousState) => {
      if (didAppSnapHydrationInputsChange(state.draftsByThreadId, previousState.draftsByThreadId)) {
        void enqueueHydration();
      }
    });
    return () => {
      disposed = true;
      unsubscribe();
      hydratePersistedAppSnapsRef.current = async () => {};
    };
  }, []);

  useEffect(() => {
    const nextTarget = focusedThreadId
      ? {
          threadId: focusedThreadId,
          ...(splitView?.id ? { splitViewId: splitView.id } : {}),
        }
      : null;
    focusedTargetRef.current = nextTarget;
    if (nextTarget) {
      lastInteractionRef.current = { ...nextTarget, atMs: Date.now() };
    }
  }, [focusedThreadId, splitView?.id]);

  useEffect(() => {
    const recordInteraction = () => {
      const target = focusedTargetRef.current;
      if (target) lastInteractionRef.current = { ...target, atMs: Date.now() };
    };
    window.addEventListener("pointerdown", recordInteraction, { capture: true });
    window.addEventListener("keydown", recordInteraction, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", recordInteraction, { capture: true });
      window.removeEventListener("keydown", recordInteraction, { capture: true });
    };
  }, []);

  // Settings are re-decoded from localStorage on every write, so key this effect on the chord's primitive fields.
  const shortcutModifier =
    settings.appSnapShortcut.kind === "key-chord" ? settings.appSnapShortcut.modifier : null;
  const shortcutKey =
    settings.appSnapShortcut.kind === "key-chord" ? settings.appSnapShortcut.key : null;

  useEffect(() => {
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge) return;
    const shortcut: DesktopAppSnapShortcut =
      shortcutModifier && shortcutKey
        ? { kind: "key-chord", modifier: shortcutModifier, key: shortcutKey }
        : { kind: "both-option-keys" };
    // AppSnap is macOS-only; unsupported desktop platforms must not attempt shortcut registration or log the expected unavailability.
    void bridge
      .getState()
      .then((state) => {
        if (!state.supported) return;
        return bridge.setShortcut(shortcut).then((result) => {
          if (!result.availability.available) {
            console.warn("[appsnap] Saved shortcut is unavailable", result.availability.reason);
          }
          return bridge.setEnabled(settings.enableAppSnap);
        });
      })
      .catch((error) => {
        console.warn("[appsnap] Could not update native listener state", error);
      });
  }, [shortcutModifier, shortcutKey, settings.enableAppSnap]);

  const activateExistingTarget = useCallback(
    async (target: AppSnapThreadTarget) => {
      openChatThreadPage(target.threadId);
      const focused = focusedTargetRef.current;
      if (
        focused?.threadId === target.threadId &&
        (!target.splitViewId || focused.splitViewId === target.splitViewId)
      ) {
        return;
      }

      const splitActivation = resolveRecentThreadSplitActivation({
        view: {
          kind: "thread",
          threadId: target.threadId,
          ...(target.splitViewId ? { splitViewId: target.splitViewId } : {}),
        },
        splitViewsById: useSplitViewStore.getState().splitViewsById,
      });
      if (splitActivation) {
        useSplitViewStore
          .getState()
          .setFocusedPane(splitActivation.splitViewId, splitActivation.paneId);
      }
      await navigate({
        to: "/$threadId",
        params: { threadId: target.threadId },
        search: () => (splitActivation ? { splitViewId: splitActivation.splitViewId } : {}),
      });
    },
    [navigate, openChatThreadPage],
  );

  const attachCapture = useCallback(
    async (
      capture: DesktopAppSnapCapture,
      bridge: DesktopBridge["appSnap"],
      explicitTarget?: AppSnapThreadTarget,
    ) => {
      const captureAtMs = captureTimestampMs(capture);
      const resolvedTarget = resolveAppSnapTarget({
        captureAtMs,
        lastInteraction: lastInteractionRef.current,
        lastAppSnap: lastAppSnapRef.current,
        isThreadAvailable,
      });

      let target: AppSnapThreadTarget;
      if (explicitTarget) {
        if (!isThreadAvailable(explicitTarget.threadId))
          throw new Error("The destination task is no longer available.");
        target = explicitTarget;
      } else if (resolvedTarget.kind === "existing") {
        target = resolvedTarget.target;
        await activateExistingTarget(target);
      } else {
        const result = await handleNewChat({ fresh: true });
        if (!result.ok) throw new Error(result.error);
        if (result.threadId) {
          target = { threadId: result.threadId };
          openChatThreadPage(target.threadId);
        } else {
          const focused = focusedTargetRef.current;
          if (!focused) throw new Error("Synara could not create a task for this AppSnap.");
          target = focused;
          openChatThreadPage(target.threadId);
        }
      }

      const persistenceResult = await attachAppSnapCapture(target.threadId, capture, () =>
        bridge.acknowledgeCapture(capture.id),
      );
      lastAppSnapRef.current = { ...target, atMs: captureAtMs };
      if (!explicitTarget) requestComposerFocus(target.threadId);
      if (explicitTarget)
        toastManager.add({
          type: persistenceResult === "unverified" ? "warning" : "success",
          title:
            persistenceResult === "unverified"
              ? t("common:appSnapAddedWithAWarning")
              : t("common:appSnapAdded"),
          description:
            persistenceResult === "unverified"
              ? t("common:theCaptureIsAttachedButSynaraCouldNotVerify")
              : capture.sourceAppName
                ? t("common:capturedAndAddedItToTheComposer", {
                    value0: capture.sourceAppName,
                  })
                : t("common:theFrontmostWindowWasAddedToTheComposer"),
          data: { allowCrossThreadVisibility: true },
        });
      return persistenceResult;
    },
    [activateExistingTarget, handleNewChat, openChatThreadPage, t],
  );
  // Keep the native subscription stable while navigation callbacks change, so pending captures never cross a re-subscribe dedupe gap.
  useEffect(() => {
    attachCaptureRef.current = attachCapture;
  }, [attachCapture]);

  // The native subscription stays mounted across language changes; later toasts must still use the current translations.
  const readTranslation = useEffectEvent(() => t);

  useEffect(() => {
    const bridge = window.desktopBridge?.appSnap;
    if (!bridge) return;
    let disposed = false;

    const enqueueCapture = (capture: DesktopAppSnapCapture) => {
      if (disposed || !rememberCaptureId(captureIdsRef.current, capture.id)) return;
      captureQueueRef.current = captureQueueRef.current
        .then(async () => {
          const drafts = Object.values(useComposerDraftStore.getState().draftsByThreadId);
          if (hasPersistedAppSnapCapture(drafts, capture.id)) {
            // Draft metadata does not prove the screenshot survived; acknowledge (deleting the desktop pending file) only once blob bytes are readable.
            const blobKeys = persistedAppSnapCaptureBlobKeys(drafts, capture.id);
            const blobs = await Promise.all(
              blobKeys.map((blobKey) => readComposerImageBlob(blobKey).catch(() => null)),
            );
            if (blobs.some((file) => file !== null)) {
              await hydratePersistedAppSnapsRef.current(capture.id);
              const hydratedDrafts = Object.values(
                useComposerDraftStore.getState().draftsByThreadId,
              );
              if (hasHydratedAppSnapCapture(hydratedDrafts, capture.id)) {
                await bridge
                  .acknowledgeCapture(capture.id)
                  .catch((error) => console.warn("[appsnap] Could not acknowledge capture", error));
                return;
              }
            }
          }
          try {
            useComposerDraftStore.getState().removeAppSnapCapture(capture.id);
            const attach = requireReadyAppSnapAttach(attachCaptureRef.current);
            await attach(capture, bridge);
          } catch (error) {
            const translate = readTranslation();
            toastManager.add({
              type: "error",
              title: translate("common:appSnapCouldNotBeAdded"),
              description:
                error instanceof Error ? error.message : translate("common:appSnapCaptureFailed"),
              actionProps: {
                children: "Retry",
                onClick: () => {
                  captureIdsRef.current.delete(capture.id);
                  enqueueCapture(capture);
                },
              },
              data: { allowCrossThreadVisibility: true },
            });
            return;
          }
        })
        .catch(() => undefined);
    };

    const unsubscribeCaptured = bridge.onCaptured((capture) => {
      if (playCaptureSoundRef.current && !captureIdsRef.current.has(capture.id)) {
        void playAppSnapCaptureSound();
      }
      enqueueCapture(capture);
    });
    const unsubscribeError = bridge.onError((error) => {
      toastManager.add({
        type: "error",
        title: readTranslation()("common:appSnapFailed"),
        description: error.message,
        ...(error.code === "helper-stopped"
          ? {
              actionProps: {
                children: "Restart",
                onClick: () => {
                  void bridge
                    .setEnabled(enableAppSnapRef.current)
                    .catch((restartError) =>
                      console.warn("[appsnap] Could not restart native listener", restartError),
                    );
                },
              },
            }
          : {}),
        data: {
          allowCrossThreadVisibility: true,
          copyText: `${error.code}: ${error.message}`,
        },
      });
    });
    void bridge
      .listPendingCaptures()
      .then((captures) => captures.forEach(enqueueCapture))
      .catch((error) => console.warn("[appsnap] Could not restore pending captures", error));

    return () => {
      disposed = true;
      unsubscribeCaptured();
      unsubscribeError();
    };
  }, []);

  return null;
}
