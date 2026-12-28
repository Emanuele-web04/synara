import os from "node:os";
import path from "node:path";
import { defineConfig, mergeConfig } from "vite";

import appConfig from "../vite.config";

export default defineConfig((env) => {
  // The app's chunk groups are rooted at its own entry, which no harness page loads.
  const { build: _appBuild, ...harnessBase } = appConfig(env);
  return mergeConfig(harnessBase, {
    resolve: {
      // Profiling React logs every component render, which distorts frame timings.
      alias:
        process.env.SYNARA_PERF_REACT_PROFILING === "0"
          ? {}
          : { "react-dom/client": "react-dom/profiling" },
    },
    build: {
      emptyOutDir: true,
      outDir: path.join(os.tmpdir(), "synara-perf-dist"),
      rolldownOptions: {
        input: {
          index: path.resolve(import.meta.dirname, "index.html"),
          pipeline: path.resolve(import.meta.dirname, "pipeline.html"),
          infinity: path.resolve(import.meta.dirname, "infinity.html"),
          concurrent: path.resolve(import.meta.dirname, "concurrent.html"),
          scroll: path.resolve(import.meta.dirname, "scroll.html"),
        },
      },
    },
  });
});
