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
  readonly accountLabel?: string;
  readonly displayName: string;
  readonly providerOptions: ProviderStartOptions | undefined;
  readonly codexHomePath?: string;
  readonly environment: NodeJS.ProcessEnv;
  /** Claude accounts with a different config dir must be read through a child process because the SDK only reads process.env. */
  readonly claudeEnvironment?: NodeJS.ProcessEnv;
  readonly claudeConfigDir?: string;
}

/** Default accounts come first so a shared store is attributed to the default; a disabled default stays listable but import refuses it. */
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

export interface ProjectImportAccountStore {
  readonly source: ProjectImportSource;
  readonly home: string | null;
}

/** A Claude copy can move into any other enabled Claude account's store; a Codex copy cannot leave the store it was forked in. */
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

export function resolveProjectImportSourceHome(source: ProjectImportSource): Promise<string> {
  return source.provider === "codex"
    ? resolveCodexProjectImportHome({
        env: source.environment,
        ...(source.codexHomePath ? { homePath: source.codexHomePath } : {}),
      })
    : canonicalImportPath(source.claudeConfigDir ?? ambientClaudeConfigDir());
}

export function displayProjectImportPath(value: string, homeDir: string = homedir()): string {
  if (!homeDir || !isWorkspaceRootWithin(value, homeDir, { platform: process.platform })) {
    return value;
  }
  const relative = nodePath.relative(homeDir, value);
  return relative ? `~${nodePath.sep}${relative}` : "~";
}
