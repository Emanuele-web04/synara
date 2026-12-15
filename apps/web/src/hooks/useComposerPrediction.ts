import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  composerPredictionEntryForResult,
  composerPredictionStore,
  nextComposerPredictionRequest,
  type ComposerPredictionEntry,
  type ComposerPredictionTarget,
  type VisibleComposerPrediction,
} from "~/lib/composerPrediction";
import { readNativeApi } from "~/nativeApi";

export interface ComposerPredictionController {
  readonly readVisible: () => VisibleComposerPrediction | null;
  readonly readEntry: (key: string) => ComposerPredictionEntry | undefined;
  readonly accept: (prediction: VisibleComposerPrediction) => void;
}

export interface UseComposerPredictionResult {
  readonly suggestion: string | null;
  readonly ghost: string | null;
  readonly controller: ComposerPredictionController;
}

export function useComposerPrediction(input: {
  readonly target: ComposerPredictionTarget | null;
  readonly canShow: boolean;
  readonly prompt: string;
}): UseComposerPredictionResult {
  const { target, canShow, prompt } = input;
  const key = target?.key ?? null;
  const threadId = target?.threadId ?? null;
  const turnId = target?.turnId ?? null;
  const readKeyEntry = useCallback(
    () => (key === null ? undefined : composerPredictionStore.getState().entries.get(key)),
    [key],
  );
  const entry = useSyncExternalStore(composerPredictionStore.subscribe, readKeyEntry, readKeyEntry);
  const suggestion = canShow && entry?.status === "ready" ? entry.suggestion : null;
  const entryStatus = entry?.status ?? null;
  const unansweredAttempts = entry?.status === "unavailable" ? entry.attempts : 0;

  // The editor writes the draft a beat after commit; dropping the ghost at once would collapse and regrow the composer, moving the transcript.
  const [accepted, setAccepted] = useState<VisibleComposerPrediction | null>(null);
  const ghost =
    suggestion ??
    (accepted !== null && accepted.key === key && prompt === accepted.suggestion
      ? accepted.suggestion
      : null);

  // Keydown can arrive right after a commit, before passive effects run.
  const visibleRef = useRef<VisibleComposerPrediction | null>(null);
  useLayoutEffect(() => {
    visibleRef.current = key !== null && suggestion !== null ? { key, suggestion } : null;
  }, [key, suggestion]);

  useEffect(() => {
    if (key === null || threadId === null || turnId === null || !canShow) return;
    const store = composerPredictionStore.getState();
    const request = nextComposerPredictionRequest({
      entry: store.entries.get(key),
      settled: store.settledKeys.has(key),
    });
    if (!request) return;
    const scheduledFrom = store.entries.get(key);
    const start = () => {
      const latest = composerPredictionStore.getState();
      if (latest.entries.get(key) !== scheduledFrom || latest.settledKeys.has(key)) return;
      const api = readNativeApi();
      if (!api) return;
      const controller = new AbortController();
      const pending: ComposerPredictionEntry = {
        status: "pending",
        controller,
        attempt: request.attempt,
      };
      composerPredictionStore.getState().setEntry(key, pending);
      const isCurrent = () => composerPredictionStore.getState().entries.get(key) === pending;
      api.server
        .generateComposerPrediction(
          { threadId, expectedTurnId: turnId },
          { signal: controller.signal },
        )
        .then((result) => {
          if (!isCurrent()) return;
          composerPredictionStore
            .getState()
            .setEntry(key, composerPredictionEntryForResult(result, request.attempt));
        })
        .catch(() => {
          if (!isCurrent()) return;
          composerPredictionStore
            .getState()
            .setEntry(key, composerPredictionEntryForResult({ suggestion: null }, request.attempt));
        });
    };
    if (request.delayMs === 0) {
      start();
      return;
    }
    const timer = setTimeout(start, request.delayMs);
    return () => clearTimeout(timer);
  }, [canShow, key, threadId, turnId, entryStatus, unansweredAttempts]);

  useEffect(() => {
    if (key === null) return;
    return () => {
      const store = composerPredictionStore.getState();
      const current = store.entries.get(key);
      if (current?.status === "pending") current.controller.abort();
      else if (current?.status !== "unavailable") return;
      store.deleteEntry(key);
    };
  }, [key]);

  const readVisible = useCallback(() => visibleRef.current, []);
  const readEntry = useCallback(
    (entryKey: string) => composerPredictionStore.getState().entries.get(entryKey),
    [],
  );
  const accept = useCallback((prediction: VisibleComposerPrediction) => {
    setAccepted(prediction);
    composerPredictionStore.getState().setEntry(prediction.key, { status: "done" });
  }, []);
  const controller = useMemo(
    () => ({ readVisible, readEntry, accept }),
    [accept, readEntry, readVisible],
  );

  return { suggestion, ghost, controller };
}
