import { availableParallelism } from "node:os";

import { defineConfig, mergeConfig } from "vitest/config";

import baseConfig from "../../vitest.config";
import { PinnedShardSequencer } from "./vitest.shards";

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      // Server integration tests can exceed the default timeout under full-workspace CI load.
      testTimeout: 90_000,
      hookTimeout: 90_000,
      // One worker per core: Vitest's default leaves one core idle.
      maxWorkers: availableParallelism(),
      sequence: { sequencer: PinnedShardSequencer },
    },
  }),
);
