import { randomUUID } from "node:crypto";
import type { AuthAccessOrigin } from "./auth/Services/SessionCredentialService";
import { CurrentArtifactDevice } from "./artifactSessions";
import { CurrentDesktopUpdateAuthority } from "./desktopUpdateRpc";

import { Effect, Layer, Scope, ServiceMap } from "effect";
import { RpcSerialization } from "effect/unstable/rpc";

import {
  CurrentManagedAttachmentPrincipal,
  type ManagedAttachmentPrincipal,
} from "./managedAttachmentPrincipal";

export type WsSessionRole = "owner" | "client";

export const CurrentWsSessionRole = ServiceMap.Reference<WsSessionRole>(
  "synara/ws/CurrentSessionRole",
  { defaultValue: () => "client" },
);

export interface WsConnectionSession {
  readonly role: WsSessionRole;
  readonly accessOrigin?: AuthAccessOrigin | null;
  readonly attachmentPrincipal: ManagedAttachmentPrincipal;
  readonly artifactDevice?: (() => boolean) | undefined;
  readonly desktopUpdateAuthority?: string | undefined;
}

/** Set server-side on the upgrade request, overriding any client value; logical header overrides are stripped before the merge. */
export const WS_CONNECTION_SESSION_HEADER = "x-synara-ws-connection-session";

export function withoutWsConnectionSessionHeaders(
  serialization: RpcSerialization.RpcSerialization["Service"],
): RpcSerialization.RpcSerialization["Service"] {
  return {
    ...serialization,
    makeUnsafe: () => {
      const parser = serialization.makeUnsafe();
      return {
        encode: parser.encode,
        decode: (data) =>
          parser.decode(data).map((message) => {
            if (
              !message ||
              typeof message !== "object" ||
              !("_tag" in message) ||
              message._tag !== "Request" ||
              !("headers" in message) ||
              !Array.isArray(message.headers) ||
              message.headers.length === 0
            )
              return message;
            // Effect appends logical headers after upgrade headers; remove only our reserved key, including case variants, before that merge.
            return {
              ...message,
              headers: message.headers.filter(
                (header: unknown) =>
                  !Array.isArray(header) ||
                  typeof header[0] !== "string" ||
                  header[0].toLowerCase() !== WS_CONNECTION_SESSION_HEADER,
              ),
            };
          }),
      };
    },
  };
}

export interface WsConnectionSessionsShape {
  readonly register: (session: WsConnectionSession) => Effect.Effect<string, never, Scope.Scope>;
  readonly lookup: (key: string | undefined) => WsConnectionSession | undefined;
  readonly onClose: (key: string, cleanup: () => void) => boolean;
}

export class WsConnectionSessions extends ServiceMap.Service<
  WsConnectionSessions,
  WsConnectionSessionsShape
>()("synara/ws/WsConnectionSessions") {}

export const makeWsConnectionSessions = Effect.sync(() => {
  const sessions = new Map<
    string,
    { readonly session: WsConnectionSession; readonly cleanups: Set<() => void> }
  >();
  return {
    register: (session: WsConnectionSession) =>
      Effect.gen(function* () {
        const key = randomUUID();
        const cleanups = new Set<() => void>();
        sessions.set(key, { session, cleanups });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            sessions.delete(key);
            for (const cleanup of cleanups) cleanup();
            cleanups.clear();
          }),
        );
        return key;
      }),
    lookup: (key: string | undefined) =>
      key === undefined ? undefined : sessions.get(key)?.session,
    onClose: (key: string, cleanup: () => void) => {
      const connection = sessions.get(key);
      if (!connection) return false;
      connection.cleanups.add(cleanup);
      return true;
    },
  } satisfies WsConnectionSessionsShape;
});

export const WsConnectionSessionsLive = Layer.effect(
  WsConnectionSessions,
  makeWsConnectionSessions,
);

export function provideWsConnectionSession<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  session: WsConnectionSession | undefined,
): Effect.Effect<A, E, R> {
  return session
    ? effect.pipe(
        Effect.provideService(CurrentArtifactDevice, session.artifactDevice),
        Effect.provideService(CurrentWsSessionRole, session.role),
        Effect.provideService(CurrentManagedAttachmentPrincipal, session.attachmentPrincipal),
        Effect.provideService(CurrentDesktopUpdateAuthority, session.desktopUpdateAuthority),
      )
    : effect;
}
