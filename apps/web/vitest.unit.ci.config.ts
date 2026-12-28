import { configDefaults, defineConfig, mergeConfig } from "vitest/config";

import {
  BUNDLED_DEPS_GUARD_ENV,
  bundledDepsGuard,
  bundledDepsOptimizer,
} from "../../vitest.unit-deps";
import viteConfig from "./vite.config";

const compilerTests = [
  "src/components/ChatView.compiler.test.ts",
  "src/components/chatHotPath.compiler.test.ts",
];
const localTimeTest = "src/components/inbox/inbox.logic.test.ts";

const bundledDeps = {
  plugins: [bundledDepsGuard()],
  deps: { optimizer: { ssr: bundledDepsOptimizer() } },
  env: { [BUNDLED_DEPS_GUARD_ENV]: "1" },
};

export default mergeConfig(
  viteConfig({ command: "serve", mode: "test" }),
  defineConfig({
    test: {
      include: [],
      projects: [
        {
          extends: true,
          plugins: bundledDeps.plugins,
          test: {
            deps: bundledDeps.deps,
            env: bundledDeps.env,
            name: "web",
            include: configDefaults.include,
            exclude: [...configDefaults.exclude, localTimeTest, ...compilerTests],
            pool: "threads",
          },
        },
        {
          extends: true,
          plugins: bundledDeps.plugins,
          test: {
            deps: bundledDeps.deps,
            env: bundledDeps.env,
            name: "web-local-time",
            include: [localTimeTest],
            pool: "forks",
          },
        },
        {
          extends: true,
          test: {
            name: "web-compiler",
            include: compilerTests,
            pool: "threads",
          },
        },
      ],
    },
  }),
);
