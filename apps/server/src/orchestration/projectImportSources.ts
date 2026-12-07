// FILE: projectImportSources.ts
// Purpose: Resolve every Codex/Claude account (provider instance) into the local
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
import {
  ambientClaudeConfigDir,
  claudeConfigDirForEnvironment,
  claudeHistoricalSessionEnvironment,
} from "../provider/claudeSessionStore";
import { canonicalImportPath, importPathIdentity } from "./projectImportPaths";
import { resolveCodexProjectImportHome } from "../provider/codexProjectImport";

export interface ProjectImportSource {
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
  /** Environment the account's Codex/Claude runtime is launched with. */
  readonly environment: NodeJS.ProcessEnv;
  /**
   * Claude accounts whose config dir differs from the server process's own must
   * be read through a child process: the SDK only reads process.env.
   */
  readonly claudeEnvironment?: NodeJS.ProcessEnv;
  readonly claudeConfigDir?: string;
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
  return source.provider === "codex"
    ? resolveCodexProjectImportHome({
        env: source.environment,
        ...(source.codexHomePath ? { homePath: source.codexHomePath } : {}),
      })
    : canonicalImportPath(source.claudeConfigDir ?? ambientClaudeConfigDir());
}

/** A store path in display form, with the user's home directory shown as `~`. */
export function displayProjectImportPath(value: string, homeDir: string = homedir()): string {
  if (!homeDir || !isWorkspaceRootWithin(value, homeDir, { platform: process.platform })) {
    return value;
  }
  const relative = nodePath.relative(homeDir, value);
  return relative ? `~${nodePath.sep}${relative}` : "~";
}
