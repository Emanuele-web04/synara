import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { cachedCompilerEvents } from "./compilerEventCache";
import { compileReactSource } from "./reactCompiler";

export interface HotPathModule {
  readonly relativePath: string;
  readonly requiredFunction?: string;
  readonly allowedBailoutReasons: readonly string[];
  readonly requiresCompileSuccess?: boolean;
}

/** A cold Babel compile was measured at 66s under load; the budget only stops hangs, so it is set far above the worst case. */
const COMPILE_TIMEOUT_MS = 240_000;

export function describeHotPathCompilation(
  directory: string,
  modules: readonly HotPathModule[],
): void {
  describe("chat hot-path React Compiler coverage", () => {
    for (const module of modules) {
      it(
        `compiles ${module.relativePath} without unexpected bailouts`,
        () => {
          const filePath = join(directory, module.relativePath);
          const source = readFileSync(filePath, "utf8");
          const events = cachedCompilerEvents({
            filePath,
            source,
            compile: () => compileReactSource(filePath, source),
          });
          const bailoutReasons = events
            .filter((event) => event.kind === "CompileError")
            .map((event) => event.detail?.reason ?? event.detail?.description ?? "unknown")
            .toSorted();

          expect(events.filter((event) => event.kind === "PipelineError")).toEqual([]);
          expect(bailoutReasons).toEqual(module.allowedBailoutReasons.toSorted());
          if (module.requiredFunction) {
            expect(
              events.some(
                (event) =>
                  event.kind === "CompileSuccess" && event.fnName === module.requiredFunction,
              ),
            ).toBe(true);
          }
          if (module.requiresCompileSuccess !== false) {
            expect(events.some((event) => event.kind === "CompileSuccess")).toBe(true);
          }
        },
        COMPILE_TIMEOUT_MS,
      );
    }
  });
}
