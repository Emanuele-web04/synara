import {
  type SwarmGetInput,
  type SwarmResolveInput,
  type SwarmStopInput,
  swarmView,
  WS_METHODS,
  type WsRpcError,
} from "@synara/contracts";
import { Effect } from "effect";

import {
  SwarmRepositoryError,
  type SwarmRepositoryShape,
} from "./persistence/Services/SwarmRepository";
import { isServerSwarmsEnabled, SWARMS_UNAVAILABLE_MESSAGE } from "./swarm/swarmGate";

export function makeSwarmRpcHandlers(deps: {
  readonly repository: SwarmRepositoryShape | undefined;
  readonly toRpcError: (cause: unknown, fallbackMessage: string) => WsRpcError;
}) {
  const run = <A>(
    use: (repository: SwarmRepositoryShape) => Effect.Effect<A, SwarmRepositoryError>,
    fallbackMessage: string,
  ) =>
    Effect.suspend(() =>
      deps.repository && isServerSwarmsEnabled()
        ? use(deps.repository)
        : Effect.fail(
            new SwarmRepositoryError({ message: SWARMS_UNAVAILABLE_MESSAGE, code: "unavailable" }),
          ),
    ).pipe(Effect.mapError((cause) => deps.toRpcError(cause, fallbackMessage)));

  return {
    [WS_METHODS.swarmGet]: (input: SwarmGetInput) =>
      run(
        (repository) =>
          Effect.gen(function* () {
            const swarm = yield* repository.get(input.swarmId);
            return swarm && swarmView(swarm, yield* repository.tasks(swarm.id));
          }),
        "Failed to load the swarm",
      ),
    [WS_METHODS.swarmResolve]: (input: SwarmResolveInput) =>
      run(
        (repository) =>
          Effect.gen(function* () {
            const swarm = yield* repository.resolve(input);
            return swarmView(swarm, yield* repository.tasks(swarm.id));
          }),
        "Failed to update the swarm",
      ),
    [WS_METHODS.swarmStop]: (input: SwarmStopInput) =>
      run(
        (repository) =>
          Effect.gen(function* () {
            const swarm = yield* repository.stop(input.swarmId);
            return swarmView(swarm, yield* repository.tasks(swarm.id));
          }),
        "Failed to stop the swarm",
      ),
  };
}
