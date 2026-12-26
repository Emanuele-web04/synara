import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ServerConfig } from "./config";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import * as catalog from "./provider/remoteModelCatalog";
import { makeServerProviderLayer, makeServerRuntimeServicesLayer } from "./serverLayers";
import { ServerSettingsService } from "./serverSettings";

describe("makeServerRuntimeServicesLayer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("boots the production runtime composition with server settings available to snapshots", async () => {
    // The eager catalog refresh can otherwise write into the scoped directory during teardown.
    const makeCatalog = catalog.makeRemoteModelCatalog;
    vi.spyOn(catalog, "makeRemoteModelCatalog").mockImplementation((options) =>
      makeCatalog({ ...options, fetchDocument: async () => null }),
    );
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
        return yield* snapshotQuery.getCounts();
      }).pipe(Effect.provide(productionLayer)),
    );

    expect(catalog.makeRemoteModelCatalog).toHaveBeenCalled();
    expect(counts).toEqual({ projectCount: 0, threadCount: 0 });
  });
});
