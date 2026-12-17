import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";

export function createReactCompilerPlugin() {
  return babel({
    // @vitejs/plugin-react v6 parses ts/jsx only for paths relative to the CWD, so packages/ failed to parse without explicit parserOpts.
    parserOpts: { plugins: ["typescript", "jsx"] },
    presets: [reactCompilerPreset()],
  });
}
