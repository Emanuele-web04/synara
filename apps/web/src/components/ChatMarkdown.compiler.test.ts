import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { bailoutReasons, compileReactModule } from "../test/reactCompiler";

describe("ChatMarkdown React Compiler coverage", () => {
  it("compiles every function in ChatMarkdown.tsx without bailouts", () => {
    const functions = compileReactModule(join(import.meta.dirname, "ChatMarkdown.tsx"));
    expect(bailoutReasons(functions)).toEqual([]);
    expect(functions.some(({ kind }) => kind === "compiled")).toBe(true);
  });
});
