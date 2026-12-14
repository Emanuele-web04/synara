// FILE: projectImportSources.ts
// Purpose: Resolve every supported account (provider instance) into the local
//          storage project import scans, using the same account environment the
//          runtime launches that account with.
// Layer: Server orchestration (project import)

import { homedir } from "node:os";
import nodePath from "node:path";

import type {
  ProjectImportProvider,
  ProviderInstanceId,
  ProviderStartOptions,
  ServerSettings,
} from "@synara/contracts";
import {
  deriveProviderInstances,
  providerStartOptionsFromInstance,
  type ResolvedProviderInstance,
} from "@synara/shared/providerInstances";
import { isWorkspaceRootWithin } from "@synara/shared/threadWorkspace";

import { withoutInheritedCodexImportHome } from "../codexHomePaths";
import { expandProviderAccountHomePath } from "../providerAccountHomePath";
import {
  ambientClaudeConfigDir,
  claudeConfigDirForEnvironment,
  claudeHistoricalSessionEnvironment,
} from "../provider/claudeSessionStore";
import { canonicalImportPath, importPathIdentity } from "./projectImportPaths";
import { resolveCodexProjectImportHome } from "../provider/codexProjectImport";
import { devinStorePathForEnvironment } from "../provider/devinSessionHistory";
import {
  buildProviderProcessEnv,
  normalizeProviderProcessEnvironment,
  providerHomeEnvironment,
  providerIsolatedHomePath,
} from "../provider/providerProcessEnv";

import { defaultPiSdkAgentDir, makePiStoragePaths } from "../provider/piStoragePaths";
import { resolveOmpAgentDir } from "../provider/acp/OmpAcpSupport";

export interface ProjectImportSource {
  readonly transcriptStore?: string;
  readonly provider: ProjectImportProvider;
  readonly instanceId: ProviderInstanceId;
  readonly isDefault: boolean;
  /** Disabled non-default accounts are listed but never scanned or imported from. */
  readonly enabled: boolean;
  /** Display name of a non-default account. */
  readonly accountLabel?: string;
  /** Display name of every account, default included. */
  readonly displayName: string;
  /** Settings-derived launch options for this account. */
  readonly providerOptions: ProviderStartOptions | undefined;
  /** Codex account home override; history lives in this (base) home. */
  readonly codexHomePath?: string;
  /** Account environment used to resolve the history store. */
  readonly environment: NodeJS.ProcessEnv;
  /**
   * Claude accounts whose config dir differs from the server process's own must
   * be read through a child process: the SDK only reads process.env.
   */
  readonly claudeEnvironment?: NodeJS.ProcessEnv;
  readonly claudeConfigDir?: string;
  readonly exportDir?: string;
}

/**
 * Default accounts first, so a store shared by several accounts is attributed to
 * the default. Every account is returned; `enabled` tells callers which ones may
 * be scanned. A disabled default stays usable for listing (import refuses it
 * with a clear error).
 */
export function resolveProjectImportSources(
  settings: ServerSettings,
  providers: ReadonlyArray<ProjectImportProvider>,
  paths: { readonly homeDir?: string | undefined; readonly stateDir?: string | undefined } = {},
): ReadonlyArray<ProjectImportSource> {
  const requested = new Set<string>(providers);
  const instances = deriveProviderInstances(settings)
    .filter((instance): instance is typeof instance & { driver: ProjectImportProvider } =>
      requested.has(instance.driver),
    )
    .toSorted(
      (left, right) =>
        providers.indexOf(left.driver) - providers.indexOf(right.driver) ||
        Number(right.isDefault) - Number(left.isDefault),
    );
  return instances.map(projectImportSourceFor(paths));
}

/** Accounts whose store may be read: every enabled account and each default. */
export function isScannableProjectImportSource(source: ProjectImportSource): boolean {
  return source.enabled || source.isDefault;
}

function projectImportSourceFor(paths: {
  readonly homeDir?: string | undefined;
  readonly stateDir?: string | undefined;
}) {
  return (
    instance: ResolvedProviderInstance & { readonly driver: ProjectImportProvider },
  ): ProjectImportSource => {
    const providerOptions = providerStartOptionsFromInstance(instance);
    const base = {
      instanceId: instance.instanceId,
      isDefault: instance.isDefault,
      enabled: instance.enabled,
      ...(instance.isDefault ? {} : { accountLabel: instance.displayName }),
      displayName: instance.displayName,
      providerOptions,
    };
    if (instance.driver === "codex") {
      const codex = providerOptions?.codex;
      const source: ProjectImportSource = {
        ...base,
        provider: "codex",
        environment: { ...withoutInheritedCodexImportHome(process.env), ...codex?.environment },
      };
      return codex?.homePath ? { ...source, codexHomePath: codex.homePath } : source;
    }
    if (instance.driver === "devin") {
      const platform = process.platform;
      const selected = normalizeProviderProcessEnvironment(
        providerOptions?.devin?.environment ?? {},
        platform,
      );
      const selectedHome = selected.HOME?.trim() || selected.USERPROFILE?.trim();
      const home = selectedHome
        ? expandProviderAccountHomePath(selectedHome, paths.homeDir)
        : instance.isDefault
          ? undefined
          : providerIsolatedHomePath({
              driver: "devin",
              instanceId: instance.instanceId,
              homeDir: paths.homeDir,
              isolationRootDir: paths.stateDir,
              platform,
            });
      // A private account's data root must not fall back to an ambient XDG
      // or AppData directory, even before sign-in has saved that account's paths.
      const locations = home
        ? providerHomeEnvironment(home, platform)
        : normalizeProviderProcessEnvironment(process.env, platform);
      return {
        ...base,
        provider: "devin",
        environment: {
          HOME: home ?? locations.HOME,
          USERPROFILE: locations.USERPROFILE,
          XDG_DATA_HOME: selected.XDG_DATA_HOME?.trim() || locations.XDG_DATA_HOME,
          LOCALAPPDATA: selected.LOCALAPPDATA?.trim() || locations.LOCALAPPDATA,
        },
      };
    }
    if (instance.driver !== "claudeAgent") {
      return {
        ...base,
        provider: instance.driver,
        environment: {},
        transcriptStore: transcriptStore(
          instance.driver,
          instance.instanceId,
          providerOptions,
          paths,
        ),
        exportDir: nodePath.join(
          paths.stateDir ?? paths.homeDir ?? homedir(),
          "project-import",
          instance.driver,
          instance.instanceId,
        ),
      };
    }
    const claudeEnvironment = claudeHistoricalSessionEnvironment(providerOptions, {
      ...(paths.homeDir ? { homeDir: paths.homeDir } : {}),
      ...(paths.stateDir ? { isolationRootDir: paths.stateDir } : {}),
      ...(instance.isDefault ? {} : { providerInstanceId: instance.instanceId }),
    });
    const environment = claudeEnvironment ?? process.env;
    const configDir = claudeConfigDirForEnvironment(environment);
    const source: ProjectImportSource = {
      ...base,
      provider: "claudeAgent",
      environment,
      claudeConfigDir: configDir,
    };
    return configDir === ambientClaudeConfigDir() || !claudeEnvironment
      ? source
      : { ...source, claudeEnvironment };
  };
}

/** An account and the canonical store it reads; null when that could not be resolved. */
export interface ProjectImportAccountStore {
  readonly source: ProjectImportSource;
  readonly home: string | null;
}

/**
 * The accounts a copy of a conversation found in `sourceInstanceId` can continue
 * with, that account first. Claude Code: every other enabled Claude Code account,
 * because the copy can move into its store. Codex: only enabled accounts reading
 * the same store, because a Codex copy cannot leave the store it was forked in.
 */
export function projectImportDestinations(
  stores: ReadonlyArray<ProjectImportAccountStore>,
  sourceInstanceId: string,
): ReadonlyArray<ProjectImportSource> {
  const own = stores.find((store) => store.source.instanceId === sourceInstanceId);
  if (!own) return [];
  const ownStore = own.home === null ? null : importPathIdentity(own.home);
  return [
    own.source,
    ...stores
      .filter(
        (store) =>
          store !== own &&
          store.source.provider === own.source.provider &&
          store.source.enabled &&
          store.home !== null &&
          (store.source.provider === "claudeAgent" ||
            (ownStore !== null && importPathIdentity(store.home) === ownStore)),
      )
      .map((store) => store.source),
  ];
}

/** Every account with its store, resolved concurrently; an unreadable store is null. */
export function resolveProjectImportAccountStores(
  sources: ReadonlyArray<ProjectImportSource>,
): Promise<ReadonlyArray<ProjectImportAccountStore>> {
  return Promise.all(
    sources.map(async (source) => ({
      source,
      home: await resolveProjectImportSourceHome(source).catch(() => null),
    })),
  );
}

/** The storage identity a source was discovered from; import revalidates it. */
export function resolveProjectImportSourceHome(source: ProjectImportSource): Promise<string> {
  if (source.transcriptStore) return canonicalImportPath(source.transcriptStore);
  if (source.provider === "codex") {
    return resolveCodexProjectImportHome({
      env: source.environment,
      ...(source.codexHomePath ? { homePath: source.codexHomePath } : {}),
    });
  }
  if (source.provider === "devin") {
    return canonicalImportPath(devinStorePathForEnvironment(source.environment));
  }
  return canonicalImportPath(source.claudeConfigDir ?? ambientClaudeConfigDir());
}

/** A store path in display form, with the user's home directory shown as `~`. */
export function displayProjectImportPath(value: string, homeDir: string = homedir()): string {
  if (!homeDir || !isWorkspaceRootWithin(value, homeDir, { platform: process.platform })) {
    return value;
  }
  const relative = nodePath.relative(homeDir, value);
  return relative ? `~${nodePath.sep}${relative}` : "~";
}

// Resolve paths without creating account directories or inheriting a different account's store.
function transcriptStore(
  driver: Exclude<ProjectImportProvider, "codex" | "claudeAgent" | "devin">,
  instanceId: ProviderInstanceId,
  options: ProviderStartOptions | undefined,
  paths: { homeDir?: string | undefined; stateDir?: string | undefined },
) {
  const homeDir = paths.homeDir ?? homedir();
  const environment = options?.[driver]?.environment;
  const account = { instanceId, homeDir, isolationRootDir: paths.stateDir, environment };
  if (driver === "pi") {
    const pi = makePiStoragePaths({
      ...account,
      stateDir: paths.stateDir,
      agentDir: options?.pi?.agentDir,
      sdkAgentDir: defaultPiSdkAgentDir(process.env, homeDir),
    });
    return (
      pi.sessionDir ||
      process.env.PI_CODING_AGENT_SESSION_DIR?.trim() ||
      nodePath.join(pi.agentDir, "sessions")
    );
  }
  if (driver === "omp") {
    return nodePath.join(
      resolveOmpAgentDir({
        ...account,
        ...(options?.omp?.agentDir ? { agentDir: options.omp.agentDir } : {}),
        skipHomePreparation: true,
      }),
      "sessions",
    );
  }
  if (driver === "droid") {
    const home = environment?.HOME?.trim() || environment?.USERPROFILE?.trim() || homeDir;
    return nodePath.join(home, ".factory", "sessions");
  }
  const env = buildProviderProcessEnv({ ...account, driver, skipHomePreparation: true });
  const home = env === process.env ? homeDir : env.HOME || env.USERPROFILE || homeDir;
  switch (driver) {
    case "opencode": {
      const data = env.XDG_DATA_HOME?.trim() || nodePath.join(home, ".local", "share");
      return nodePath.resolve(data, "opencode", env.OPENCODE_DB?.trim() || "opencode.db");
    }
    case "cursor":
      return nodePath.join(
        env.CURSOR_DATA_DIR?.trim() ||
          env.CURSOR_CONFIG_DIR?.trim() ||
          nodePath.join(home, ".cursor"),
        "projects",
      );
    case "grok":
      return nodePath.join(env.GROK_HOME?.trim() || nodePath.join(home, ".grok"), "sessions");
    case "antigravity":
      return nodePath.join(home, ".gemini", "antigravity-cli", "brain");
  }
}
