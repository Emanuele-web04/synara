import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Sink, Stream } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import { describe, expect, it } from "vitest";
import { SYNARA_HARNESS_POLICY_MARKER } from "../../agentGateway/harnessPolicy.ts";
import { ServerConfig } from "../../config.ts";

import { makeOmpAdapter, takeOmpSynaraHarnessPolicyTextPart } from "./OmpAdapter.ts";

describe("OMP Synara harness policy", () => {
  it("delivers private scoped host context once", () => {
    const state: { harnessPolicyDelivered?: boolean } = {};
    expect(takeOmpSynaraHarnessPolicyTextPart(state, true)?.text).toContain(
      SYNARA_HARNESS_POLICY_MARKER,
    );
    expect(takeOmpSynaraHarnessPolicyTextPart(state, true)).toBeNull();
  });
});

describe("OmpAdapter model discovery", () => {
  it("returns only the CLI catalog without reading role config, sharing it across projects", async () => {
    let spawns = 0;
    const spawner = ChildProcessSpawner.make((command) => {
      expect(command).toMatchObject({ command: "/bin/omp-fixture", args: ["models", "--json"] });
      spawns += 1;
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(0x7fff_fffe),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: Sink.drain,
          stdout: Stream.make(
            new TextEncoder().encode(
              JSON.stringify({
                models: [
                  {
                    selector: "upstream/model",
                    name: "Model",
                    provider: "upstream",
                    thinking: ["high"],
                  },
                ],
              }),
            ),
          ),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      );
    });
    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const adapter = yield* makeOmpAdapter({ binaryPath: "/bin/omp-fixture" }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(FileSystem.FileSystem, {
            ...fileSystem,
            exists: () => Effect.die("Model discovery must not inspect config files."),
            readFileString: () => Effect.die("Model discovery must not read role config."),
          }),
        );
        const listModels = adapter.listModels!;
        const first = yield* listModels({ provider: "omp", cwd: "/first" });
        const second = yield* listModels({ provider: "omp", cwd: "/second" });
        return { first, second };
      }).pipe(
        Effect.scoped,
        Effect.provide(ServerConfig.layerTest("/server/cwd", { prefix: "omp-discovery-" })),
        Effect.provide(NodeServices.layer),
      ),
    );

    expect(results.first).toEqual({
      models: [
        {
          slug: "upstream/model",
          name: "Model",
          upstreamProviderId: "upstream",
          supportedReasoningEfforts: [{ value: "high", label: "High", kind: "level", rank: 5 }],
        },
      ],
      source: "omp-cli",
      cached: false,
    });
    expect(results.second).toEqual({ ...results.first, cached: true });
    expect(spawns).toBe(1);
  });
});
