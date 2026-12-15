import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";

import { transformCacheSalt } from "./compiler-cache-key.ts";
import {
  isCachedTransform,
  serializeTransformCacheEntry,
  transformCacheEntryPath,
  transformCacheKey,
  tryClaimTransformCacheEntry,
  writeTransformCacheEntry,
} from "./transform-cache.ts";

const webRoot = path.resolve(import.meta.dirname, "..");

export const PREWARM_MODULES = ["src/components/ChatView.tsx", "src/components/Sidebar.tsx"];
const CANARY_MODULE = "src/components/BranchToolbar.tsx";
const CHILD_TIMEOUT_MS = 150_000;

export function prewarmEntryPath(directory: string, id: string, code: string): string {
  const env = { ...process.env, NODE_ENV: process.env.NODE_ENV ?? "test" };
  const salt = transformCacheSalt({ productionBuild: false, buildSourcemap: false, env });
  const key = transformCacheKey({ salt, environment: "client", moduleType: "tsx", id, code });
  return transformCacheEntryPath(directory, key);
}

export async function loadCompiler(): Promise<(id: string, code: string) => Promise<string>> {
  const { createReactCompilerPlugin } = await import("./react-compiler-plugin.mjs");
  const plugin = (await createReactCompilerPlugin()) as unknown as {
    configResolved(config: unknown): void;
    applyToEnvironment(environment: unknown): boolean;
    transform: { handler(this: unknown, code: string, id: string, options: unknown): unknown };
  };
  plugin.configResolved({});
  if (!plugin.applyToEnvironment({ name: "client", config: { consumer: "client" } }))
    throw new Error("The compiler plugin does not apply to the client environment.");
  const context = {
    environment: { name: "client" },
    error(failure: { message?: unknown }): never {
      throw new Error(String(failure.message));
    },
  };
  return async (id, code) => {
    const result: unknown = await plugin.transform.handler.call(context, code, id, {
      moduleType: "tsx",
    });
    return isCachedTransform(result) ? serializeTransformCacheEntry(result) : "null";
  };
}

/**
 * A lane only pre-warms a module its restored cache holds an older compile of
 * (found by the source map), so a lane that never loads it does not pay for it.
 */
async function loadedByThisLane(directory: string, ids: readonly string[]): Promise<Set<string>> {
  const names = await fs.promises.readdir(directory, { recursive: true }).catch(() => []);
  const found = new Set<string>();
  for (const name of names.filter((entry) => entry.endsWith(".json"))) {
    const file = path.join(directory, name);
    if ((await fs.promises.stat(file)).size < 100_000) continue;
    const entry = await fs.promises.readFile(file, "utf8");
    for (const id of ids) {
      if (entry.includes(`"sources":[${JSON.stringify(path.basename(id))}]`)) found.add(id);
    }
    if (found.size === ids.length) break;
  }
  return found;
}

const log = (line: string) =>
  process.stdout.write(
    process.env.GITHUB_ACTIONS === "true" && line.startsWith("warning: ")
      ? `::warning title=React Compiler pre-warm::${line.slice(9)}\n`
      : `[prewarm] ${line}\n`,
  );

async function prewarm(directory: string): Promise<void> {
  const started = performance.now();
  const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;
  const missing = [];
  for (const module of PREWARM_MODULES) {
    const id = path.join(webRoot, module);
    const code = await fs.promises.readFile(id, "utf8");
    const entryPath = prewarmEntryPath(directory, id, code);
    if (fs.existsSync(entryPath)) log(`${module}: already cached`);
    else missing.push({ module, id, code, entryPath });
  }
  if (missing.length === 0) return;
  const loaded = await loadedByThisLane(
    directory,
    missing.map(({ id }) => id),
  );
  const claimed = [];
  for (const planned of missing) {
    if (!loaded.has(planned.id)) {
      log(`${planned.module}: skipped, this lane's cache never held it`);
      continue;
    }
    const claim = await tryClaimTransformCacheEntry(planned.entryPath);
    if (typeof claim === "string") log(`${planned.module}: skipped, its claim is ${claim}`);
    else claimed.push({ ...planned, claim });
  }
  if (claimed.length === 0) return;

  try {
    const canary = { id: path.join(webRoot, CANARY_MODULE), code: "" };
    canary.code = await fs.promises.readFile(canary.id, "utf8");
    const child = spawn(
      process.env.SYNARA_PREWARM_BUN ?? "bun",
      [import.meta.filename, "--child"],
      {
        cwd: webRoot,
        // JavaScriptCore sizes its heap from the machine's memory: ChatView.tsx
        // peaked at 16 GB on a 48 GB Mac, and at 6.7 GB with this, no slower.
        env: { ...process.env, BUN_JSC_forceRAMSize: String(3 * 1024 ** 3) },
        stdio: ["pipe", "pipe", "inherit"],
      },
    );
    const exited = new Promise<string>((resolve) => {
      child.on("error", (error) => resolve(String(error)));
      child.on("exit", (code, signal) => resolve(signal ?? `code ${code}`));
    });
    const timer = setTimeout(() => {
      log(
        `warning: Bun did not finish in ${CHILD_TIMEOUT_MS / 1000} s; the tests compile the rest.`,
      );
      child.kill("SIGKILL");
    }, CHILD_TIMEOUT_MS);
    child.stdin.on("error", () => undefined);
    child.stdin.end(JSON.stringify([canary, ...claimed.map(({ id, code }) => ({ id, code }))]));
    const expected = loadCompiler().then((compile) => compile(canary.id, canary.code));
    expected.catch(() => undefined);
    log(`compiling ${claimed.map(({ module }) => module).join(", ")} with Bun`);

    let index = -1;
    for await (const line of createInterface({ input: child.stdout })) {
      if (index === -1) {
        const nodeEntry = await expected.catch((error: unknown) => `Node failed: ${error}`);
        if (line !== nodeEntry) {
          log(`warning: Bun and Node compile ${CANARY_MODULE} differently; nothing is published.`);
          child.kill("SIGKILL");
          break;
        }
      } else {
        const { module, entryPath, claim } = claimed[index]!;
        const entry: unknown = JSON.parse(line);
        if (isCachedTransform(entry) && (await writeTransformCacheEntry(entryPath, entry))) {
          log(`${module}: published after ${elapsed()}`);
        }
        await claim.release();
      }
      index += 1;
    }
    clearTimeout(timer);
    child.stdout.destroy();
    const status = await exited;
    if (status !== "code 0" && !child.killed) log(`warning: the Bun child ended with ${status}.`);
  } finally {
    await Promise.all(claimed.map(({ claim }) => claim.release()));
    log(`done after ${elapsed()}`);
  }
}

async function child(): Promise<void> {
  // stdout carries only entries.
  console.log = console.error;
  const modules = JSON.parse(await text(process.stdin)) as { id: string; code: string }[];
  const compile = await loadCompiler();
  for (const { id, code } of modules) {
    const entry = `${await compile(id, code)}\n`;
    // Flush before the next compile blocks the event loop, so it is published now.
    await new Promise((resolve) => process.stdout.write(entry, resolve));
  }
}

if (import.meta.main) {
  try {
    if (process.argv[2] === "--child") await child();
    else {
      const directory = process.env.SYNARA_WEB_TRANSFORM_CACHE_DIR?.trim();
      process.chdir(webRoot);
      if (directory) await prewarm(path.resolve(webRoot, directory));
    }
  } catch (error) {
    if (process.argv[2] === "--child") throw error;
    log(`warning: ${String(error)}`);
  }
}
