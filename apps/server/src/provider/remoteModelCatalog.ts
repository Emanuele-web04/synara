import nodePath from "node:path";

import {
  type ProviderKind,
  type ProviderListModelsResult,
  REMOTE_MODEL_CATALOG_URL,
  RemoteModelCatalogDocument,
} from "@synara/contracts";
import { Duration, Effect, Option, Schema, ServiceMap } from "effect";

import { downloadJsonDocument, makeRemoteJsonDocumentSource } from "../remoteJsonDocument.ts";

const REFRESH_AFTER_MS = 6 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 15 * 60 * 1000;
const FORCE_REFRESH_MIN_INTERVAL_MS = 30 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const FORCED_REFRESH_WAIT = Duration.seconds(5);
const MAX_DOCUMENT_BYTES = 256 * 1024;

export interface RemoteModelCatalogShape {
  readonly modelsFor: (
    provider: ProviderKind,
    options: { readonly refresh: boolean },
  ) => Effect.Effect<ProviderListModelsResult["models"]>;
}

export class RemoteModelCatalog extends ServiceMap.Service<
  RemoteModelCatalog,
  RemoteModelCatalogShape
>()("synara/provider/RemoteModelCatalog") {}

const decodeDocument = Schema.decodeUnknownOption(RemoteModelCatalogDocument);

export function parseRemoteModelCatalog(document: unknown): RemoteModelCatalogDocument | null {
  return Option.getOrNull(decodeDocument(document));
}

function catalogModelsFor(
  document: RemoteModelCatalogDocument | null,
  provider: ProviderKind,
): ProviderListModelsResult["models"] {
  if (!document || provider !== "claudeAgent") return [];
  return document.claudeAgent.map(({ slug, name }) => ({ slug, name }));
}

const bareModelId = (model: string) => model.replace(/\[[^\]]+\]$/u, "");

/** Discovery stays authoritative: a remote entry only fills in a model the runtime did not report. */
export function withRemoteCatalogModels(
  result: ProviderListModelsResult,
  remoteModels: ProviderListModelsResult["models"],
): ProviderListModelsResult {
  if (remoteModels.length === 0) return result;
  const discovered = new Set(
    result.models.flatMap((model) =>
      [model.slug, model.resolvedModel]
        .filter((id): id is string => id !== undefined)
        .map(bareModelId),
    ),
  );
  const additions = remoteModels.filter((model) => !discovered.has(model.slug));
  return additions.length === 0 ? result : { ...result, models: [...result.models, ...additions] };
}

export function makeRemoteModelCatalog(options: {
  readonly stateDir: string;
  readonly fetchDocument?: (signal: AbortSignal) => Promise<unknown>;
  readonly now?: () => number;
}): RemoteModelCatalogShape & { readonly close: () => Promise<void> } {
  const source = makeRemoteJsonDocumentSource({
    filePath: nodePath.join(options.stateDir, "remote-model-catalog", "models.json"),
    fetchDocument:
      options.fetchDocument ??
      ((signal) =>
        downloadJsonDocument({
          signal,
          url: REMOTE_MODEL_CATALOG_URL,
          timeoutMs: FETCH_TIMEOUT_MS,
          maxBytes: MAX_DOCUMENT_BYTES,
        })),
    parse: parseRemoteModelCatalog,
    refreshAfterMs: REFRESH_AFTER_MS,
    retryAfterMs: RETRY_AFTER_MS,
    forceRefreshMinIntervalMs: FORCE_REFRESH_MIN_INTERVAL_MS,
    ...(options.now ? { now: options.now } : {}),
  });
  void source.peek();
  return {
    close: source.close,
    modelsFor: (provider, { refresh }) =>
      (refresh
        ? Effect.promise(() => source.refresh()).pipe(
            Effect.timeoutOrElse({
              duration: FORCED_REFRESH_WAIT,
              onTimeout: () => Effect.promise(() => source.peek()),
            }),
          )
        : Effect.promise(() => source.peek())
      ).pipe(Effect.map((document) => catalogModelsFor(document.value, provider))),
  };
}
