import { Effect } from "effect";
import {
  isShellEnvironmentHydrated,
  listLoginShellCandidates,
  mergePathEntries,
  readPathFromLaunchctl,
  readPathFromLoginShell,
} from "@synara/shared/shell";
import { createCachedLoginShellPathReader } from "@synara/shared/loginShellEnvironment";
import {
  expandHomePath as expandHomePathSync,
  resolveSynaraHomeDirectory,
} from "@synara/shared/synaraHome";

function logPathHydrationWarning(message: string, error?: unknown): void {
  console.warn(`[server] ${message}`, error instanceof Error ? error.message : (error ?? ""));
}

export function fixPath(
  options: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    readPath?: typeof readPathFromLoginShell;
    readLaunchctlPath?: typeof readPathFromLaunchctl;
    userShell?: string;
    logWarning?: (message: string, error?: unknown) => void;
  } = {},
): void {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "linux") return;

  const env = options.env ?? process.env;

  // The -ilc probe sources the whole rc (about 1s) and blocks startup; skip it when the marker proves the desktop shell already ran it.
  if (isShellEnvironmentHydrated(env)) return;

  const logWarning = options.logWarning ?? logPathHydrationWarning;

  try {
    // launchctl getenv PATH can be arbitrarily stale, so it stays a last resort behind the login-shell probe.
    const readLaunchctlFallbackPath = (): string | undefined =>
      platform === "darwin" ? (options.readLaunchctlPath ?? readPathFromLaunchctl)() : undefined;

    const readPath = options.readPath ?? createCachedLoginShellPathReader({ env, platform });

    let shellPath: string | undefined;
    for (const shell of listLoginShellCandidates(platform, env.SHELL, options.userShell)) {
      try {
        shellPath = readPath(shell);
      } catch (error) {
        logWarning(`Failed to read PATH from login shell ${shell}.`, error);
      }

      if (shellPath) {
        break;
      }
    }

    const mergedPath = mergePathEntries(
      shellPath || readLaunchctlFallbackPath(),
      env.PATH,
      platform,
    );
    if (mergedPath) {
      env.PATH = mergedPath;
    }
  } catch (error) {
    logWarning("Failed to hydrate PATH from the user environment.", error);
  }
}

export const expandHomePath = (input: string): Effect.Effect<string> =>
  Effect.succeed(expandHomePathSync(input));

export const resolveBaseDir = (raw: string | undefined): Effect.Effect<string> =>
  Effect.succeed(resolveSynaraHomeDirectory({ configuredHome: raw }));
