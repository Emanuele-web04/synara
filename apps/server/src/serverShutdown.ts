import { createHash, timingSafeEqual } from "node:crypto";

import { Deferred, Effect } from "effect";

import type { ServerConfigShape } from "./config";
import { isLoopbackHost } from "./startupAccess";

export const DESKTOP_SHUTDOWN_ROUTE_PATH = "/api/desktop/shutdown";

/** Shares the desktop-owner shutdown credential: whoever can stop the backend may also stop its computer input. */
export const DESKTOP_COMPUTER_EMERGENCY_STOP_ROUTE_PATH = "/api/desktop/computer/emergency-stop";

export interface ServerShutdownController {
  readonly requestStop: Effect.Effect<boolean, never>;
  readonly stopSignal: Effect.Effect<void, never>;
}

export const makeServerShutdownController = Effect.fn(function* () {
  const stopRequested = yield* Deferred.make<void>();

  return {
    requestStop: Deferred.succeed(stopRequested, undefined),
    stopSignal: Deferred.await(stopRequested),
  } satisfies ServerShutdownController;
});

export type DesktopShutdownAuthorization =
  | { readonly authorized: true }
  | {
      readonly authorized: false;
      readonly reason: "unavailable" | "unauthorized";
      readonly status: 404 | 401;
    };

function digestToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

/** Hash both values so timingSafeEqual always gets fixed-length buffers, even for malformed or attacker-controlled input. */
export function matchesDesktopShutdownToken(expected: string, presented: string): boolean {
  return timingSafeEqual(digestToken(expected), digestToken(presented));
}

export function isDesktopShutdownLoopbackPeer(remoteAddress: string | null | undefined): boolean {
  const normalized = remoteAddress?.trim().toLowerCase();
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "::ffff:127.0.0.1";
}

function readBearerToken(authorization: string | undefined): string | undefined {
  const match = /^Bearer ([^\s]+)$/iu.exec(authorization ?? "");
  return match?.[1];
}

export function authorizeDesktopShutdown(input: {
  readonly config: Pick<ServerConfigShape, "mode" | "host" | "publicUrl" | "desktopShutdownToken">;
  readonly remoteAddress: string | null | undefined;
  readonly authorization: string | undefined;
}): DesktopShutdownAuthorization {
  const expectedToken = input.config.desktopShutdownToken;
  if (
    input.config.mode !== "desktop" ||
    !isLoopbackHost(input.config.host) ||
    input.config.publicUrl !== undefined ||
    !isDesktopShutdownLoopbackPeer(input.remoteAddress) ||
    !expectedToken?.trim()
  ) {
    return { authorized: false, reason: "unavailable", status: 404 };
  }

  const presentedToken = readBearerToken(input.authorization);
  if (!presentedToken || !matchesDesktopShutdownToken(expectedToken, presentedToken)) {
    return { authorized: false, reason: "unauthorized", status: 401 };
  }

  return { authorized: true };
}
