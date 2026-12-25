import type { DesktopMiniChatOpenRequest, ThreadId } from "@synara/contracts";
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import { useAppSettings } from "../appSettings";
import { useComposerDraftStore } from "../composerDraftStore";
import { mateById, orderedMates } from "../mates/matesState.logic";
import { startMatesLiveSync, useMatesStore } from "../mates/matesStore";
import { useStore } from "../store";
import type { MiniChatRequest, QuickChatChoice } from "./MiniChat";
import { onMiniChatRequest } from "./miniChatRequests";
import { QuickChatPicks } from "./quickChatPicks";
import { nextQuickChatMate, QUICK_CHAT_NEW } from "./quickChatRecipients";
import type { QuickChatTarget } from "./quickChatTargets";
import { startQuickDraftThread } from "./quickDraft";

const MiniChat = lazy(() => import("./MiniChat").then((module) => ({ default: module.MiniChat })));

/** Whether a quick chat draft is still waiting for its first message. */
function isUnsentDraft(threadId: ThreadId): boolean {
  return (
    useComposerDraftStore.getState().draftThreadsByThreadId[threadId] !== undefined &&
    useStore.getState().threadShellById?.[threadId] === undefined
  );
}

const promptOf = (threadId: ThreadId) =>
  useComposerDraftStore.getState().draftsByThreadId[threadId]?.prompt ?? "";

/** Joins what the other chat's composer already holds, and leaves behind what `from` held before. */
function moveTypedText(from: ThreadId, to: ThreadId, heldBefore: string): void {
  const { draftsByThreadId, setPrompt, setSkills, setMentions } = useComposerDraftStore.getState();
  const typed = draftsByThreadId[from];
  if (!typed?.prompt.startsWith(heldBefore)) return;
  const words = typed.prompt.slice(heldBefore.length).trimStart();
  if (!words.trim()) return;
  const waiting = draftsByThreadId[to];
  setPrompt(to, [waiting?.prompt.trimEnd(), words].filter(Boolean).join("\n"));
  setSkills(to, [...(waiting?.skills ?? []), ...typed.skills]);
  setMentions(to, [...(waiting?.mentions ?? []), ...typed.mentions]);
  setPrompt(from, heldBefore);
}

export function MiniChatHost() {
  const [chat, setChat] = useState<MiniChatRequest | null>(null);
  const close = useCallback(() => setChat(null), []);
  const { settings, updateSettings } = useAppSettings();
  // The quick chat's last new chat: what the user typed is still there on the next press.
  const quickDraftRef = useRef<ThreadId | null>(null);

  const isOpen = chat !== null;
  const asksMate = settings.quickChatMateId !== null && settings.quickChatMateId !== QUICK_CHAT_NEW;
  useEffect(() => {
    if (isOpen || asksMate) startMatesLiveSync();
  }, [isOpen, asksMate]);

  // Kept while unsent: opening the same chat again finds what it already points at.
  const picksRef = useRef(new Map<ThreadId, QuickChatPicks>());
  const picksOf = (threadId: ThreadId) => {
    const kept = picksRef.current.get(threadId);
    if (kept) return kept;
    const picks = new QuickChatPicks(threadId);
    picksRef.current.set(threadId, picks);
    return picks;
  };
  // A mate or a chat may hold words from earlier; those stay with it.
  const heldBeforeRef = useRef("");
  const show = (threadId: ThreadId, quick: boolean, open = false) => {
    heldBeforeRef.current = isUnsentDraft(threadId) ? "" : promptOf(threadId);
    setChat({ threadId, quick, open, picks: picksOf(threadId) });
  };

  const newChat = async (): Promise<ThreadId | null> => {
    const kept = quickDraftRef.current;
    if (kept && isUnsentDraft(kept)) return kept;
    const created = await startQuickDraftThread();
    if (created) quickDraftRef.current = created;
    return created;
  };

  const open = useEffectEvent(async (request: DesktopMiniChatOpenRequest) => {
    if (request.kind === "thread") {
      show(request.threadId as ThreadId, false);
      return;
    }
    const { data } = useMatesStore.getState();
    const asked = settings.quickChatMateId;
    const mate =
      asked === QUICK_CHAT_NEW
        ? null
        : (mateById(data, asked ?? undefined) ?? orderedMates(data.mates).main);
    const threadId = mate?.threadId ?? (await newChat());
    if (threadId) show(threadId, true);
  });

  const choose = async (target: QuickChatTarget, { carry, open }: QuickChatChoice) => {
    if (!chat) return;
    const threadId =
      target.kind === "new"
        ? await newChat()
        : target.kind === "mate"
          ? target.mate.threadId
          : target.thread.summary.id;
    if (!threadId || threadId === chat.threadId) return;
    const heldBefore = heldBeforeRef.current;
    show(threadId, chat.quick, open);
    if (carry) {
      void chat.picks.moveTo(picksOf(threadId));
      moveTypedText(chat.threadId, threadId, heldBefore);
    }
    if (target.kind !== "thread") {
      updateSettings({
        quickChatMateId: target.kind === "mate" ? target.mate.id : QUICK_CHAT_NEW,
      });
    }
  };

  const step = (direction: 1 | -1) => {
    if (!chat) return;
    const mate = nextQuickChatMate(useMatesStore.getState().data.mates, chat.threadId, direction);
    if (mate) void choose({ kind: "mate", mate }, { carry: true, open: false });
  };

  useEffect(() => {
    const unsubscribeDesktop = window.desktopBridge?.miniChat?.onOpen(
      (request) => void open(request),
    );
    const unsubscribeApp = onMiniChatRequest((request) => void open(request));
    return () => {
      unsubscribeDesktop?.();
      unsubscribeApp();
    };
  }, []);

  return chat ? (
    <Suspense fallback={null}>
      <MiniChat
        request={chat}
        onStep={step}
        onChoose={(target, choice) => void choose(target, choice)}
        onClosed={close}
      />
    </Suspense>
  ) : null;
}
