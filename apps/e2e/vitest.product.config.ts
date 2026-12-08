import { defineConfig, mergeConfig } from "vitest/config";

import baseConfig from "../../vitest.config";

// Product e2e: one real product stack per spec file. Files run serially
// because each boots its own database container, host and web server.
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
