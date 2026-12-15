import type { ThreadId, TurnId } from "@synara/contracts";
import { createContext, useContext } from "react";

import type { SubagentTaskEnd } from "../../session-logic";
import type { ComposerSubagentStripItem } from "./ComposerSubagentStrip.logic";
import type { SubagentRunThread } from "./SubagentRunCard.logic";

export type SubagentRunCardPlacement = "visible" | "above" | "below";

export interface SubagentRunVisibilityStore {
  get: () => ReadonlyMap<string, SubagentRunCardPlacement>;
  set: (entryId: string, placement: SubagentRunCardPlacement | null) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createSubagentRunVisibilityStore(): SubagentRunVisibilityStore {
  let current: ReadonlyMap<string, SubagentRunCardPlacement> = new Map();
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (entryId, placement) => {
      if ((current.get(entryId) ?? null) === placement) {
        return;
      }
      const next = new Map(current);
      if (placement === null) {
        next.delete(entryId);
      } else {
        next.set(entryId, placement);
      }
      current = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface SubagentRunContextValue {
  parentThreadId: ThreadId | null;
  /** The parent's turn still in progress, if any. */
  liveTurnId: TurnId | null;
  threads: ReadonlyArray<SubagentRunThread>;
  backgroundedProviderThreadIds: ReadonlySet<string>;
  taskEndByToolUseId: ReadonlyMap<string, SubagentTaskEnd>;
  /** The root thread's provider runtime has ended, so no row can still be at work. */
  runtimeRetired?: boolean;
  visibility: SubagentRunVisibilityStore | null;
  onOpenThread: (threadId: ThreadId) => void;
  onStop?: ((item: ComposerSubagentStripItem) => void | Promise<void>) | undefined;
  onBackground?: ((item: ComposerSubagentStripItem) => void | Promise<void>) | undefined;
}

export const SubagentRunContext = createContext<SubagentRunContextValue | null>(null);

export function useSubagentRunContext(): SubagentRunContextValue | null {
  return useContext(SubagentRunContext);
}
