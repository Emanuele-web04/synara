import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

// The bundler only sees fixed workspace dependencies; no artifact source or agent-specified path enters the bundle graph.
export function buildArtifactReact(): string {
  return buildSync({
    stdin: {
      contents:
        'import React from "react"; import { createRoot } from "react-dom/client"; Object.assign(window, {React, ReactDOM: {createRoot}});',
      resolveDir: fileURLToPath(new URL("../../web/", import.meta.url)),
    },
    bundle: true,
    minify: true,
    write: false,
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  }).outputFiles[0]!.text;
}
