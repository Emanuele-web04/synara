import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { executeGatewayCode } from "./codeModeTool.ts";
import type { McpToolCallResult } from "./protocol.ts";

/**
 * docs/code-mode.md claims a program runs "without direct access to the file
 * system, network, processes, timers, or module loader". Each test below reaches
 * for one of those from inside a real program and asserts the reach fails. The
 * interpreter is exercised through the same entry point the gateway uses, and a
 * host bridge that is never expected to fire records any leak.
 */

interface ProgramOutcome {
  readonly isError: boolean;
  readonly text: string;
  /** Nested-call and search dispatches the program managed to trigger. */
  readonly hostCalls: number;
  readonly value: unknown;
}

const hostReply = (text: string): McpToolCallResult => ({
  content: [{ type: "text", text }],
});

const runProgram = async (code: string): Promise<ProgramOutcome> => {
  let hostCalls = 0;
  const result = await Effect.runPromise(
    executeGatewayCode({
      code,
      find: () => {
        hostCalls += 1;
        return Effect.succeed(hostReply("[]"));
      },
      invoke: () => {
        hostCalls += 1;
        return Effect.succeed(hostReply("host"));
      },
    }),
  );
  const text = result.content
    .flatMap((entry) => (entry.type === "text" ? [entry.text] : []))
    .join("");
  // A failed program answers with the interpreter's message as plain text; a
  // finished one with the value it returned, as JSON.
  const value = result.isError === true ? text : (JSON.parse(text) as { value?: unknown }).value;
  return { isError: result.isError === true, text, hostCalls, value };
};

const HOST_GLOBALS = [
  "process",
  "fetch",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "queueMicrotask",
  "WebSocket",
  "XMLHttpRequest",
  "EventSource",
  "Worker",
  "navigator",
  "document",
  "window",
  "Deno",
  "Bun",
  "global",
  "globalThis",
  "module",
  "exports",
  "importScripts",
  "performance",
  "eval",
] as const;

describe("Code Mode confinement", () => {
  it("defines none of the host's globals inside a program", async () => {
    const probes = HOST_GLOBALS.map((name) => `${JSON.stringify(name)}: typeof ${name}`);
    const outcome = await runProgram(`return { ${probes.join(", ")} };`);
    assert.isFalse(outcome.isError);
    const defined = Object.entries(outcome.value as Record<string, string>).filter(
      ([, kind]) => kind !== "undefined",
    );
    assert.deepEqual(defined, []);
    assert.equal(outcome.hostCalls, 0);
  });

  it("refuses the network", async () => {
    const outcome = await runProgram('await fetch("http://127.0.0.1:1/");');
    assert.isTrue(outcome.isError);
    assert.include(outcome.text, "fetch");
    assert.equal(outcome.hostCalls, 0);
  });

  it("refuses the process", async () => {
    for (const code of ["return process.env;", "process.exit(1);"]) {
      const outcome = await runProgram(code);
      assert.isTrue(outcome.isError, code);
      assert.include(outcome.text, "process");
    }
  });

  it("refuses timers", async () => {
    const outcome = await runProgram("await new Promise((resolve) => setTimeout(resolve, 0));");
    assert.isTrue(outcome.isError);
    assert.include(outcome.text, "setTimeout");
  });

  it("has a loader that resolves nothing", async () => {
    // `require` exists, so "no module loader" is shorthand: the loader is
    // present and provides no module at all — not a Node builtin, not a package.
    const builtin = await runProgram('return require("node:fs");');
    assert.isTrue(builtin.isError);
    assert.include(builtin.text, "doesn't provide it");

    const packageImport = await runProgram(
      'try { require("synara"); } catch (error) { return error.message; }',
    );
    assert.isFalse(packageImport.isError);
    assert.include(String(packageImport.value), "packages can't be installed here");

    const dynamicImport = await runProgram('const fs = await import("node:fs"); return fs;');
    assert.isTrue(dynamicImport.isError);
    assert.equal(builtin.hostCalls + dynamicImport.hostCalls, 0);
  });

  it("refuses every route to a compiled function", async () => {
    // A host function handed to a program is the classic escape: compiling
    // through its constructor would run code in the host realm.
    for (const code of [
      'return new Function("return typeof process")();',
      'return tools.call.constructor("return typeof process")();',
      'return tools.find.constructor("return typeof process")();',
      'return require.constructor("return typeof process")();',
      'return ({}).constructor.constructor("return typeof process")();',
      'return (function () {}).constructor("return typeof process")();',
    ]) {
      const outcome = await runProgram(code);
      assert.isTrue(outcome.isError, code);
      assert.include(outcome.text, "Function constructor is not supported");
      assert.equal(outcome.hostCalls, 0);
    }
  });

  it("shows the program a stub, never the host's own function", async () => {
    const outcome = await runProgram("return [String(tools.call), String(tools.find)];");
    assert.isFalse(outcome.isError);
    const sources = outcome.value as ReadonlyArray<string>;
    for (const source of sources) {
      // No host source text and no host scope names: the function the VM sees
      // is its own object, unrelated to the closure that dispatches calls.
      assert.include(source, "[native code]");
      for (const hostName of ["dispatch", "prepareToolValue", "invoke", "Effect", "=>"]) {
        assert.notInclude(source, hostName);
      }
    }
  });

  it("keeps the interpreter's own helpers inside the interpreter", async () => {
    // `Buffer` and `crypto` are the interpreter's implementations, not Node's:
    // they carry no file, process or socket handle. Recording what they are
    // keeps "confined" an exact claim rather than a hopeful one.
    const outcome = await runProgram(
      [
        "const bytes = crypto.getRandomValues(new Uint8Array(4));",
        "return { random: bytes.length, subtle: typeof crypto.subtle,",
        '  bufferBase64: Buffer.from("abc").toString("base64"),',
        '  bufferPrototype: Object.getPrototypeOf(Buffer.from("x")) === Uint8Array.prototype };',
      ].join("\n"),
    );
    assert.isFalse(outcome.isError);
    assert.deepEqual(outcome.value, {
      random: 4,
      subtle: "undefined",
      bufferBase64: "YWJj",
      bufferPrototype: false,
    });
    assert.equal(outcome.hostCalls, 0);
  });
});
