import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

import { transformCacheSalt } from "./compiler-cache-key";
import { loadCompiler, prewarmEntryPath } from "./prewarm-transform-cache";
import { createReactCompilerPlugin } from "./react-compiler-plugin.mjs";
import { withTransformCache } from "./transform-cache";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

// A pre-warmed entry that differs in key or bytes from the browser lane's own
// would be silently ignored or, worse, served in place of the real compile.
it("writes the entry a browser test's compile writes, at the same key", async () => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "synara-prewarm-"));
  roots.push(directory);
  const id = path.join(import.meta.dirname, "fixture-prewarm.tsx");
  const code = [
    'import { useState } from "react";',
    "export function Counter({ step }: { step: number }) {",
    "  const [count, setCount] = useState(0);",
    "  return <button onClick={() => setCount(count + step)}>{count}</button>;",
    "}",
  ].join("\n");

  // The browser lane: the plugin wrapped as react-compiler-vite.ts wraps it.
  const plugin = (await createReactCompilerPlugin()) as unknown as {
    readonly name: string;
    configResolved(config: unknown): void;
    applyToEnvironment(environment: unknown): boolean;
    transform: { handler(this: unknown, code: string, id: string, options: unknown): unknown };
  };
  plugin.configResolved({});
  plugin.applyToEnvironment({ name: "client", config: { consumer: "client" } });
  withTransformCache(plugin, {
    directory,
    salt: transformCacheSalt({ productionBuild: false, buildSourcemap: false }),
  });
  await plugin.transform.handler.call({ environment: { name: "client" } }, code, id, {
    moduleType: "tsx",
  });

  const written = await fs.readFile(prewarmEntryPath(directory, id, code), "utf8");
  expect(written).toContain("react/compiler-runtime");
  expect(await (await loadCompiler())(id, code)).toBe(written);
}, 60_000);
