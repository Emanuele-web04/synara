import { defineConfig, mergeConfig } from "vitest/config";

import baseConfig from "../../vitest.config";

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      include: ["src/product/**/*.e2e.test.ts"],
      fileParallelism: false,
      maxWorkers: 1,
      hookTimeout: 180_000,
      testTimeout: 180_000,
      env: { SYNARA_REMOTE_CONNECTIONS: "1", SYNARA_DESKTOP_BUNDLE_ID: "" },
    },
  }),
);
