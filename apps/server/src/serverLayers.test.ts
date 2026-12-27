import * as NodeServices from "@effect/platform-node/NodeServices";
import { REMOTE_MODEL_CATALOG_URL } from "@synara/contracts";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ServerConfig } from "./config";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import { makeServerProviderLayer, makeServerRuntimeServicesLayer } from "./serverLayers";
import { ServerSettingsService } from "./serverSettings";

describe("makeServerRuntimeServicesLayer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("boots the production runtime composition with server settings available to snapshots", async () => {
    const download = Promise.withResolvers<AbortSignal>();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url !== REMOTE_MODEL_CATALOG_URL || !init?.signal) throw new Error("Unexpected request");
      const signal = init.signal;
      download.resolve(signal);
      return new Promise<Response>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const serverConfigLayer = ServerConfig.layerTest(process.cwd(), {
      prefix: "synara-server-layers-test-",
    }).pipe(Layer.provide(NodeServices.layer));
    const productionLayer = Layer.empty.pipe(
      Layer.provideMerge(makeServerRuntimeServicesLayer()),
      Layer.provideMerge(makeServerProviderLayer()),
      Layer.provideMerge(SqlitePersistenceMemory),
      Layer.provideMerge(serverConfigLayer),
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(ServerSettingsService.layerTest()),
    );

    const counts = await Effect.runPromise(
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsService;
        yield* serverSettings.start;

        const snapshotQuery = yield* ProjectionSnapshotQuery;
        yield* Effect.promise(() => download.promise);
        return yield* snapshotQuery.getCounts();
      }).pipe(Effect.provide(productionLayer)),
    );

    expect((await download.promise).aborted).toBe(true);
    expect(counts).toEqual({ projectCount: 0, threadCount: 0 });
  });
});
