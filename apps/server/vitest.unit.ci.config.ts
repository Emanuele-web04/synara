import { defineConfig, mergeConfig } from "vitest/config";

import { bundledDepsGuard, bundledDepsOptimizer } from "../../vitest.unit-deps";
import serverConfig from "./vitest.config";

export default mergeConfig(
  serverConfig,
  defineConfig({
    plugins: [bundledDepsGuard()],
    test: { deps: { optimizer: { ssr: bundledDepsOptimizer("server") } } },
  }),
);
