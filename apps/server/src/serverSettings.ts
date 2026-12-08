/**
 * ServerSettings - Server-authoritative settings persistence.
 *
 * Owns settings that affect server-side behavior. The web app can continue to
 * keep UI-only preferences in local storage while these values become durable
 * and process-authoritative on the server.
 */
import { isDeepStrictEqual } from "node:util";

import {
  type CodexAccountConfig,
  DEFAULT_CODEX_ACCOUNT_ID,
  DEFAULT_DROID_GIT_TEXT_GENERATION_MODEL,
  DEFAULT_GIT_TEXT_GENERATION_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_SERVER_SETTINGS,
  type ModelSelection,
  type GitTextGenerationProvider,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderInstanceEnvironmentVariable,
  ServerSettings,
  ServerSettingsError,
  type ProviderKind,
  type ServerSettingsPatch,
  type ServerSettingsView,
  type ServerUpdateSettingsInput,
  type ServerUpdateSettingsResult,
  type SupportedAccountProvider,
} from "@synara/contracts";
import type { DeepPartial } from "@synara/shared/Struct";
import {
  deriveProviderInstanceConfigMap,
  deriveProviderInstances,
  type ResolvedProviderInstance,
  resolveModelSelectionInstanceId,
} from "@synara/shared/providerInstances";
import {
  applyServerSettingsPatch,
  settingsChangedBeyondNewThreadDefaults,
} from "@synara/shared/serverSettings";
import {
  Cause,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Path,
  PubSub,
  Ref,
  Schema,
  SchemaIssue,
  Scope,
  ServiceMap,
  Stream,
} from "effect";
import * as Semaphore from "effect/Semaphore";
import { writeFileStringAtomically } from "./atomicWrite";
import { isServerBetaFeatureEnabled } from "./betaFeatureGate";
import { ServerSecretStoreLive } from "./auth/Layers/ServerSecretStore";
import { ServerSecretStore } from "./auth/Services/ServerSecretStore";
import { ServerConfig } from "./config";
import {
  GIT_TEXT_GENERATION_PROVIDER_ORDER,
  hasDedicatedTextGenerationProvider,
} from "./git/textGenerationSelection";
import {
  ProviderCredentials,
  ProviderCredentialsLive,
  type ExternalProviderServer,
} from "./providerCredentials";
import { isProviderCredentialKey } from "./providerChildEnvironment.ts";

export interface ServerSettingsShape {
  readonly start: Effect.Effect<void, ServerSettingsError>;
  readonly ready: Effect.Effect<void, ServerSettingsError>;
  readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;
  readonly getSettingsView: Effect.Effect<ServerSettingsView, ServerSettingsError>;
  readonly getSnapshot: Effect.Effect<ServerSettingsSnapshot, ServerSettingsError>;
  readonly updateSettings: (
    patch: ServerSettingsPatch,
    // Server-owned preparation may derive its patch inside the write lock.
    derivePatch?: (current: ServerSettings) => ServerSettingsPatch,
  ) => Effect.Effect<ServerSettings, ServerSettingsError>;
  readonly updateSettingsView: (
    patch: ServerUpdateSettingsInput,
  ) => Effect.Effect<ServerUpdateSettingsResult, ServerSettingsError>;
  readonly syncManagedProviderSlots: (
    provider: SupportedAccountProvider,
    slots: ReadonlyArray<ManagedProviderSlot>,
  ) => Effect.Effect<ServerSettings, ServerSettingsError>;
  /** Attach before returning so startup snapshot reads cannot race live updates. */
  readonly subscribeChanges: Effect.Effect<Stream.Stream<ServerSettings>, never, Scope.Scope>;
  readonly streamChanges: Stream.Stream<ServerSettings>;
  readonly streamViews: Stream.Stream<ServerSettingsView>;
}

interface ManagedProviderSlot {
  readonly ordinal: number;
  readonly createdAt: string;
  readonly connected: boolean;
  readonly hidden: boolean;
}

function managedProviderSlotsPatch(
  current: ServerSettings,
  provider: SupportedAccountProvider,
  slots: ReadonlyArray<ManagedProviderSlot>,
): ServerSettingsPatch {
  const providerInstances = { ...current.providerInstances };
  const occupied = deriveProviderInstanceConfigMap(current);
  const byOrdinal = new Map(slots.map((slot) => [slot.ordinal, slot]));
  for (const [instanceId, instance] of Object.entries(providerInstances)) {
    if (instance.driver !== provider || instance.managedAccount === undefined) continue;
    const slot = byOrdinal.get(instance.managedAccount.ordinal);
    const sameRecord = slot?.createdAt === instance.managedAccount.createdAt ? slot : undefined;
    if (sameRecord) byOrdinal.delete(instance.managedAccount.ordinal);
    // Keep old routes reserved, even when their record has been removed.
    providerInstances[instanceId] = {
      ...instance,
      enabled: sameRecord?.connected === true,
      managedAccount: {
        ...instance.managedAccount,
        hidden: sameRecord?.hidden ?? true,
      },
    };
  }
  for (const slot of byOrdinal.values()) {
    const prefix = `managed-${provider}-${slot.ordinal}`;
    let instanceId: ProviderInstanceId = prefix;
    for (let suffix = 2; Object.hasOwn(occupied, instanceId); suffix += 1) {
      instanceId = `${prefix}-${suffix}`;
    }
    providerInstances[instanceId] = {
      driver: provider,
      enabled: slot.connected,
      managedAccount: { ordinal: slot.ordinal, createdAt: slot.createdAt, hidden: slot.hidden },
    };
  }
  return isDeepStrictEqual(providerInstances, current.providerInstances)
    ? {}
    : { providerInstances };
}

function protectManagedProviderSlots(
  settingsPath: string,
  current: ServerSettings,
  next: ServerSettings,
  changes: ServerUpdateSettingsInput["providerInstanceChanges"],
): Effect.Effect<ServerSettings, ServerSettingsError> {
  const fail = () =>
    Effect.fail(
      new ServerSettingsError({
        settingsPath,
        detail: "Managed provider instances are owned by provider accounts.",
      }),
    );
  const proposed = { ...next.providerInstances };
  for (const [instanceId, instance] of Object.entries(current.providerInstances)) {
    if (instance.managedAccount === undefined) continue;
    if (changes && Object.hasOwn(changes, instanceId)) return fail();
    const candidate = Object.hasOwn(proposed, instanceId) ? proposed[instanceId] : undefined;
    const { managedAccount: _oldClientMarker, ...legacyShape } = instance;
    if (
      candidate &&
      !isDeepStrictEqual(candidate, instance) &&
      !isDeepStrictEqual(candidate, legacyShape)
    ) {
      return fail();
    }
    // A legacy whole-map writer may not know about managed rows or their metadata.
    proposed[instanceId] = instance;
  }
  for (const [instanceId, instance] of Object.entries(proposed)) {
    if (instance.managedAccount && !current.providerInstances[instanceId]?.managedAccount) {
      return fail();
    }
  }
  return Effect.succeed({ ...next, providerInstances: proposed });
}

export interface ServerSettingsSnapshot {
  readonly revision: number;
  readonly migrationVersion: number;
  readonly settings: ServerSettings;
}

const LegacyProviderImports = Schema.Struct({
  providerKinds: Schema.Array(Schema.String),
  instanceIds: Schema.Array(Schema.String),
});
type LegacyProviderImports = typeof LegacyProviderImports.Type;
const EMPTY_LEGACY_PROVIDER_IMPORTS: LegacyProviderImports = { providerKinds: [], instanceIds: [] };

const SERVER_SETTINGS_MIGRATION_VERSION = 3;
const PREVIOUS_GIT_TEXT_GENERATION_MODEL = "gpt-5.4-mini";
const PREVIOUS_LUNA_GIT_TEXT_GENERATION_MODEL = "gpt-5.6-luna";
const providerEnvironmentTextEncoder = new TextEncoder();
const providerEnvironmentTextDecoder = new TextDecoder();

function providerEnvironmentSecretName(input: {
  readonly instanceId: string;
  readonly name: string;
}): string {
  return `provider-env-${Buffer.from(input.instanceId, "utf8").toString("base64url")}-${Buffer.from(input.name, "utf8").toString("base64url")}`;
}

function providerConfigSecretName(input: { readonly instanceId: string; readonly key: string }) {
  return `provider-config-${Buffer.from(input.instanceId, "utf8").toString("base64url")}-${Buffer.from(input.key, "utf8").toString("base64url")}`;
}

function migrateSettings(settings: ServerSettings, migrationVersion: number): ServerSettings {
  const selection = settings.textGenerationModelSelection;
  if (
    selection.provider !== "codex" ||
    !(
      (migrationVersion < 2 && selection.model === PREVIOUS_GIT_TEXT_GENERATION_MODEL) ||
      (migrationVersion < 3 && selection.model === PREVIOUS_LUNA_GIT_TEXT_GENERATION_MODEL)
    )
  ) {
    return settings;
  }

  return {
    ...settings,
    textGenerationModelSelection: {
      ...selection,
      model: DEFAULT_GIT_TEXT_GENERATION_MODEL,
    },
  };
}

/**
 * `changes` without the ones that only touched the shared new-chat defaults,
 * which change with every composer pick and never affect server-side work.
 */
export function withoutNewThreadDefaultsOnlyChanges<E, R>(
  changes: Stream.Stream<ServerSettings, E, R>,
  initial: ServerSettings | null = null,
): Stream.Stream<ServerSettings, E, R> {
  let previous = initial;
  return changes.pipe(
    Stream.filter((next) => {
      const relevant = previous === null || settingsChangedBeyondNewThreadDefaults(previous, next);
      previous = next;
      return relevant;
    }),
  );
}

export function toServerSettingsView(settings: ServerSettings): ServerSettingsView {
  return {
    ...redactServerSettingsForClient(settings),
    supportsProviderInstanceChanges: true,
    supportsCodexAccountChanges: true,
  };
}

export class ServerSettingsService extends ServiceMap.Service<
  ServerSettingsService,
  ServerSettingsShape
>()("synara/serverSettings/ServerSettingsService") {
  static readonly layerTest = (overrides: DeepPartial<ServerSettings> = {}) =>
    Layer.effect(
      ServerSettingsService,
      Effect.gen(function* () {
        const initialSettings = yield* normalizeSettings(
          "<memory>",
          DEFAULT_SERVER_SETTINGS,
          overrides as ServerSettingsPatch,
        );
        const currentSettingsRef = yield* Ref.make<ServerSettings>(initialSettings);
        const writeSemaphore = yield* Semaphore.make(1);
        const changesPubSub = yield* PubSub.unbounded<ServerSettings>();
        const revisionRef = yield* Ref.make(0);
        const legacyProviderImports = yield* Ref.make(EMPTY_LEGACY_PROVIDER_IMPORTS);
        const emitChange = (settings: ServerSettings) =>
          PubSub.publish(changesPubSub, settings).pipe(Effect.asVoid);
        const projectSettings = (settings: ServerSettings) =>
          resolveTextGenerationProvider(gateBetaOnlyProviders(settings));
        const getSettings = Ref.get(currentSettingsRef).pipe(Effect.map(projectSettings));
        const updateSettings = (
          patch: ServerUpdateSettingsInput,
          derivePatch?: (current: ServerSettings) => ServerSettingsPatch,
          syncManagedSlots = false,
        ) =>
          writeSemaphore.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* Ref.get(currentSettingsRef);
              const effectivePatch = yield* prepareAccountChanges(
                "<memory>",
                current,
                derivePatch?.(syncManagedSlots ? current : projectSettings(current)) ?? patch,
              );
              const prepared = prepareLegacyProviderImport(
                current,
                effectivePatch,
                yield* Ref.get(legacyProviderImports),
              );
              const normalized = yield* normalizeSettings("<memory>", current, prepared.patch);
              const next = syncManagedSlots
                ? normalized
                : yield* protectManagedProviderSlots(
                    "<memory>",
                    current,
                    normalized,
                    patch.providerInstanceChanges,
                  );
              yield* Ref.set(legacyProviderImports, prepared.imports);
              return next;
            }).pipe(
              Effect.tap((nextSettings) => Ref.set(currentSettingsRef, nextSettings)),
              Effect.tap(() => Ref.update(revisionRef, (revision) => revision + 1)),
              Effect.tap(emitChange),
              Effect.map(projectSettings),
            ),
          );

        return {
          start: Effect.void,
          ready: Effect.void,
          getSettings,
          getSettingsView: getSettings.pipe(Effect.map(toServerSettingsView)),
          getSnapshot: Effect.all({
            revision: Ref.get(revisionRef),
            settings: getSettings,
          }).pipe(
            Effect.map(({ revision, settings }) => ({
              revision,
              migrationVersion: SERVER_SETTINGS_MIGRATION_VERSION,
              settings,
            })),
          ),
          updateSettings,
          updateSettingsView: (patch) =>
            updateSettings(patch).pipe(
              Effect.map((settings) => toServerSettingsUpdateView(settings, patch)),
            ),
          syncManagedProviderSlots: (provider, slots) =>
            updateSettings(
              {},
              (current) => managedProviderSlotsPatch(current, provider, slots),
              true,
            ),
          subscribeChanges: PubSub.subscribe(changesPubSub).pipe(
            Effect.map((subscription) =>
              Stream.fromSubscription(subscription).pipe(Stream.map(projectSettings)),
            ),
          ),
          get streamChanges() {
            return Stream.fromPubSub(changesPubSub).pipe(Stream.map(projectSettings));
          },
          get streamViews() {
            return Stream.fromPubSub(changesPubSub).pipe(
              Stream.map(projectSettings),
              Stream.map(toServerSettingsView),
            );
          },
        } satisfies ServerSettingsShape;
      }),
    );
}

/**
 * Beta-only providers read as disabled on Stable, projected at the read
 * boundary only — the persisted file and `settingsRef` keep the user's own
 * value so a Beta -> Stable round trip never loses it.
 */
export function gateBetaOnlyProviders(
  settings: ServerSettings,
  isEnabled: (feature: string) => boolean = isServerBetaFeatureEnabled,
): ServerSettings {
  let changed = false;
  // A Record view for the write: the fixed Struct keys each keep their own
  // settings shape at runtime, which index assignment cannot express.
  const providers = { ...settings.providers } as Record<
    ProviderKind,
    ServerSettings["providers"][ProviderKind]
  >;
  for (const provider of Object.keys(providers) as ProviderKind[]) {
    const current = providers[provider];
    if (!current.enabled || isEnabled(provider)) continue;
    providers[provider] = { ...current, enabled: false };
    changed = true;
  }
  // Custom provider instances carry their own enabled flag, so a Beta-only
  // driver must be gated on every instance, not just its built-in entry.
  let instancesChanged = false;
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => {
      if (instance.enabled === false || isEnabled(instance.driver)) {
        return [instanceId, instance] as const;
      }
      instancesChanged = true;
      return [instanceId, { ...instance, enabled: false }] as const;
    }),
  );
  if (!changed && !instancesChanged) return settings;
  return {
    ...settings,
    ...(changed ? { providers: providers as ServerSettings["providers"] } : {}),
    ...(instancesChanged ? { providerInstances } : {}),
  };
}

export function resolveTextGenerationProvider(settings: ServerSettings): ServerSettings {
  const selection = settings.textGenerationModelSelection;
  const selectedInstance = findTextGenerationSelectionInstance(settings, selection);
  if (selectedInstance?.enabled && hasDedicatedTextGenerationProvider(selectedInstance.driver)) {
    return selectedInstance.driver === selection.provider &&
      selectedInstance.instanceId === selection.instanceId
      ? settings
      : {
          ...settings,
          textGenerationModelSelection: {
            provider: selectedInstance.driver,
            instanceId: selectedInstance.instanceId,
            model: selection.model,
          } as ModelSelection,
        };
  }

  const fallback = findFallbackTextGenerationInstance(settings);
  if (!fallback) {
    return settings;
  }

  return {
    ...settings,
    textGenerationModelSelection: {
      provider: fallback.driver,
      instanceId: fallback.instanceId,
      model:
        fallback.driver === "droid"
          ? DEFAULT_DROID_GIT_TEXT_GENERATION_MODEL
          : DEFAULT_MODEL_BY_PROVIDER[fallback.driver],
    } as ModelSelection,
  };
}

function findTextGenerationSelectionInstance(
  settings: ServerSettings,
  selection: ModelSelection,
): ResolvedProviderInstance | undefined {
  const selectionInstanceId = resolveModelSelectionInstanceId(selection);
  return deriveProviderInstances(settings).find(
    (candidate) => candidate.instanceId === selectionInstanceId,
  );
}

function findFallbackTextGenerationInstance(
  settings: ServerSettings,
): (ResolvedProviderInstance & { readonly driver: GitTextGenerationProvider }) | null {
  const instances = deriveProviderInstances(settings);
  for (const provider of GIT_TEXT_GENERATION_PROVIDER_ORDER) {
    const instance = instances.find(
      (candidate) => candidate.enabled && candidate.driver === provider,
    );
    if (instance) {
      return { ...instance, driver: provider };
    }
  }
  return null;
}

function environmentByName(
  entries: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
): ReadonlyMap<string, ProviderInstanceEnvironmentVariable> {
  const byName = new Map<string, ProviderInstanceEnvironmentVariable>();
  for (const entry of entries ?? []) {
    byName.set(entry.name.trim(), entry);
  }
  return byName;
}

const SENSITIVE_PROVIDER_INSTANCE_CONFIG_KEYS = new Set(["serverPassword"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function preserveRedactedProviderInstanceConfig(
  currentConfig: unknown,
  nextConfig: unknown,
): unknown {
  if (!isRecord(currentConfig) || !isRecord(nextConfig)) {
    return nextConfig;
  }

  let didRestore = false;
  const restored: Record<string, unknown> = { ...nextConfig };
  for (const key of SENSITIVE_PROVIDER_INSTANCE_CONFIG_KEYS) {
    const markerKey = `${key}Redacted`;
    if (nextConfig[markerKey] !== true) {
      continue;
    }
    const currentValue = currentConfig[key];
    if (typeof currentValue !== "string" || currentValue.length === 0) {
      continue;
    }
    restored[key] = currentValue;
    delete restored[markerKey];
    didRestore = true;
  }

  return didRestore ? restored : nextConfig;
}

function preserveRedactedProviderInstanceEnvironment(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): ServerSettingsPatch {
  if (patch.providerInstances === undefined) {
    return patch;
  }

  const providerInstances: Record<
    string,
    NonNullable<ServerSettingsPatch["providerInstances"]>[string]
  > = {};
  for (const [instanceId, nextInstance] of Object.entries(patch.providerInstances)) {
    const currentEnvironment = environmentByName(
      current.providerInstances[instanceId]?.environment,
    );
    const nextEnvironment = nextInstance.environment?.map((entry) => {
      if (entry.valueRedacted !== true) {
        return entry;
      }
      const currentEntry = currentEnvironment.get(entry.name.trim());
      if (
        !currentEntry ||
        typeof currentEntry.value !== "string" ||
        currentEntry.value.length === 0
      ) {
        return entry;
      }
      const { valueRedacted: _valueRedacted, ...unredactedEntry } = entry;
      return {
        ...unredactedEntry,
        sensitive: entry.sensitive || currentEntry.sensitive,
        value: currentEntry.value,
      };
    });
    const nextConfig =
      nextInstance.config === undefined
        ? undefined
        : preserveRedactedProviderInstanceConfig(
            current.providerInstances[instanceId]?.config,
            nextInstance.config,
          );
    providerInstances[instanceId] = {
      ...nextInstance,
      ...(nextEnvironment !== undefined ? { environment: nextEnvironment } : {}),
      ...(nextConfig !== undefined ? { config: nextConfig } : {}),
    };
  }

  return {
    ...patch,
    providerInstances: providerInstances as NonNullable<ServerSettingsPatch["providerInstances"]>,
  };
}

function enforceProviderEnvironmentSensitivity(patch: ServerSettingsPatch): ServerSettingsPatch {
  if (patch.providerInstances === undefined) {
    return patch;
  }

  return {
    ...patch,
    providerInstances: Object.fromEntries(
      Object.entries(patch.providerInstances).map(([instanceId, instance]) => [
        instanceId,
        {
          ...instance,
          ...(instance.environment === undefined
            ? {}
            : {
                environment: instance.environment.map((variable) =>
                  isProviderCredentialKey(variable.name)
                    ? { ...variable, sensitive: true }
                    : variable,
                ),
              }),
        },
      ]),
    ) as NonNullable<ServerSettingsPatch["providerInstances"]>,
  };
}

function redactProviderInstanceConfig(config: unknown): unknown {
  if (!isRecord(config)) {
    return config;
  }

  let didRedact = false;
  const redacted: Record<string, unknown> = { ...config };
  for (const key of SENSITIVE_PROVIDER_INSTANCE_CONFIG_KEYS) {
    const value = config[key];
    if (typeof value !== "string" || value.length === 0) {
      continue;
    }
    redacted[key] = "";
    redacted[`${key}Redacted`] = true;
    didRedact = true;
  }

  return didRedact ? redacted : config;
}

function redactProviderEnvironmentVariable(
  variable: ProviderInstanceEnvironmentVariable,
): ProviderInstanceEnvironmentVariable {
  if (!variable.sensitive) {
    const { valueRedacted: _valueRedacted, ...rest } = variable;
    return rest;
  }
  return {
    ...variable,
    value: "",
    ...((variable.value ?? "").length > 0 || variable.valueRedacted === true
      ? { valueRedacted: true }
      : {}),
  };
}

function redactProviderInstanceForClient(instance: ProviderInstanceConfig): ProviderInstanceConfig {
  return {
    ...instance,
    ...(instance.config !== undefined
      ? { config: redactProviderInstanceConfig(instance.config) }
      : {}),
    ...(instance.environment
      ? { environment: instance.environment.map(redactProviderEnvironmentVariable) }
      : {}),
  };
}

export function redactServerSettingsForClient(settings: ServerSettings): ServerSettings {
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => [
      instanceId,
      redactProviderInstanceForClient(instance),
    ]),
  );
  return { ...settings, providerInstances };
}

function toServerSettingsUpdateView(
  settings: ServerSettings,
  input: ServerUpdateSettingsInput,
): ServerUpdateSettingsResult {
  const view = toServerSettingsView(settings);
  return input.legacyProviders !== undefined || input.legacyProviderInstances !== undefined
    ? { ...view, legacyProviderImportAcknowledged: true }
    : view;
}

function prepareProviderInstanceChanges(
  settingsPath: string,
  current: ServerSettings,
  input: ServerUpdateSettingsInput,
): Effect.Effect<ServerUpdateSettingsInput, ServerSettingsError> {
  const { providerInstanceChanges, ...patch } = input;
  if (providerInstanceChanges === undefined) return Effect.succeed(patch);
  if (patch.providerInstances !== undefined || patch.legacyProviderInstances !== undefined) {
    return Effect.fail(
      new ServerSettingsError({
        settingsPath,
        detail: "Provider instance changes cannot be combined with replacement or import.",
      }),
    );
  }

  const providerInstances = { ...current.providerInstances };
  for (const [id, { before, after }] of Object.entries(providerInstanceChanges)) {
    const stored = Object.hasOwn(current.providerInstances, id)
      ? current.providerInstances[id]
      : undefined;
    const instance = stored === undefined ? null : redactProviderInstanceForClient(stored);
    if (isDeepStrictEqual(instance, after)) continue;
    if (!isDeepStrictEqual(instance, before)) {
      return Effect.fail(
        new ServerSettingsError({ settingsPath, detail: `Provider instance '${id}' changed.` }),
      );
    }
    if (after === null) delete providerInstances[id];
    else providerInstances[id] = after;
  }
  return Effect.succeed({ ...patch, providerInstances });
}

function prepareCodexAccountChanges(
  settingsPath: string,
  current: ServerSettings,
  input: ServerUpdateSettingsInput,
): Effect.Effect<ServerUpdateSettingsInput, ServerSettingsError> {
  const { codexAccountChanges, ...patch } = input;
  if (codexAccountChanges === undefined) return Effect.succeed(patch);

  const codexPatch = patch.providers?.codex;
  const fail = (detail: string) => Effect.fail(new ServerSettingsError({ settingsPath, detail }));
  if (codexPatch?.accounts !== undefined || patch.legacyProviders?.codex !== undefined) {
    return fail("Codex account changes cannot be combined with replacement or import.");
  }

  const codex = current.providers.codex;
  const existingById = new Map<string, CodexAccountConfig | null>();
  for (const account of codex.accounts) {
    existingById.set(account.id, existingById.has(account.id) ? null : account);
  }

  const seen = new Set<string>();
  const changesById = new Map<string, CodexAccountConfig | null>();
  for (const { accountId, before, after } of codexAccountChanges) {
    if (
      accountId === DEFAULT_CODEX_ACCOUNT_ID ||
      seen.has(accountId) ||
      (before !== null && before.id !== accountId) ||
      (after !== null && after.id !== accountId)
    ) {
      return fail("Invalid Codex account change.");
    }
    seen.add(accountId);
    const existing = existingById.get(accountId);
    if (existing === null) return fail("The Codex account has more than one record.");
    if (isDeepStrictEqual(existing ?? null, after)) continue;
    if (!isDeepStrictEqual(existing ?? null, before)) {
      return fail("The Codex account changed.");
    }
    changesById.set(accountId, after);
  }
  if (changesById.size === 0) return Effect.succeed(patch);

  const resetSelection =
    codexPatch?.selectedAccountId === undefined &&
    changesById.get(codex.selectedAccountId) === null;
  const accounts = codex.accounts.flatMap((account) => {
    if (!changesById.has(account.id)) return [account];
    const replacement = changesById.get(account.id);
    changesById.delete(account.id);
    return replacement ? [replacement] : [];
  });
  for (const account of changesById.values()) {
    if (account !== null) accounts.push(account);
  }
  return Effect.succeed({
    ...patch,
    providers: {
      ...patch.providers,
      codex: {
        ...codexPatch,
        accounts,
        ...(resetSelection ? { selectedAccountId: DEFAULT_CODEX_ACCOUNT_ID } : {}),
      },
    },
  });
}

function prepareAccountChanges(
  settingsPath: string,
  current: ServerSettings,
  input: ServerUpdateSettingsInput,
): Effect.Effect<ServerUpdateSettingsInput, ServerSettingsError> {
  return prepareProviderInstanceChanges(settingsPath, current, input).pipe(
    Effect.flatMap((patch) => prepareCodexAccountChanges(settingsPath, current, patch)),
  );
}

function prepareLegacyProviderImport(
  current: ServerSettings,
  input: ServerUpdateSettingsInput,
  imports: LegacyProviderImports,
): { readonly patch: ServerSettingsPatch; readonly imports: LegacyProviderImports } {
  const { legacyProviders, legacyProviderInstances, ...patch } = input;
  if (legacyProviders === undefined && legacyProviderInstances === undefined) {
    return { patch, imports };
  }
  const providerKinds = new Set(imports.providerKinds);
  const instanceIds = new Set(imports.instanceIds);
  const missingProviders = Object.fromEntries(
    Object.entries(legacyProviders ?? {}).filter(([kind]) => {
      const provider = kind as ProviderKind;
      // A configured provider owns the whole record. In particular, importing
      // a URL and password separately can send a current secret to an old host.
      return (
        !providerKinds.has(kind) &&
        isDeepStrictEqual(current.providers[provider], DEFAULT_SERVER_SETTINGS.providers[provider])
      );
    }),
  ) as NonNullable<ServerSettingsPatch["providers"]>;
  const missingInstances = Object.fromEntries(
    Object.entries(legacyProviderInstances ?? {}).filter(
      ([id]) => !instanceIds.has(id) && !Object.hasOwn(current.providerInstances, id),
    ),
  );
  return {
    patch: {
      ...patch,
      ...(Object.keys(missingProviders).length > 0
        ? { providers: { ...missingProviders, ...patch.providers } }
        : {}),
      ...(patch.providerInstances === undefined && Object.keys(missingInstances).length > 0
        ? { providerInstances: { ...current.providerInstances, ...missingInstances } }
        : {}),
    },
    imports: {
      providerKinds: [...new Set([...providerKinds, ...Object.keys(legacyProviders ?? {})])],
      instanceIds: [...new Set([...instanceIds, ...Object.keys(legacyProviderInstances ?? {})])],
    },
  };
}

function normalizeSettings(
  settingsPath: string,
  current: ServerSettings,
  patch: ServerSettingsPatch,
): Effect.Effect<ServerSettings, ServerSettingsError> {
  const preservedPatch = enforceProviderEnvironmentSensitivity(
    preserveRedactedProviderInstanceEnvironment(current, patch),
  );
  const next = applyServerSettingsPatch(current, preservedPatch);
  return Schema.decodeUnknownEffect(ServerSettings)({
    ...next,
    usageLimitRecoveryEpoch:
      current.usageLimitRecoveryEpoch +
      (current.autoResumeAfterUsageLimits && !next.autoResumeAfterUsageLimits ? 1 : 0),
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          detail: `failed to normalize server settings: ${SchemaIssue.makeFormatterDefault()(cause.issue)}`,
          cause,
        }),
    ),
  );
}

const EXTERNAL_SERVER_PROVIDERS = ["opencode"] as const;

function readLegacyProviderPasswords(raw: string): ReadonlyMap<ExternalProviderServer, string> {
  try {
    const parsed = JSON.parse(raw) as {
      providers?: Partial<Record<ExternalProviderServer, { readonly serverPassword?: unknown }>>;
    };
    const passwords = new Map<ExternalProviderServer, string>();
    for (const provider of EXTERNAL_SERVER_PROVIDERS) {
      const value = parsed.providers?.[provider]?.serverPassword;
      if (typeof value === "string" && value.trim().length > 0) {
        passwords.set(provider, value.trim());
      }
    }
    return passwords;
  } catch {
    return new Map();
  }
}

function omitProviderPasswords(patch: ServerUpdateSettingsInput): ServerUpdateSettingsInput {
  if (!patch.providers) return patch;
  const { serverPassword: _openCodePassword, ...opencode } = patch.providers.opencode ?? {};
  return {
    ...patch,
    providers: {
      ...patch.providers,
      ...(patch.providers.opencode ? { opencode } : {}),
    },
  };
}

// Migrate only portable Kilo state. Its model/options shape and enabled flag
// remain meaningful, but Kilo binary paths, endpoints, and credentials are not
// compatible with the OpenCode process protocol and must not be copied.
function migrateRemovedKiloSettings(settings: unknown): unknown {
  if (settings === null || typeof settings !== "object" || Array.isArray(settings)) {
    return settings;
  }
  const record = settings as Record<string, unknown>;
  let migrated = record;
  const selection = record.textGenerationModelSelection;
  if (selection !== null && typeof selection === "object" && !Array.isArray(selection)) {
    const selectionRecord = selection as Record<string, unknown>;
    if (selectionRecord.provider === "kilo") {
      const options = selectionRecord.options;
      const migratedOptions =
        options !== null &&
        typeof options === "object" &&
        !Array.isArray(options) &&
        "kilo" in options
          ? (options as Record<string, unknown>).kilo
          : options;
      migrated = {
        ...migrated,
        textGenerationModelSelection: {
          ...selectionRecord,
          provider: "opencode",
          ...(selectionRecord.instanceId === "kilo" ? { instanceId: "opencode" } : {}),
          ...(migratedOptions === undefined ? {} : { options: migratedOptions }),
        },
      };
    }
  }

  const providers = record.providers;
  if (providers !== null && typeof providers === "object" && !Array.isArray(providers)) {
    const providerRecord = providers as Record<string, unknown>;
    const kilo = providerRecord.kilo;
    if (kilo !== null && typeof kilo === "object" && !Array.isArray(kilo)) {
      const kiloRecord = kilo as Record<string, unknown>;
      const existingOpenCode =
        providerRecord.opencode !== null &&
        typeof providerRecord.opencode === "object" &&
        !Array.isArray(providerRecord.opencode)
          ? (providerRecord.opencode as Record<string, unknown>)
          : {};
      const portableCustomModels = [
        ...(Array.isArray(existingOpenCode.customModels) ? existingOpenCode.customModels : []),
        ...(Array.isArray(kiloRecord.customModels) ? kiloRecord.customModels : []),
      ].filter(
        (value, index, values) => typeof value === "string" && values.indexOf(value) === index,
      );
      const { kilo: _removedKilo, ...remainingProviders } = providerRecord;
      migrated = {
        ...migrated,
        providers: {
          ...remainingProviders,
          opencode: {
            ...existingOpenCode,
            ...(kiloRecord.enabled === true ? { enabled: true } : {}),
            ...(portableCustomModels.length > 0 ? { customModels: portableCustomModels } : {}),
          },
        },
      };
    }
  }
  return migrated;
}

function decodeSettingsFromJson(settingsPath: string, raw: string) {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const envelope =
      parsed !== null && typeof parsed === "object" && "settings" in parsed
        ? (parsed as {
            revision?: unknown;
            migrationVersion?: unknown;
            settings: unknown;
            legacyProviderImports?: unknown;
          })
        : null;
    const migrationVersion =
      envelope && Number.isSafeInteger(envelope.migrationVersion)
        ? Number(envelope.migrationVersion)
        : 0;
    if (migrationVersion > SERVER_SETTINGS_MIGRATION_VERSION) {
      return { _tag: "UnsupportedVersion" as const, migrationVersion };
    }
    const imports = Schema.decodeUnknownExit(LegacyProviderImports)(
      envelope?.legacyProviderImports ?? EMPTY_LEGACY_PROVIDER_IMPORTS,
    );
    if (imports._tag === "Failure") return { _tag: "InvalidLegacyImportReceipt" as const };
    const decoded = Schema.decodeUnknownExit(ServerSettings)(
      migrateRemovedKiloSettings(envelope?.settings ?? parsed),
    );
    if (decoded._tag === "Failure") {
      return { _tag: "Failure" as const, error: Cause.pretty(decoded.cause) };
    }
    return {
      _tag: "Success" as const,
      value: decoded.value,
      revision:
        envelope && Number.isSafeInteger(envelope.revision) && Number(envelope.revision) >= 0
          ? Number(envelope.revision)
          : 0,
      migrationVersion,
      legacyProviderImports: imports.value,
      legacyFormat: envelope === null,
    };
  } catch (cause) {
    const error = new ServerSettingsError({
      settingsPath,
      detail: "failed to parse settings JSON",
      cause,
    });
    return { _tag: "Failure" as const, error: error.message };
  }
}

const makeServerSettings = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig;
  const providerCredentials = yield* ProviderCredentials;
  const secretStore = yield* ServerSecretStore;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const writeSemaphore = yield* Semaphore.make(1);
  const changesPubSub = yield* PubSub.unbounded<ServerSettings>();
  const settingsRef = yield* Ref.make<ServerSettings>(DEFAULT_SERVER_SETTINGS);
  const revisionRef = yield* Ref.make(0);
  const startedRef = yield* Ref.make(false);
  const startedDeferred = yield* Deferred.make<void, ServerSettingsError>();

  const emitChange = (settings: ServerSettings) =>
    PubSub.publish(changesPubSub, settings).pipe(Effect.asVoid);

  const secretStoreError = (detail: string, cause: unknown) =>
    new ServerSettingsError({ settingsPath, detail, cause });

  const materializeProviderEnvironmentSecrets = (
    settings: ServerSettings,
  ): Effect.Effect<ServerSettings, ServerSettingsError> =>
    Effect.gen(function* () {
      const providerInstances: Record<string, ProviderInstanceConfig> = {
        ...settings.providerInstances,
      };
      for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
        let materializedInstance = instance;
        if (instance.environment) {
          const environment: ProviderInstanceEnvironmentVariable[] = [];
          for (const variable of instance.environment) {
            if (!variable.sensitive || variable.valueRedacted !== true) {
              environment.push(variable);
              continue;
            }
            const secret = yield* secretStore
              .get(providerEnvironmentSecretName({ instanceId, name: variable.name }))
              .pipe(
                Effect.mapError((cause) =>
                  secretStoreError(
                    `failed to read secret for provider instance '${instanceId}' environment variable '${variable.name}'`,
                    cause,
                  ),
                ),
              );
            const { valueRedacted: _valueRedacted, ...materialized } = variable;
            environment.push({
              ...materialized,
              value: secret ? providerEnvironmentTextDecoder.decode(secret) : "",
            });
          }
          materializedInstance = { ...materializedInstance, environment };
        }

        if (isRecord(instance.config)) {
          const config: Record<string, unknown> = { ...instance.config };
          let changed = false;
          for (const key of SENSITIVE_PROVIDER_INSTANCE_CONFIG_KEYS) {
            if (config[`${key}Redacted`] !== true) continue;
            const secret = yield* secretStore
              .get(providerConfigSecretName({ instanceId, key }))
              .pipe(
                Effect.mapError((cause) =>
                  secretStoreError(
                    `failed to read secret for provider instance '${instanceId}' config '${key}'`,
                    cause,
                  ),
                ),
              );
            config[key] = secret ? providerEnvironmentTextDecoder.decode(secret) : "";
            delete config[`${key}Redacted`];
            changed = true;
          }
          if (changed) materializedInstance = { ...materializedInstance, config };
        }
        providerInstances[instanceId] = materializedInstance;
      }
      return {
        ...settings,
        providerInstances: providerInstances as ServerSettings["providerInstances"],
      };
    });

  // Obsolete-secret removals that failed (e.g. transient secret-store errors)
  // would never be re-enqueued by later persists — the old instance/variable
  // is gone from settings by then — so failed names are kept here and retried
  // on every subsequent cleanup until removal succeeds.
  const pendingObsoleteSecretNames = new Set<string>();

  type ProviderSecretSnapshots = Map<string, Uint8Array | null>;
  type ProviderPasswordSnapshots = Map<ExternalProviderServer, string | null>;

  const writeTrackedProviderSecret = (
    snapshots: ProviderSecretSnapshots,
    name: string,
    value: Uint8Array,
    detail: string,
  ): Effect.Effect<void, ServerSettingsError> =>
    Effect.gen(function* () {
      if (!snapshots.has(name)) {
        const previous = yield* secretStore
          .get(name)
          .pipe(
            Effect.mapError((cause) => secretStoreError(`failed to snapshot ${detail}`, cause)),
          );
        snapshots.set(name, previous === null ? null : Uint8Array.from(previous));
      }
      yield* secretStore
        .set(name, value)
        .pipe(Effect.mapError((cause) => secretStoreError(`failed to write ${detail}`, cause)));
    });

  const replaceTrackedProviderPassword = (
    snapshots: ProviderPasswordSnapshots,
    provider: ExternalProviderServer,
    password: string | null,
  ): Effect.Effect<void, ServerSettingsError> =>
    Effect.gen(function* () {
      if (!snapshots.has(provider)) {
        const previous = yield* providerCredentials.getServerPassword(provider).pipe(
          Effect.mapError(
            (cause) =>
              new ServerSettingsError({
                settingsPath,
                detail: `failed to snapshot ${provider} server password`,
                cause,
              }),
          ),
        );
        snapshots.set(provider, previous);
      }
      yield* providerCredentials.replaceServerPassword(provider, password).pipe(
        Effect.mapError(
          (cause) =>
            new ServerSettingsError({
              settingsPath,
              detail: `failed to update ${provider} server password`,
              cause,
            }),
        ),
      );
    });

  const rollbackCredentialWrites = (
    providerSecrets: ProviderSecretSnapshots,
    providerPasswords: ProviderPasswordSnapshots,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      for (const [name, previous] of [...providerSecrets].reverse()) {
        yield* (
          previous === null ? secretStore.remove(name) : secretStore.set(name, previous)
        ).pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to roll back provider instance secret", {
              path: settingsPath,
              secret: name,
              error,
            }),
          ),
        );
      }
      for (const [provider, previous] of [...providerPasswords].reverse()) {
        yield* providerCredentials.replaceServerPassword(provider, previous).pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to roll back provider server password", {
              path: settingsPath,
              provider,
              error,
            }),
          ),
        );
      }
    });

  const markLiveSecrets = (names: ReadonlySet<string>): void => {
    for (const name of names) {
      pendingObsoleteSecretNames.delete(name);
    }
  };

  // Secret writes must land before the settings file references them (a crash
  // after the file write must still materialize), while removals are returned
  // as obsolete names the caller cleans up best-effort only after the settings
  // write succeeded and was applied — otherwise a failed write leaves a
  // settings file whose redacted markers point at secrets that no longer
  // exist, and a failed removal would fail an update that already landed.
  const persistProviderEnvironmentSecrets = (
    current: ServerSettings,
    next: ServerSettings,
    snapshots: ProviderSecretSnapshots,
  ): Effect.Effect<
    {
      readonly settings: ServerSettings;
      readonly liveSecretNames: ReadonlySet<string>;
      readonly obsoleteSecretNames: ReadonlySet<string>;
    },
    ServerSettingsError
  > =>
    Effect.gen(function* () {
      const providerInstances: Record<string, ProviderInstanceConfig> = {
        ...next.providerInstances,
      };
      const nextEnvironmentSecretKeys = new Set<string>();
      const nextConfigSecretKeys = new Set<string>();
      const obsoleteSecretNames = new Set<string>();

      for (const [instanceId, instance] of Object.entries(next.providerInstances)) {
        let persistedInstance = instance;
        if (instance.environment) {
          const environment: ProviderInstanceEnvironmentVariable[] = [];
          for (const variable of instance.environment) {
            const secretName = providerEnvironmentSecretName({
              instanceId,
              name: variable.name,
            });
            if (!variable.sensitive) {
              obsoleteSecretNames.add(secretName);
              environment.push(redactProviderEnvironmentVariable(variable));
              continue;
            }

            nextEnvironmentSecretKeys.add(secretName);
            if (variable.valueRedacted !== true) {
              const value = variable.value ?? "";
              if (value.length > 0) {
                yield* writeTrackedProviderSecret(
                  snapshots,
                  secretName,
                  providerEnvironmentTextEncoder.encode(value),
                  `secret for provider instance '${instanceId}' environment variable '${variable.name}'`,
                );
                environment.push({ ...variable, value: "", valueRedacted: true });
              } else {
                obsoleteSecretNames.add(secretName);
                nextEnvironmentSecretKeys.delete(secretName);
                const { valueRedacted: _valueRedacted, ...withoutRedaction } = variable;
                environment.push(withoutRedaction);
              }
              continue;
            }
            environment.push(redactProviderEnvironmentVariable(variable));
          }
          persistedInstance = { ...persistedInstance, environment };
        }

        if (isRecord(instance.config)) {
          const config: Record<string, unknown> = { ...instance.config };
          let changed = false;
          for (const key of SENSITIVE_PROVIDER_INSTANCE_CONFIG_KEYS) {
            const secretName = providerConfigSecretName({ instanceId, key });
            const value = instance.config[key];
            if (typeof value !== "string" || value.length === 0) {
              obsoleteSecretNames.add(secretName);
              delete config[`${key}Redacted`];
              continue;
            }
            nextConfigSecretKeys.add(secretName);
            yield* writeTrackedProviderSecret(
              snapshots,
              secretName,
              providerEnvironmentTextEncoder.encode(value),
              `secret for provider instance '${instanceId}' config '${key}'`,
            );
            config[key] = "";
            config[`${key}Redacted`] = true;
            changed = true;
          }
          if (changed) persistedInstance = { ...persistedInstance, config };
        }
        providerInstances[instanceId] = persistedInstance;
      }

      for (const [instanceId, instance] of Object.entries(current.providerInstances)) {
        for (const variable of instance.environment ?? []) {
          if (!variable.sensitive) continue;
          const secretName = providerEnvironmentSecretName({ instanceId, name: variable.name });
          if (!nextEnvironmentSecretKeys.has(secretName)) {
            obsoleteSecretNames.add(secretName);
          }
        }
        if (isRecord(instance.config)) {
          for (const key of SENSITIVE_PROVIDER_INSTANCE_CONFIG_KEYS) {
            const secretName = providerConfigSecretName({ instanceId, key });
            if (!nextConfigSecretKeys.has(secretName)) {
              obsoleteSecretNames.add(secretName);
            }
          }
        }
      }

      const liveSecretNames = new Set([...nextEnvironmentSecretKeys, ...nextConfigSecretKeys]);
      for (const name of liveSecretNames) {
        obsoleteSecretNames.delete(name);
      }

      return {
        settings: {
          ...next,
          providerInstances: providerInstances as ServerSettings["providerInstances"],
        },
        liveSecretNames,
        obsoleteSecretNames,
      };
    });

  const withCredentialState = (settings: ServerSettings) =>
    Effect.all({
      opencode: providerCredentials.isServerPasswordConfigured("opencode"),
    }).pipe(
      Effect.map(
        (configured): ServerSettings => ({
          ...settings,
          providers: {
            ...settings.providers,
            opencode: {
              ...settings.providers.opencode,
              serverPasswordConfigured: configured.opencode,
            },
          },
        }),
      ),
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            detail: "failed to read provider credential state",
            cause,
          }),
      ),
    );

  // Obsolete-secret removal is post-write cleanup: by the time it runs, the
  // new settings are already durable and applied, so it must never fail the
  // settings operation that already landed. Failed removals are remembered in
  // pendingObsoleteSecretNames and retried on every later cleanup — later
  // persists cannot re-enqueue them because the old instance/variable is no
  // longer part of the settings.
  const runObsoleteSecretCleanup = (
    obsoleteSecretNames: ReadonlySet<string>,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const names = new Set([...pendingObsoleteSecretNames, ...obsoleteSecretNames]);
      for (const name of names) {
        const removed = yield* secretStore.remove(name).pipe(
          Effect.as(true),
          Effect.catch((error) =>
            Effect.logWarning("failed to remove obsolete provider instance secret", {
              path: settingsPath,
              secret: name,
              error,
            }).pipe(Effect.as(false)),
          ),
        );
        if (removed) {
          pendingObsoleteSecretNames.delete(name);
        } else {
          pendingObsoleteSecretNames.add(name);
        }
      }
    });

  const hasPlaintextProviderInstanceSecrets = (settings: ServerSettings): boolean => {
    for (const instance of Object.values(settings.providerInstances)) {
      if (
        instance.environment?.some(
          (variable) =>
            variable.sensitive &&
            variable.valueRedacted !== true &&
            (variable.value ?? "").length > 0,
        )
      ) {
        return true;
      }
      if (isRecord(instance.config)) {
        for (const key of SENSITIVE_PROVIDER_INSTANCE_CONFIG_KEYS) {
          const value = instance.config[key];
          if (
            typeof value === "string" &&
            value.length > 0 &&
            instance.config[`${key}Redacted`] !== true
          ) {
            return true;
          }
        }
      }
    }
    return false;
  };

  const loadSettingsFromDisk = (passwordSnapshots: ProviderPasswordSnapshots) =>
    Effect.gen(function* () {
      const exists = yield* fs.exists(settingsPath).pipe(
        Effect.mapError(
          (cause) =>
            new ServerSettingsError({
              settingsPath,
              detail: "failed to check settings file existence",
              cause,
            }),
        ),
      );
      if (!exists) {
        return {
          settings: yield* withCredentialState(DEFAULT_SERVER_SETTINGS),
          revision: 0,
          migrated: false,
          legacyProviderImports: EMPTY_LEGACY_PROVIDER_IMPORTS,
        };
      }

      const raw = yield* fs.readFileString(settingsPath).pipe(
        Effect.mapError(
          (cause) =>
            new ServerSettingsError({
              settingsPath,
              detail: "failed to read settings file",
              cause,
            }),
        ),
      );
      const decoded = decodeSettingsFromJson(settingsPath, raw);
      if (decoded._tag === "UnsupportedVersion") {
        return yield* new ServerSettingsError({
          settingsPath,
          detail: `Settings use format ${decoded.migrationVersion}, but this build supports ${SERVER_SETTINGS_MIGRATION_VERSION}. Update Synara to open them.`,
        });
      }
      if (decoded._tag === "InvalidLegacyImportReceipt") {
        return yield* new ServerSettingsError({
          settingsPath,
          detail: "Legacy provider import metadata is unreadable.",
        });
      }
      if (decoded._tag === "Failure") {
        const quarantinePath = `${settingsPath}.invalid-${Date.now()}`;
        yield* fs.rename(settingsPath, quarantinePath).pipe(Effect.catch(() => Effect.void));
        yield* Effect.logWarning("quarantined invalid settings.json, using defaults", {
          path: settingsPath,
          quarantinePath,
          error: decoded.error,
        });
        return {
          settings: yield* withCredentialState(DEFAULT_SERVER_SETTINGS),
          revision: 0,
          migrated: false,
          legacyProviderImports: EMPTY_LEGACY_PROVIDER_IMPORTS,
        };
      }
      const hasPlaintextInstanceSecrets = hasPlaintextProviderInstanceSecrets(decoded.value);
      const legacyPasswords = readLegacyProviderPasswords(raw);
      yield* Effect.forEach(
        legacyPasswords,
        ([provider, password]) =>
          replaceTrackedProviderPassword(passwordSnapshots, provider, password),
        { discard: true },
      );
      // Materialize every existing redacted secret before startup persists a
      // plaintext-secret discovery. Otherwise an empty redacted marker could be
      // mistaken for a cleared value and remove the still-referenced secret.
      const materializedSettings = yield* materializeProviderEnvironmentSecrets(
        yield* withCredentialState(migrateSettings(decoded.value, decoded.migrationVersion)),
      );
      return {
        settings: materializedSettings,
        revision: decoded.revision,
        legacyProviderImports: decoded.legacyProviderImports,
        migrated:
          hasPlaintextInstanceSecrets ||
          legacyPasswords.size > 0 ||
          decoded.legacyFormat ||
          decoded.migrationVersion !== SERVER_SETTINGS_MIGRATION_VERSION,
      };
    });

  const writeSettingsAtomically = (
    snapshot: ServerSettingsSnapshot,
    imports: LegacyProviderImports,
    afterRename: () => void,
  ) => {
    const envelope =
      imports.providerKinds.length > 0 || imports.instanceIds.length > 0
        ? { ...snapshot, legacyProviderImports: imports }
        : snapshot;
    return writeFileStringAtomically({
      filePath: settingsPath,
      contents: `${JSON.stringify(envelope, null, 2)}\n`,
      afterRename,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            detail: "failed to write settings file",
            cause,
          }),
      ),
    );
  };

  const start = Effect.gen(function* () {
    const shouldStart = yield* Ref.modify(startedRef, (started) => [!started, true]);
    if (!shouldStart) {
      return yield* Deferred.await(startedDeferred);
    }

    const providerSecretSnapshots: ProviderSecretSnapshots = new Map();
    const providerPasswordSnapshots: ProviderPasswordSnapshots = new Map();
    let migrationPublished = false;
    const startup = Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true }).pipe(
        Effect.mapError(
          (cause) =>
            new ServerSettingsError({
              settingsPath,
              detail: "failed to prepare settings directory",
              cause,
            }),
        ),
      );
      const loaded = yield* loadSettingsFromDisk(providerPasswordSnapshots);
      let obsoleteSecretNames: ReadonlySet<string> | undefined;
      if (loaded.migrated) {
        loaded.revision += 1;
        const persisted = yield* persistProviderEnvironmentSecrets(
          loaded.settings,
          loaded.settings,
          providerSecretSnapshots,
        );
        obsoleteSecretNames = persisted.obsoleteSecretNames;
        yield* writeSettingsAtomically(
          {
            revision: loaded.revision,
            migrationVersion: SERVER_SETTINGS_MIGRATION_VERSION,
            settings: persisted.settings,
          },
          loaded.legacyProviderImports,
          () => {
            migrationPublished = true;
          },
        );
        markLiveSecrets(persisted.liveSecretNames);
      }
      yield* Ref.set(settingsRef, loaded.settings);
      yield* Ref.set(revisionRef, loaded.revision);
      if (obsoleteSecretNames) {
        yield* runObsoleteSecretCleanup(obsoleteSecretNames);
      }
    });

    const startupExit = yield* Effect.exit(startup);
    if (startupExit._tag === "Failure") {
      if (!migrationPublished) {
        yield* rollbackCredentialWrites(providerSecretSnapshots, providerPasswordSnapshots);
      }
      yield* Deferred.failCause(startedDeferred, startupExit.cause).pipe(Effect.orDie);
      return yield* Effect.failCause(startupExit.cause);
    }

    yield* Deferred.succeed(startedDeferred, undefined).pipe(Effect.orDie);
  });

  let cachedRawSettings: ServerSettings | undefined;
  let cachedProjectedSettings: ServerSettings | undefined;
  const projectSettings = (settings: ServerSettings) => {
    if (settings === cachedRawSettings && cachedProjectedSettings !== undefined) {
      return cachedProjectedSettings;
    }
    const projected = resolveTextGenerationProvider(gateBetaOnlyProviders(settings));
    cachedRawSettings = settings;
    cachedProjectedSettings = projected;
    return projected;
  };
  const getSettings = Ref.get(settingsRef).pipe(Effect.map(projectSettings));
  const updateSettings = (
    initialPatch: ServerUpdateSettingsInput,
    derivePatch?: (current: ServerSettings) => ServerSettingsPatch,
    syncManagedSlots = false,
  ) =>
    writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const providerSecretSnapshots: ProviderSecretSnapshots = new Map();
        const providerPasswordSnapshots: ProviderPasswordSnapshots = new Map();
        const updateExit = yield* Effect.exit(
          Effect.gen(function* () {
            const disk = yield* loadSettingsFromDisk(providerPasswordSnapshots);
            const current = disk.settings;
            const effectivePatch = yield* prepareAccountChanges(
              settingsPath,
              current,
              derivePatch?.(syncManagedSlots ? current : projectSettings(current)) ?? initialPatch,
            );
            const { patch, imports } = prepareLegacyProviderImport(
              current,
              effectivePatch,
              disk.legacyProviderImports,
            );
            for (const provider of EXTERNAL_SERVER_PROVIDERS) {
              const password = patch.providers?.[provider]?.serverPassword;
              if (password !== undefined) {
                yield* replaceTrackedProviderPassword(
                  providerPasswordSnapshots,
                  provider,
                  password,
                );
              }
            }
            const normalized = yield* normalizeSettings(
              settingsPath,
              current,
              omitProviderPasswords(patch),
            );
            const protectedSettings = syncManagedSlots
              ? normalized
              : yield* protectManagedProviderSlots(
                  settingsPath,
                  current,
                  normalized,
                  initialPatch.providerInstanceChanges,
                );
            const next = yield* withCredentialState(protectedSettings);
            const nextRevision = Math.max(disk.revision, yield* Ref.get(revisionRef)) + 1;
            const {
              settings: persistedSettings,
              liveSecretNames,
              obsoleteSecretNames,
            } = yield* persistProviderEnvironmentSecrets(current, next, providerSecretSnapshots);
            let published = false;
            const writeOutcome = yield* Effect.exit(
              writeSettingsAtomically(
                {
                  revision: nextRevision,
                  migrationVersion: SERVER_SETTINGS_MIGRATION_VERSION,
                  settings: persistedSettings,
                },
                imports,
                () => {
                  published = true;
                },
              ),
            );
            // The renamed settings already refer to the new credentials. Rollback
            // is safe only while the previous file is still the published record.
            if (writeOutcome._tag === "Failure" && !published) {
              return yield* Effect.failCause(writeOutcome.cause);
            }
            markLiveSecrets(liveSecretNames);
            return { next, nextRevision, obsoleteSecretNames, writeOutcome };
          }),
        );
        if (updateExit._tag === "Failure") {
          yield* rollbackCredentialWrites(providerSecretSnapshots, providerPasswordSnapshots);
          return yield* Effect.failCause(updateExit.cause);
        }

        const { next, nextRevision, obsoleteSecretNames, writeOutcome } = updateExit.value;
        yield* Ref.set(settingsRef, next);
        yield* Ref.set(revisionRef, nextRevision);
        yield* emitChange(next);
        if (writeOutcome._tag === "Failure") {
          // The previous directory entry may still survive a crash. Retain its
          // credentials until a later successful write confirms durability.
          for (const name of obsoleteSecretNames) pendingObsoleteSecretNames.add(name);
          return yield* Effect.failCause(writeOutcome.cause);
        }
        yield* runObsoleteSecretCleanup(obsoleteSecretNames);
        return projectSettings(next);
      }),
    );

  return {
    start,
    ready: Deferred.await(startedDeferred),
    getSettings,
    getSettingsView: getSettings.pipe(Effect.map(toServerSettingsView)),
    getSnapshot: Effect.all({ revision: Ref.get(revisionRef), settings: getSettings }).pipe(
      Effect.map(({ revision, settings }) => ({
        revision,
        migrationVersion: SERVER_SETTINGS_MIGRATION_VERSION,
        settings,
      })),
    ),
    updateSettings,
    updateSettingsView: (patch) =>
      updateSettings(patch).pipe(
        Effect.map((settings) => toServerSettingsUpdateView(settings, patch)),
      ),
    syncManagedProviderSlots: (provider, slots) =>
      getSettings.pipe(
        Effect.flatMap((current) =>
          managedProviderSlotsPatch(current, provider, slots).providerInstances === undefined
            ? Effect.succeed(current)
            : updateSettings(
                {},
                (latest) => managedProviderSlotsPatch(latest, provider, slots),
                true,
              ),
        ),
      ),
    subscribeChanges: PubSub.subscribe(changesPubSub).pipe(
      Effect.map((subscription) =>
        Stream.fromSubscription(subscription).pipe(Stream.map(projectSettings)),
      ),
    ),
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub).pipe(Stream.map(projectSettings));
    },
    get streamViews() {
      return Stream.fromPubSub(changesPubSub).pipe(
        Stream.map(projectSettings),
        Stream.map(toServerSettingsView),
      );
    },
  } satisfies ServerSettingsShape;
});

export const ServerSettingsLive = Layer.effect(ServerSettingsService, makeServerSettings).pipe(
  Layer.provide(Layer.mergeAll(ProviderCredentialsLive, ServerSecretStoreLive)),
);
