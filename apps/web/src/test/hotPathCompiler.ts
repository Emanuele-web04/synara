import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { bailoutReasons, compileReactModule } from "./reactCompiler";

export interface HotPathModule {
  readonly relativePath: string;
  readonly requiredFunction?: string;
  readonly allowedBailouts: readonly string[];
  readonly requiresCompileSuccess?: boolean;
}

export function describeHotPathCompilation(
  directory: string,
  modules: readonly HotPathModule[],
): void {
  describe("chat hot-path React Compiler coverage", () => {
    for (const module of modules) {
      it(`compiles ${module.relativePath} without unexpected bailouts`, () => {
        const functions = compileReactModule(join(directory, module.relativePath));
        const compiled = functions.filter(({ kind }) => kind === "compiled");

        expect(bailoutReasons(functions)).toEqual(module.allowedBailouts.toSorted());
        if (module.requiredFunction) {
          expect(compiled.map(({ name }) => name)).toContain(module.requiredFunction);
        }
        if (module.requiresCompileSuccess !== false) {
          expect(compiled).not.toEqual([]);
        }
      });
    }
  });
}
