// FILE: useDraftProviderPrewarm.ts
// Purpose: Asks the server to launch a local draft's provider runtime while the
//          person is still typing, so the first send finds it already up.
// Layer: Web hook (no UI)

import type {
  ModelSelection,
  NativeApi,
  ProjectId,
  ProviderPrewarmDraft,
  RuntimeMode,
  ThreadId,
} from "@synara/contracts";
import { useEffect, useRef } from "react";

import { readNativeApi } from "../nativeApi";

// Counted from the first typed character and not pushed back by later ones, so a
// stray keypress that is deleted at once launches nothing and a short prompt
// still warms before Enter.
export const DRAFT_PREWARM_DELAY_MS = 75;
// The server reaps an unused runtime after about 25 s. Typing past this renews it.
export const DRAFT_PREWARM_RENEW_MS = 15_000;

interface DraftProviderPrewarmInput {
  readonly threadId: ThreadId;
  /** True only for a local draft that will run in its project folder. */
  readonly enabled: boolean;
  readonly projectId: ProjectId | undefined;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly prompt: string;
}

type PrewarmApi = Pick<NativeApi["provider"], "prewarmThread">;

interface DraftProviderPrewarmerDeps {
  /** `null` releases the thread's unused runtime. */
  readonly request: (threadId: ThreadId, draft: ProviderPrewarmDraft | null) => void;
  readonly now: () => number;
  readonly setTimer: (run: () => void, delayMs: number) => unknown;
  readonly clearTimer: (timer: unknown) => void;
}

/**
 * The prewarm policy, free of React so it can be tested without a DOM. `update`
 * receives the composer's state after each change; `dispose` is the unmount.
 * It holds a timer only for the 75 ms between the first typed character and the
 * request, so an idle draft keeps nothing alive.
 */
export function createDraftProviderPrewarmer(deps: DraftProviderPrewarmerDeps) {
  let last: (DraftProviderPrewarmInput & { readonly draftKey: string | null }) | null = null;
  let sent: { threadId: ThreadId; draftKey: string; at: number } | null = null;
  let timer: unknown;

  const cancelTimer = () => {
    if (timer === undefined) return;
    deps.clearTimer(timer);
    timer = undefined;
  };
  // Leaving a draft that never sent releases its runtime at once. A send is not
  // a release: the draft stops being one only after the turn has adopted the
  // runtime, and an emptied composer is left to the server's reaper.
  const leave = () => {
    cancelTimer();
    const left = last;
    last = null;
    if (left === null || sent === null || sent.threadId !== left.threadId) return;
    sent = null;
    if (left.enabled) deps.request(left.threadId, null);
  };

  return {
    update(input: DraftProviderPrewarmInput): void {
      if (last !== null && last.threadId !== input.threadId) leave();
      const { threadId, enabled, projectId, modelSelection, runtimeMode, prompt } = input;
      const draft: ProviderPrewarmDraft | null =
        enabled && projectId !== undefined && prompt.trim().length > 0
          ? { projectId, modelSelection, runtimeMode }
          : null;
      const draftKey = draft === null ? null : JSON.stringify({ threadId, ...draft });
      const previous = last;
      last = { ...input, draftKey };
      if (draft === null || draftKey === null) {
        cancelTimer();
        return;
      }
      if (previous?.draftKey !== draftKey) {
        cancelTimer();
        timer = deps.setTimer(() => {
          timer = undefined;
          sent = { threadId, draftKey, at: deps.now() };
          deps.request(threadId, draft);
        }, DRAFT_PREWARM_DELAY_MS);
        return;
      }
      // Renewal rides on keystrokes, so an untouched draft keeps no timer alive.
      if (
        sent !== null &&
        sent.draftKey === draftKey &&
        previous.prompt !== prompt &&
        deps.now() - sent.at >= DRAFT_PREWARM_RENEW_MS
      ) {
        sent.at = deps.now();
        deps.request(threadId, draft);
      }
    },
    dispose: leave,
  };
}

export function useDraftProviderPrewarm(
  { threadId, enabled, projectId, modelSelection, runtimeMode, prompt }: DraftProviderPrewarmInput,
  readApi: () => PrewarmApi | undefined = () => readNativeApi()?.provider,
): void {
  const readApiRef = useRef(readApi);
  readApiRef.current = readApi;
  const prewarmerRef = useRef<ReturnType<typeof createDraftProviderPrewarmer> | null>(null);
  prewarmerRef.current ??= createDraftProviderPrewarmer({
    // Best effort: a failure only means the first send starts cold, as it always has.
    request: (requestThreadId, draft) =>
      void readApiRef
        .current()
        ?.prewarmThread?.({ threadId: requestThreadId, draft })
        .catch(() => undefined),
    now: () => Date.now(),
    setTimer: (run, delayMs) => window.setTimeout(run, delayMs),
    clearTimer: (timer) => window.clearTimeout(timer as number),
  });
  const prewarmer = prewarmerRef.current;

  useEffect(() => {
    prewarmer.update({ threadId, enabled, projectId, modelSelection, runtimeMode, prompt });
  }, [prewarmer, threadId, enabled, projectId, modelSelection, runtimeMode, prompt]);
  useEffect(() => () => prewarmer.dispose(), [prewarmer]);
}
