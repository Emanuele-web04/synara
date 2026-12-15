import { type ServerProviderStatus, WsRpcError } from "@synara/contracts";
import { Effect } from "effect";

import { withoutProviderAccountIdentity } from "./provider/providerStatusCache";
import { CurrentWsSessionRole, type WsSessionRole } from "./wsConnectionSessions";

export function isOwnerRole(role: WsSessionRole): boolean {
  return role === "owner";
}

export const projectProviderStatusesForWsSession = (
  statuses: ReadonlyArray<ServerProviderStatus>,
) =>
  Effect.gen(function* () {
    const role = yield* CurrentWsSessionRole;
    return isOwnerRole(role) ? statuses : statuses.map(withoutProviderAccountIdentity);
  });

export const requireOwnerRole: Effect.Effect<void, WsRpcError> = Effect.gen(function* () {
  if (!isOwnerRole(yield* CurrentWsSessionRole)) {
    return yield* Effect.fail(
      new WsRpcError({ message: "Owner authorization is required for this operation." }),
    );
  }
});
