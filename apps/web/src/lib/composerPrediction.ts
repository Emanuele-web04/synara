import type {
  ModelSelection,
  OrchestrationLatestTurn,
  ServerGenerateComposerPredictionResult,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { resolveModelSelectionInstanceId } from "@synara/shared/providerInstances";
import { createStore } from "zustand/vanilla";
import { isImeComposingKeyEvent } from "~/lib/keyboardEvents";

export interface ComposerPredictionTarget {
  readonly key: string;
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
}

export type ComposerPredictionEntry =
  | {
      readonly status: "pending";
      readonly controller: AbortController;
      readonly attempt: number;
    }
  | { readonly status: "ready"; readonly suggestion: string }
  | {
      readonly status: "unavailable";
      readonly attempts: number;
      /** A provider may have already run, so only the first request can be retried. */
      readonly limitRetries?: true;
    }
  | { readonly status: "done" };

export interface VisibleComposerPrediction {
  readonly key: string;
  readonly suggestion: string;
}

export const COMPOSER_PREDICTION_ACCEPT_KEY_LABEL = "Tab";

export function resolveComposerPredictionInstanceId(
  thread:
    | {
        readonly session?: { readonly providerInstanceId?: string | undefined } | null | undefined;
        readonly modelSelection: Pick<ModelSelection, "provider" | "instanceId">;
      }
    | null
    | undefined,
): string | null {
  if (!thread) return null;
  return (
    thread.session?.providerInstanceId ?? resolveModelSelectionInstanceId(thread.modelSelection)
  );
}

export function composerPredictionKey(input: {
  readonly hostId: string | null;
  readonly providerInstanceId: string;
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
}): string {
  return JSON.stringify([input.hostId, input.providerInstanceId, input.threadId, input.turnId]);
}

export function resolveComposerPredictionTarget(input: {
  readonly enabled: boolean;
  readonly hostId: string | null;
  readonly threadId: ThreadId | null;
  readonly providerInstanceId: string | null | undefined;
  readonly latestTurn: Pick<
    OrchestrationLatestTurn,
    "turnId" | "state" | "completedAt" | "assistantMessageId"
  > | null;
  readonly latestTurnSettled: boolean;
  readonly hasStreamingAssistant: boolean;
}): ComposerPredictionTarget | null {
  const turn = input.latestTurn;
  if (
    !input.enabled ||
    !input.threadId ||
    !input.providerInstanceId ||
    !turn ||
    turn.state !== "completed" ||
    turn.completedAt === null ||
    turn.assistantMessageId === null ||
    !input.latestTurnSettled ||
    input.hasStreamingAssistant
  ) {
    return null;
  }
  return {
    key: composerPredictionKey({
      hostId: input.hostId,
      providerInstanceId: input.providerInstanceId,
      threadId: input.threadId,
      turnId: turn.turnId,
    }),
    threadId: input.threadId,
    turnId: turn.turnId,
  };
}

export function canShowComposerPrediction(input: {
  readonly prompt: string;
  readonly hasAttachments: boolean;
  readonly menuOpen: boolean;
  readonly hasLiveTurn: boolean;
  readonly hasQueuedTurns: boolean;
  readonly hasPendingUserInput: boolean;
  readonly isApprovalState: boolean;
  readonly isReadOnly: boolean;
}): boolean {
  return (
    input.prompt.length === 0 &&
    !input.hasAttachments &&
    !input.menuOpen &&
    !input.hasLiveTurn &&
    !input.hasQueuedTurns &&
    !input.hasPendingUserInput &&
    !input.isApprovalState &&
    !input.isReadOnly
  );
}

export function shouldAcceptComposerPrediction(input: {
  readonly event: Pick<
    KeyboardEvent,
    "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "isComposing" | "keyCode"
  >;
  readonly editorFocused: boolean;
  readonly snapshot: {
    readonly value: string;
    readonly terminalContextIds: ReadonlyArray<string>;
  } | null;
  readonly prediction: VisibleComposerPrediction | null;
  readonly entry: ComposerPredictionEntry | undefined;
}): boolean {
  const { event, prediction, snapshot } = input;
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
  if (isImeComposingKeyEvent(event)) return false;
  if (!input.editorFocused || !snapshot || !prediction) return false;
  if (snapshot.value.length > 0 || snapshot.terminalContextIds.length > 0) return false;
  return input.entry?.status === "ready" && input.entry.suggestion === prediction.suggestion;
}

export const COMPOSER_PREDICTION_RETRY_DELAYS_MS: ReadonlyArray<number> = [2_000, 5_000, 15_000];

export const COMPOSER_PREDICTION_STORE_LIMIT = 64;
export const COMPOSER_PREDICTION_SETTLED_LIMIT = 256;

const SETTLED_STORAGE_KEY = "synara:composer-prediction-settled:v2";

function readSettledKeys(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(
      globalThis.sessionStorage?.getItem(SETTLED_STORAGE_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : [],
    );
  } catch {
    return new Set();
  }
}

function writeSettledKeys(keys: ReadonlySet<string>): void {
  try {
    globalThis.sessionStorage?.setItem(SETTLED_STORAGE_KEY, JSON.stringify([...keys]));
  } catch {}
}

interface ComposerPredictionStoreState {
  readonly entries: ReadonlyMap<string, ComposerPredictionEntry>;
  /** Settled keys are kept apart from entries so eviction and reload cannot bring back a used suggestion; suggestion text never leaves memory. */
  readonly settledKeys: ReadonlySet<string>;
  readonly setEntry: (key: string, entry: ComposerPredictionEntry) => void;
  readonly deleteEntry: (key: string) => void;
}

export const composerPredictionStore = createStore<ComposerPredictionStoreState>()((set) => ({
  entries: new Map(),
  settledKeys: readSettledKeys(),
  setEntry: (key, entry) =>
    set(({ entries, settledKeys }) => {
      const next = new Map(entries);
      next.delete(key);
      next.set(key, entry);
      for (const [oldestKey, oldest] of next) {
        if (next.size <= COMPOSER_PREDICTION_STORE_LIMIT) break;
        if (oldest.status === "pending") oldest.controller.abort();
        next.delete(oldestKey);
      }
      if (entry.status !== "done" || settledKeys.has(key)) return { entries: next };
      const nextSettled = new Set(settledKeys);
      nextSettled.add(key);
      for (const oldestKey of nextSettled) {
        if (nextSettled.size <= COMPOSER_PREDICTION_SETTLED_LIMIT) break;
        nextSettled.delete(oldestKey);
      }
      writeSettledKeys(nextSettled);
      return { entries: next, settledKeys: nextSettled };
    }),
  deleteEntry: (key) =>
    set(({ entries }) => {
      if (!entries.has(key)) return {};
      const next = new Map(entries);
      next.delete(key);
      return { entries: next };
    }),
}));

export function nextComposerPredictionRequest(input: {
  readonly entry: ComposerPredictionEntry | undefined;
  readonly settled: boolean;
}): { readonly attempt: number; readonly delayMs: number } | null {
  const { entry, settled } = input;
  if (settled) return null;
  if (entry === undefined) return { attempt: 1, delayMs: 0 };
  if (entry.status !== "unavailable" || (entry.limitRetries && entry.attempts >= 2)) return null;
  const delayMs = COMPOSER_PREDICTION_RETRY_DELAYS_MS[entry.attempts - 1];
  return delayMs === undefined ? null : { attempt: entry.attempts + 1, delayMs };
}

export function composerPredictionEntryForResult(
  result: ServerGenerateComposerPredictionResult,
  attempt: number,
): ComposerPredictionEntry {
  if (result.suggestion) return { status: "ready", suggestion: result.suggestion };
  if (result.outcome === "none") return { status: "done" };
  return {
    status: "unavailable",
    attempts: attempt,
    ...(result.outcome === "unavailable" ? {} : { limitRetries: true as const }),
  };
}
