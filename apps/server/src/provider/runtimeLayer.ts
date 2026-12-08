import { Effect, Layer } from "effect";

import { AgentGatewayCredentialsWithSecretsLive } from "../agentGateway/Layers/AgentGatewayCredentials";
import { ServerSecretStoreLive } from "../auth/Layers/ServerSecretStore";
import { resolveCodexImportHome } from "../codexHomePaths";
import { ServerConfig } from "../config";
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
import { ProviderAdapterRegistryLive } from "./Layers/ProviderAdapterRegistry";
import { ProviderDiscoveryServiceLive } from "./Layers/ProviderDiscoveryService";
import { ProviderHealthLive } from "./Layers/ProviderHealth";
import { makeDurableProviderServiceLive } from "./Layers/ProviderService";
import { ProviderAccountsLive } from "../providerAccounts/Layers/ProviderAccounts";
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
    // Gives gateway-capable sessions their thread-scoped synara_* credentials.
    // OpenCode isolates managed servers before installing MCP; Pi projects
    // the same MCP catalog/dispatcher through its native custom-tool API.
    const agentGatewayCredentialsLayer =
      options.agentGatewayCredentialsLayer ?? AgentGatewayCredentialsWithSecretsLive;
    const settingsLayer = Layer.succeed(ServerSettingsService, serverSettings);
    const adaptersLayer = Layer.mergeAll(
      makeCodexAdapterLive(nativeEventLogger ? { nativeEventLogger } : undefined),
      makeClaudeAdapterLive(nativeEventLogger ? { nativeEventLogger } : undefined),
      makeCursorAdapterLive({}, nativeEventLogger ? { nativeEventLogger } : undefined),
      makeDevinAdapterLive({}, nativeEventLogger ? { nativeEventLogger } : undefined),
      makeAntigravityAdapterLive(),
      makeGrokAdapterLive({}, nativeEventLogger ? { nativeEventLogger } : undefined),
      makeDroidAdapterLive({}, nativeEventLogger ? { nativeEventLogger } : undefined),
      makeOpenCodeAdapterLive({
        ...(nativeEventLogger ? { nativeEventLogger } : {}),
        resolveServerPassword: resolveProviderServerPassword,
      }),
      makePiAdapterLive(nativeEventLogger ? { nativeEventLogger } : undefined),
      makeOmpAdapterLive({}, nativeEventLogger ? { nativeEventLogger } : undefined),
    ).pipe(Layer.provide(agentGatewayCredentialsLayer));
    const adapterRegistryLayer = ProviderAdapterRegistryLive.pipe(
      Layer.provide(Layer.mergeAll(adaptersLayer, providerSessionDirectoryLayer, settingsLayer)),
    );
    const providerAccountsLayer = ProviderAccountsLive.pipe(
      Layer.provide(ServerSecretStoreLive),
      Layer.provide(providerSessionDirectoryLayer),
      Layer.provide(settingsLayer),
    );
    const providerServiceLayer = makeDurableProviderServiceLive({
      codexImportHome: resolveCodexImportHome(stateDir),
      ...(canonicalEventLogger ? { canonicalEventLogger } : {}),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          adapterRegistryLayer,
          providerSessionDirectoryLayer,
          ProviderRuntimeEventRepositoryLive,
          // Provider sessions resolve persisted provider-instance settings before launch.
          settingsLayer,
          ServerSecretStoreLive,
          providerAccountsLayer,
        ),
      ),
    );
    const providerDiscoveryLayer = ProviderDiscoveryServiceLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          adapterRegistryLayer,
          ProviderHealthLive.pipe(Layer.provide(settingsLayer)),
          settingsLayer,
        ),
      ),
    );
    return Layer.mergeAll(
      providerServiceLayer,
      providerDiscoveryLayer,
      adapterRegistryLayer,
      providerSessionDirectoryLayer,
      providerAccountsLayer,
    );
  }).pipe(Effect.provide(ProviderCredentialsLive.pipe(Layer.orDie)), Layer.unwrap);
}
