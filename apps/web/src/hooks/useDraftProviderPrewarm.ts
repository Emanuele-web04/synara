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

export const DRAFT_PREWARM_DELAY_MS = 75;
// The server reaps an unused runtime after about 25 s. Typing past this renews it.
export const DRAFT_PREWARM_RENEW_MS = 15_000;

interface DraftProviderPrewarmInput {
  readonly threadId: ThreadId;
  readonly enabled: boolean;
  readonly projectId: ProjectId | undefined;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly prompt: string;
}

type PrewarmApi = Pick<NativeApi["provider"], "prewarmThread">;

interface DraftProviderPrewarmerDeps {
  readonly request: (threadId: ThreadId, draft: ProviderPrewarmDraft | null) => void;
  readonly now: () => number;
  readonly setTimer: (run: () => void, delayMs: number) => unknown;
  readonly clearTimer: (timer: unknown) => void;
}

export function createDraftProviderPrewarmer(deps: DraftProviderPrewarmerDeps) {
  let last: (DraftProviderPrewarmInput & { readonly draftKey: string | null }) | null = null;
  let sent: { threadId: ThreadId; draftKey: string; at: number } | null = null;
  let timer: unknown;

  const cancelTimer = () => {
    if (timer === undefined) return;
    deps.clearTimer(timer);
    timer = undefined;
  };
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
