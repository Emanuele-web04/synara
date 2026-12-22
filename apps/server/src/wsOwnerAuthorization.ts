import {
  type ProjectAgentOverview,
  type StatsUsageAnalyticsScope,
  WsRpcError,
} from "@synara/contracts";
import { Effect } from "effect";

import { CurrentWsSessionRole } from "./wsConnectionSessions";

export const requireWsOwnerSession = Effect.gen(function* () {
  if ((yield* CurrentWsSessionRole) !== "owner") {
    return yield* Effect.fail(
      new WsRpcError({ message: "Owner authorization is required for this operation." }),
    );
  }
});

export const withHubPausePermission = (overview: ProjectAgentOverview) =>
  Effect.gen(function* () {
    const role = yield* CurrentWsSessionRole;
    return { ...overview, canPauseHub: role === "owner" };
  });

export function requireUsageAnalyticsAccess(scope: StatsUsageAnalyticsScope | undefined) {
  return scope === "mac" ? requireWsOwnerSession : Effect.succeed(undefined);
}
