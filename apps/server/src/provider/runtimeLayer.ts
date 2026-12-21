import { Effect, Layer, Stream } from "effect";

import { AgentGatewayCredentialsWithSecretsLive } from "../agentGateway/Layers/AgentGatewayCredentials";
import { ServerSecretStoreLive } from "../auth/Layers/ServerSecretStore";
import { resolveCodexImportHome } from "../codexHomePaths";
import { ServerConfig } from "../config";
import { makeMateCoordinatorLookup } from "../persistence/Layers/MateRepository";
import {
  makeProviderServerPasswordResolver,
  ProviderCredentials,
  ProviderCredentialsLive,
} from "../providerCredentials";
import { ServerSettingsService } from "../serverSettings";
import { makeClaudeAdapterLive } from "./Layers/ClaudeAdapter";
import { makeCodexAdapterLive } from "./Layers/CodexAdapter";
import { makeCursorAdapterLive } from "./Layers/CursorAdapter";
import { makeDevinAdapterLive } from "./Layers/DevinAdapter";
import { makeEventNdjsonLogger } from "./Layers/EventNdjsonLogger";
import { makeAntigravityAdapterLive } from "./Layers/AntigravityAdapter";
import { makeDroidAdapterLive } from "./Layers/DroidAdapter";
import { makeGrokAdapterLive } from "./Layers/GrokAdapter";
import { makeOpenCodeAdapterLive } from "./Layers/OpenCodeAdapter";
import { makePiAdapterLive } from "./Layers/PiAdapter";
import { makeOmpAdapterLive } from "./Layers/OmpAdapter";
import { makeMistralVibeAdapterLive } from "./Layers/MistralVibeAdapter";
import { ProviderAdapterRegistryLive } from "./Layers/ProviderAdapterRegistry";
import { ProviderDiscoveryServiceLive } from "./Layers/ProviderDiscoveryService";
import { makeRemoteModelCatalog, RemoteModelCatalog } from "./remoteModelCatalog";
import { ProviderHealthLive } from "./Layers/ProviderHealth";
import { makeDurableProviderServiceLive } from "./Layers/ProviderService";
import { ProviderSessionDirectoryLive } from "./Layers/ProviderSessionDirectory";
import { ProviderSessionRuntimeRepositoryLive } from "../persistence/Layers/ProviderSessionRuntime";
import { ProviderRuntimeEventRepositoryLive } from "../persistence/Layers/ProviderRuntimeEvents";

export function makeServerProviderLayer(
  options: {
    readonly agentGatewayCredentialsLayer?: typeof AgentGatewayCredentialsWithSecretsLive;
  } = {},
) {
  return Effect.gen(function* () {
    const credentials = yield* ProviderCredentials;
    const serverSettings = yield* ServerSettingsService;
    yield* serverSettings.start.pipe(Effect.orDie);
    const changes = yield* serverSettings.subscribeChanges;
    let idleTimeout = (yield* serverSettings.getSettings.pipe(Effect.orDie)).turnIdleTimeout;
    yield* changes.pipe(
      Stream.runForEach((settings) =>
        Effect.sync(() => {
          idleTimeout = settings.turnIdleTimeout;
        }),
      ),
      Effect.forkScoped,
    );
    const watchdogOptions = { readTurnIdleTimeout: () => idleTimeout };

    const resolveProviderServerPassword = makeProviderServerPasswordResolver(credentials);
    const { logProviderEvents, providerEventLogPath, stateDir } = yield* ServerConfig;
    const nativeEventLogger = logProviderEvents
      ? yield* makeEventNdjsonLogger(providerEventLogPath, {
          stream: "native",
        })
      : undefined;
    const canonicalEventLogger = logProviderEvents
      ? yield* makeEventNdjsonLogger(providerEventLogPath, {
          stream: "canonical",
        })
      : undefined;
    const providerSessionDirectoryLayer = ProviderSessionDirectoryLive.pipe(
      Layer.provide(ProviderSessionRuntimeRepositoryLive),
    );
    const agentGatewayCredentialsLayer =
      options.agentGatewayCredentialsLayer ?? AgentGatewayCredentialsWithSecretsLive;
    const settingsLayer = Layer.succeed(ServerSettingsService, serverSettings);
    const providerHealthLayer = ProviderHealthLive.pipe(Layer.provide(settingsLayer));
    const timedAdapterOptions = {
      ...watchdogOptions,
      ...(nativeEventLogger ? { nativeEventLogger } : {}),
    };
    const adaptersLayer = Layer.mergeAll(
      makeCodexAdapterLive(timedAdapterOptions),
      makeClaudeAdapterLive(nativeEventLogger ? { nativeEventLogger } : undefined).pipe(
        Layer.provide(providerHealthLayer),
      ),
      makeCursorAdapterLive({}, timedAdapterOptions),
      makeDevinAdapterLive({}, timedAdapterOptions),
      makeAntigravityAdapterLive(watchdogOptions),
      makeGrokAdapterLive({}, timedAdapterOptions),
      makeDroidAdapterLive({}, timedAdapterOptions),
      makeOpenCodeAdapterLive({
        ...(nativeEventLogger ? { nativeEventLogger } : {}),
        resolveServerPassword: resolveProviderServerPassword,
      }),
      makePiAdapterLive(nativeEventLogger ? { nativeEventLogger } : undefined),
      makeOmpAdapterLive({}, timedAdapterOptions),
      makeMistralVibeAdapterLive({}, timedAdapterOptions),
    ).pipe(Layer.provide(agentGatewayCredentialsLayer));
    const adapterRegistryLayer = ProviderAdapterRegistryLive.pipe(
      Layer.provide(Layer.mergeAll(adaptersLayer, providerSessionDirectoryLayer, settingsLayer)),
    );
    const providerServiceLayer = makeDurableProviderServiceLive({
      providerIsEnabled: (provider) =>
        serverSettings.getSettings.pipe(
          Effect.orDie,
          Effect.map((settings) => settings.providers[provider].enabled),
        ),
      codexImportHome: resolveCodexImportHome(stateDir),
      isMateCoordinator: yield* makeMateCoordinatorLookup,
      ...(canonicalEventLogger ? { canonicalEventLogger } : {}),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          adapterRegistryLayer,
          providerSessionDirectoryLayer,
          ProviderRuntimeEventRepositoryLive,
          settingsLayer,
          ServerSecretStoreLive,
        ),
      ),
    );
    const providerDiscoveryLayer = ProviderDiscoveryServiceLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          adapterRegistryLayer,
          providerHealthLayer,
          settingsLayer,
          Layer.succeed(RemoteModelCatalog, makeRemoteModelCatalog({ stateDir })),
        ),
      ),
    );
    return Layer.mergeAll(
      providerServiceLayer,
      providerDiscoveryLayer,
      adapterRegistryLayer,
      providerSessionDirectoryLayer,
    );
  }).pipe(Effect.provide(ProviderCredentialsLive.pipe(Layer.orDie)), Layer.unwrap);
}
