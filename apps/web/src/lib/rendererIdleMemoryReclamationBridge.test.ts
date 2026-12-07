import { ThreadId, TurnId } from "@synara/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useStore } from "../store";
import { normalizeThreadSession } from "../storeNormalization";
import {
  attachRendererIdleMemoryReclamationBridge,
  hasActiveRendererThreadWork,
} from "./rendererIdleMemoryReclamationBridge";

describe("rendererIdleMemoryReclamationBridge", () => {
  beforeEach(() => {
    useStore.setState(useStore.getInitialState(), true);
  });

  afterEach(() => {
    useStore.setState(useStore.getInitialState(), true);
    vi.restoreAllMocks();
  });

  it("reports busy transitions from running turns and notifies candidates on route resolution", () => {
    let onResolvedListener: (() => void) | null = null;
    const router = {
      subscribe: (_eventType: "onResolved", listener: () => void) => {
        onResolvedListener = listener;
        return () => {
          onResolvedListener = null;
        };
      },
    };
    const bridge = {
      notifyCandidate: vi.fn(),
      setBusy: vi.fn(),
    };

    const cleanup = attachRendererIdleMemoryReclamationBridge(router, bridge);

    expect(hasActiveRendererThreadWork(useStore.getState())).toBe(false);
    expect(bridge.setBusy).toHaveBeenCalledTimes(1);
    expect(bridge.setBusy).toHaveBeenLastCalledWith(false);

    // Transitioning a thread into running marks the renderer busy.
    const threadId = ThreadId.makeUnsafe("thread-busy-1");
    useStore.setState((state) => ({
      ...state,
      threadTurnStateById: {
        ...state.threadTurnStateById,
        [threadId]: {
          latestTurn: {
            turnId: TurnId.makeUnsafe("turn-1"),
            state: "running",
            requestedAt: "2026-12-07T00:00:00.000Z",
            startedAt: "2026-12-07T00:00:00.000Z",
            completedAt: null,
            assistantMessageId: null,
          },
          pendingSourceProposedPlan: undefined,
        },
      },
    }));
    expect(bridge.setBusy).toHaveBeenCalledTimes(2);
    expect(bridge.setBusy).toHaveBeenLastCalledWith(true);

    // Completing the turn leaves a ready session whose active turn is absent.
    useStore.setState((state) => ({
      ...state,
      threadSessionById: {
        ...state.threadSessionById,
        [threadId]: normalizeThreadSession(
          {
            threadId,
            status: "ready",
            providerName: "claudeAgent",
            runtimeMode: "approval-required",
            activeTurnId: null,
            lastError: null,
            updatedAt: "2026-12-07T00:00:05.000Z",
          },
          null,
        ),
      },
      threadTurnStateById: {
        ...state.threadTurnStateById,
        [threadId]: {
          latestTurn: {
            turnId: TurnId.makeUnsafe("turn-1"),
            state: "completed",
            requestedAt: "2026-12-07T00:00:00.000Z",
            startedAt: "2026-12-07T00:00:00.000Z",
            completedAt: "2026-12-07T00:00:05.000Z",
            assistantMessageId: null,
          },
          pendingSourceProposedPlan: undefined,
        },
      },
    }));
    expect(bridge.setBusy).toHaveBeenCalledTimes(3);
    expect(bridge.setBusy).toHaveBeenLastCalledWith(false);

    // Route resolutions signal reclamation candidates.
    expect(onResolvedListener).not.toBeNull();
    onResolvedListener!();
    expect(bridge.notifyCandidate).toHaveBeenCalledTimes(1);

    cleanup();
    expect(onResolvedListener).toBeNull();
  });
});
