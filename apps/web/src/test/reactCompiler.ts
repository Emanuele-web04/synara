import { readFileSync } from "node:fs";
import { transformSync, type CompilationOutcome } from "oxc-transform-react";

export interface CompiledFunction {
  readonly kind: CompilationOutcome["kind"];
  readonly name: string | undefined;
  readonly reason: string | null;
}

export function compileReactModule(filePath: string): CompiledFunction[] {
  const source = readFileSync(filePath, "utf8");
  const result = transformSync(filePath, source, {
    reactCompiler: { reportCompilationOutcomes: true },
  });
  if (result.fatal) throw new Error(result.errors.map((error) => error.message).join("\n"));
  return (result.compilationOutcomes ?? []).map(({ kind, reason, start, end }) => ({
    kind,
    name: /^(?:async\s+)?function\s+([\w$]+)/.exec(source.slice(start, end))?.[1],
    reason,
  }));
}

export function bailoutReasons(functions: readonly CompiledFunction[]): string[] {
  return functions
    .filter(({ kind }) => kind === "bailout" || kind === "skipped")
    .map(({ name, reason }) => `${name ?? "<anonymous>"}: ${reason ?? "unknown"}`)
    .toSorted();
}
