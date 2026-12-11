// FILE: transform-cache.ts
// Purpose: Persist one Vite plugin's transform results between CI runs.
// Layer: Web build config. Erasable TypeScript only: the CI pre-warm
//        (prewarm-transform-cache.ts) loads it directly with Node and Bun.
// Depends on: Node crypto and filesystem.

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

type TransformHandler = (
  this: unknown,
  code: string,
  id: string,
  options?: { moduleType?: string },
) => unknown;

export interface CachedTransform {
  readonly code: string;
  readonly map?: unknown;
}

export function isCachedTransform(value: unknown): value is CachedTransform {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { code?: unknown }).code === "string"
  );
}

/** Everything one entry is keyed by: the plugin's salt and what Vite passes to the hook. */
export interface TransformCacheKeyInput {
  readonly salt: string;
  readonly environment: string;
  readonly moduleType: string;
  readonly id: string;
  readonly code: string;
}

export function transformCacheKey(input: TransformCacheKeyInput): string {
  return createHash("sha256")
    .update(input.salt)
    .update("\0")
    .update(input.environment)
    .update("\0")
    .update(input.moduleType)
    .update("\0")
    .update(input.id)
    .update("\0")
    .update(input.code)
    .digest("hex");
}

export function transformCacheEntryPath(directory: string, key: string): string {
  return path.join(directory, key.slice(0, 2), `${key}.json`);
}

async function readEntry(entryPath: string): Promise<CachedTransform | undefined> {
  try {
    const cached: unknown = JSON.parse(await fs.promises.readFile(entryPath, "utf8"));
    return isCachedTransform(cached) ? cached : undefined;
  } catch {
    return undefined;
  }
}

/** The exact bytes of an entry. Every writer, the pre-warm included, uses this. */
export function serializeTransformCacheEntry(result: CachedTransform): string {
  return JSON.stringify({ code: result.code, map: result.map ?? null });
}

let writeSequence = 0;

/** Publishes an entry atomically; false when the disk write failed. */
export async function writeTransformCacheEntry(
  entryPath: string,
  result: CachedTransform,
): Promise<boolean> {
  // Rename is atomic within a directory, so a concurrent reader sees either no
  // entry or the complete one. The staging name is unique per write, so two
  // transforms of one module cannot share a partial file.
  writeSequence += 1;
  const temporaryPath = `${entryPath}.${process.pid}.${writeSequence}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(entryPath), { recursive: true });
    await fs.promises.writeFile(temporaryPath, serializeTransformCacheEntry(result));
    await fs.promises.rename(temporaryPath, entryPath);
    return true;
  } catch {
    await fs.promises.rm(temporaryPath, { force: true }).catch(() => undefined);
    return false;
  }
}

// A claim directory holds an `owner` file naming the process that compiles the
// entry. Large modules can take minutes to compile on a loaded runner, so a
// waiter keeps waiting while that process lives. The cap only bounds a claim
// whose owner cannot be checked.
const CLAIM_OWNER_FILE = "owner";
const CLAIM_POLL_MS = 40;
const OWNERLESS_CLAIM_GRACE_MS = 2_000;
const CLAIM_WAIT_CAP_MS = 5 * 60_000;
// Only compiles and waits this long are reported (ChatView.tsx, Sidebar.tsx),
// so a hosted log shows whether a lane compiled them or reused an entry.
const REPORTED_COMPILE_MS = 5_000;
const REPORTED_WAIT_MS = 1_000;

type ClaimWait = "released" | "abandoned" | "expired";

interface TransformCacheClaim {
  release(): Promise<void>;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function claimOwnerIsAlive(claimPath: string): Promise<boolean | undefined> {
  try {
    const owner: unknown = JSON.parse(
      await fs.promises.readFile(path.join(claimPath, CLAIM_OWNER_FILE), "utf8"),
    );
    const { pid, host } = owner as { pid?: unknown; host?: unknown };
    if (typeof pid !== "number" || host !== os.hostname()) return false;
    return processIsAlive(pid);
  } catch {
    // Not written yet, or the claim was just released.
    return undefined;
  }
}

async function waitForClaim(claimPath: string): Promise<ClaimWait> {
  const start = performance.now();
  while (performance.now() - start < CLAIM_WAIT_CAP_MS) {
    const alive = await claimOwnerIsAlive(claimPath);
    const exists = await fs.promises.access(claimPath).then(
      () => true,
      () => false,
    );
    if (!exists) return "released";
    if (alive === false) return "abandoned";
    // The owner writes its file right after creating the claim. A claim that
    // stays without one lost its process in between.
    if (alive === undefined && performance.now() - start > OWNERLESS_CLAIM_GRACE_MS) {
      return "abandoned";
    }
    await delay(CLAIM_POLL_MS);
  }
  return "expired";
}

/**
 * Takes the claim on one entry without waiting: "busy" while another live or
 * unchecked process holds it, "unavailable" when the directory cannot be used.
 * The claim names this process, so a waiter takes it over once we exit.
 */
export async function tryClaimTransformCacheEntry(
  entryPath: string,
): Promise<TransformCacheClaim | "busy" | "unavailable"> {
  const claimPath = `${entryPath}.lock`;
  try {
    await fs.promises.mkdir(path.dirname(entryPath), { recursive: true });
  } catch {
    return "unavailable";
  }
  try {
    await fs.promises.mkdir(claimPath);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EEXIST" ? "busy" : "unavailable";
  }
  await fs.promises
    .writeFile(
      path.join(claimPath, CLAIM_OWNER_FILE),
      JSON.stringify({ pid: process.pid, host: os.hostname() }),
    )
    .catch(() => undefined);
  // Only once: a second release could remove the next owner's claim.
  let released: Promise<void> | undefined;
  return {
    release: () =>
      (released ??= fs.promises.rm(claimPath, { recursive: true, force: true }).then(
        () => undefined,
        () => undefined,
      )),
  };
}

function report(message: string): void {
  process.stderr.write(`[transform-cache] ${message}\n`);
}

const seconds = (milliseconds: number) => (milliseconds / 1000).toFixed(1);

// Paired browser processes and the CI pre-warm coordinate. A failed writer or
// unavailable directory falls back to an independent transform, and a claim
// whose owner is gone is taken over.
async function compileWithClaim(entryPath: string, label: string, compile: () => Promise<unknown>) {
  const claimPath = `${entryPath}.lock`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const claim = await tryClaimTransformCacheEntry(entryPath);
    if (claim === "unavailable") return compile();
    if (claim === "busy") {
      const started = performance.now();
      const wait = await waitForClaim(claimPath);
      const shared = await readEntry(entryPath);
      const waited = performance.now() - started;
      if (waited >= REPORTED_WAIT_MS) {
        report(
          `${label}: waited ${seconds(waited)} s for another process; ${shared ? "reused its entry" : "compiling here"}`,
        );
      }
      if (shared) return shared;
      if (wait === "expired") return compile();
      // The owner exited, or released without publishing (the pre-warm does
      // that for a module it cannot reproduce exactly). Claim again, so only
      // one of the waiting processes compiles it and the other waits.
      if (wait === "abandoned") {
        await fs.promises.rm(claimPath, { recursive: true, force: true }).catch(() => undefined);
      }
      continue;
    }
    try {
      // The other process may have published an entry before we took the claim.
      return (await readEntry(entryPath)) ?? (await compile());
    } finally {
      await claim.release();
    }
  }
  return compile();
}

function environmentName(context: unknown): string {
  const name = (context as { environment?: { name?: unknown } } | undefined)?.environment?.name;
  return typeof name === "string" ? name : "";
}

/**
 * Wraps `plugin.transform` so an unchanged module reuses its previous output.
 *
 * The transform must be a pure function of its inputs. An entry is keyed by
 * `salt` (everything that changes the output without changing the module:
 * lockfile, plugin options), the Vite environment, the module type, the module
 * id and the exact input code. A changed module never matches an older entry,
 * and an unreadable or malformed entry is recomputed, never trusted.
 */
export function withTransformCache<T extends { readonly name: string; transform?: unknown }>(
  plugin: T,
  options: {
    readonly directory: string;
    readonly salt: string;
    readonly coordinateWrites?: boolean;
  },
): T {
  const hook = plugin.transform as { handler?: unknown } | null | undefined;
  if (typeof hook !== "object" || hook === null || typeof hook.handler !== "function") {
    throw new Error(`Plugin ${plugin.name} has no object transform hook to cache.`);
  }
  const handler = hook.handler as TransformHandler;

  const cachedHandler: TransformHandler = async function (code, id, hookOptions) {
    const key = transformCacheKey({
      salt: options.salt,
      environment: environmentName(this),
      moduleType: hookOptions?.moduleType ?? "",
      id,
      code,
    });
    const entryPath = transformCacheEntryPath(options.directory, key);
    const cached = await readEntry(entryPath);
    if (cached) return cached;

    const label = path.relative(process.cwd(), id) || id;
    const compile = async () => {
      const started = performance.now();
      const result = await handler.call(this, code, id, hookOptions);
      const elapsed = performance.now() - started;
      if (elapsed >= REPORTED_COMPILE_MS) report(`${label}: compiled in ${seconds(elapsed)} s`);
      // Only complete code results are stored; "no change" stays a cheap rerun.
      // The caller can use the compiled module even if disk caching fails.
      if (isCachedTransform(result)) await writeTransformCacheEntry(entryPath, result);
      return result;
    };
    return options.coordinateWrites ? compileWithClaim(entryPath, label, compile) : compile();
  };

  // The plugin mutates `transform.filter` on this same object after the config
  // resolves, so replace the handler in place instead of copying the hook.
  hook.handler = cachedHandler;
  return plugin;
}
