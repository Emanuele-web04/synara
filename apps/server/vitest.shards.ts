import { createPinnedShardSequencer } from "../../vitest.shards";

export const PINNED_SERVER_SHARDS: Readonly<Record<number, Readonly<Record<string, number>>>> = {
  3: {
    "src/accountLiveActivityReporter.test.ts": 2,
    "src/orchestration/Layers/ProviderCommandReactor.test.ts": 2,
    "src/orchestration/Layers/ProviderCommandReactor.claudeCacheReview.test.ts": 2,
    "src/orchestration/Layers/ProviderCommandReactor.deliveryRecovery.test.ts": 2,
    "src/orchestration/Layers/ProviderCommandReactor.resumeAndEdits.test.ts": 2,
    "src/orchestration/Layers/ProviderCommandReactor.turnStart.test.ts": 2,
    "src/orchestration/Layers/ProviderCommandReactor.queueAndHandoff.test.ts": 2,
    "src/orchestration/Layers/ProviderCommandReactor.sessionLifecycle.test.ts": 2,
  },
};

export const PinnedShardSequencer = createPinnedShardSequencer(PINNED_SERVER_SHARDS);
