// FILE: engine.ts
// Purpose: Finds the Hex native helper that runs on-device transcription, and
//          reports why dictation is unavailable when it cannot be found.
// Layer: Vendored speech engine resolution
// Exports: resolveHexEngine, probeHexEngine, hexSupportDirectory, hexSettingsPath

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { executableCandidates, isExecutableFile } from "@synara/shared/executable";
import { signalOwnedChildProcess, spawnProcess } from "@synara/shared/processRuntime";

/** Environment variable a packaged app uses to point at its bundled helper. */
export const HEX_ENGINE_PATH_ENV = "SYNARA_HEX_ENGINE";
/** Hex's own override for the directory holding its settings and models. */
export const HEX_SUPPORT_DIR_ENV = "HEX_APPLICATION_SUPPORT_DIR";

export type HexEngineSource = "explicit" | "env" | "bundled" | "path";

export interface HexEngineResolution {
  readonly available: boolean;
  readonly command: readonly [string, ...string[]] | null;
  readonly executable: string | null;
  readonly source: HexEngineSource | null;
  readonly reason: "ok" | "not-found" | "not-executable";
  /** Every path resolution considered, so an unavailable message can be exact. */
  readonly searched: readonly string[];
}

export interface ResolveHexEngineOptions {
  /** A path from Synara settings; wins over every other source. */
  readonly explicitPath?: string | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** A packaged app's resource directory holding `hex/<executable>`. */
  readonly bundledDirectory?: string | null;
  readonly platform?: NodeJS.Platform;
}

const executableName = (platform: NodeJS.Platform): string =>
  platform === "win32" ? "hex.exe" : "hex";

/**
 * Resolves the helper in the order a user would expect: an explicit setting,
 * the environment a packaged app injects, the app bundle, then PATH.
 * Resolution never spawns; `probeHexEngine` proves the binary runs.
 */
export function resolveHexEngine(options: ResolveHexEngineOptions = {}): HexEngineResolution {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const name = executableName(platform);
  const searched: string[] = [];
  const candidates: Array<{ path: string; source: HexEngineSource }> = [];

  const explicit = options.explicitPath?.trim();
  if (explicit) {
    const resolved = resolve(explicit);
    searched.push(resolved);
    candidates.push({ path: resolved, source: "explicit" });
  }
  const fromEnv = env[HEX_ENGINE_PATH_ENV]?.trim();
  if (fromEnv) {
    const resolved = resolve(fromEnv);
    searched.push(resolved);
    candidates.push({ path: resolved, source: "env" });
  }
  if (options.bundledDirectory) {
    const bundled = join(options.bundledDirectory, name);
    searched.push(bundled);
    candidates.push({ path: bundled, source: "bundled" });
  }
  // A relative PATH entry could select a helper from the open repository.
  for (const candidate of executableCandidates(name, { platform, env })) {
    if (!isAbsolute(candidate.directory) || !isExecutableFile(candidate.path, { platform, env }))
      continue;
    searched.push(candidate.path);
    candidates.push({ path: candidate.path, source: "path" });
    break;
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate.path, { platform, env })) {
      return {
        available: true,
        command: [candidate.path, "service", "--embedded"],
        executable: candidate.path,
        source: candidate.source,
        reason: "ok",
        searched,
      };
    }
  }

  return {
    available: false,
    command: null,
    executable: null,
    source: null,
    reason: candidates.length > 0 ? "not-executable" : "not-found",
    searched,
  };
}

export interface HexEngineProbe {
  readonly ok: boolean;
  readonly version: string | null;
  readonly detail: string | null;
}

/** Runs `hex --version` once so a broken helper is reported as unavailable. */
export async function probeHexEngine(
  command: readonly [string, ...string[]],
  options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<HexEngineProbe> {
  const [executable] = command;
  return new Promise<HexEngineProbe>((resolveProbe) => {
    if (options.signal?.aborted) {
      resolveProbe({ ok: false, version: null, detail: "hex probe cancelled" });
      return;
    }
    let settled = false;
    let stopped: string | null = null;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: HexEngineProbe) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      clearTimeout(stopTimer);
      options.signal?.removeEventListener("abort", cancel);
      resolveProbe(result);
    };
    let child: ReturnType<typeof spawnProcess>;
    try {
      child = spawnProcess(executable, ["--version"], {
        stdio: ["ignore", "pipe", "pipe"],
        requireExecutable: true,
      });
    } catch (error) {
      resolveProbe({ ok: false, version: null, detail: describeError(error) });
      return;
    }
    // Drain both pipes even if a broken helper is noisy.
    child.stderr?.resume();
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output = `${output}${chunk.toString("utf8")}`.slice(0, 4096);
    });
    child.once("error", (error: Error) => {
      finish({ ok: false, version: null, detail: describeError(error) });
    });
    child.once("close", (code: number | null) => {
      if (stopped) return finish({ ok: false, version: null, detail: stopped });
      const version = output.match(/\bhex\s+(\d+\.\d+\.\d+)\b/u)?.[1] ?? null;
      finish(
        code === 0 && version
          ? { ok: true, version, detail: null }
          : {
              ok: false,
              version,
              detail: output.trim() || `hex --version exited with ${code ?? "no code"}`,
            },
      );
    });
    const stop = (reason: string) => {
      if (stopped || settled) return;
      stopped = reason;
      stopTimer = setTimeout(
        () => finish({ ok: false, version: null, detail: reason + " (exit unconfirmed)" }),
        1000,
      );
      // Do not wait for inherited pipes held by another process.
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        signalOwnedChildProcess(child, "SIGKILL");
      }
    };
    const cancel = () => stop("hex probe cancelled");
    const timer = setTimeout(() => stop("hex --version timed out"), options.timeoutMs ?? 5_000);
    options.signal?.addEventListener("abort", cancel, { once: true });
    timer.unref?.();
  });
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The directory Hex reads its settings from and downloads models into.
 * Synara owns one under its own state directory so dictation never rewrites a
 * Hex desktop user's settings, and model files never land in a repository or
 * an app bundle.
 */
export interface HexEngineVerification {
  /** SHA-256 of the executable actually being run. */
  readonly sha256: string;
  /** True when it is byte-identical to the artifact this build pins. */
  readonly matchesPinnedArtifact: boolean;
  /** The version the pinned artifact carries, so a mismatch can be named. */
  readonly pinnedVersion: string | null;
}

/**
 * Hashes the helper before Synara runs it. A resolved path is not proof of
 * provenance: `PATH`, an environment variable, or a settings path can point at
 * any binary, so the digest is compared to the release this build pins and the
 * result is reported instead of assumed.
 */
export async function verifyHexEngineBinary(
  executable: string,
  artifact: { readonly sha256: string; readonly executableSha256?: string } | null,
  pinnedVersion: string | null,
): Promise<HexEngineVerification> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(executable)) {
    hash.update(chunk);
  }
  const sha256 = hash.digest("hex");
  const pinnedSha256 = artifact?.executableSha256 ?? artifact?.sha256;
  return {
    sha256,
    matchesPinnedArtifact: pinnedSha256 === sha256,
    pinnedVersion,
  };
}

export function hexSupportDirectory(stateDirectory: string): string {
  return join(resolve(stateDirectory), "hex");
}

export function hexSettingsPath(supportDirectory: string): string {
  return join(supportDirectory, "settings.json");
}

export function hexModelsDirectory(supportDirectory: string): string {
  return join(supportDirectory, "models");
}

/** The directory a packaged app keeps its bundled helper in. */
export function bundledEngineDirectory(resourceDirectory: string): string {
  return join(resourceDirectory, "hex");
}

/** Used by engine tests and packaging notes; the helper lives beside its bundle. */
export function engineBundleParent(executable: string): string {
  return dirname(executable);
}
