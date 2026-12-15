// `Effect.tryPromise` wraps rejections in `Cause.UnknownError`; unwrap so the UI gets the AccountErrorCode.

import { WsRpcError } from "@synara/contracts";
import { AccountApiError } from "@synara/shared/account";
import { Cause, Schema } from "effect";

import { PairingVerificationError } from "./hostSecrets/coordinator";

export function unwrapTryPromiseError(cause: unknown): unknown {
  return Cause.isUnknownError(cause) && cause.cause !== undefined ? cause.cause : cause;
}

export function toAccountWsRpcError(rawCause: unknown, fallbackMessage: string): WsRpcError {
  const cause = unwrapTryPromiseError(rawCause);
  if (Schema.is(WsRpcError)(cause)) return cause;
  if (cause instanceof AccountApiError) {
    return new WsRpcError({
      message: cause.message.length > 0 ? cause.message : fallbackMessage,
      code: cause.code,
    });
  }
  return new WsRpcError({
    message: cause instanceof Error && cause.message.length > 0 ? cause.message : fallbackMessage,
    cause,
  });
}

/** The request carried a credential: never attach the cause or request-derived text, since a fetch error can quote the request body. */
export function toSensitiveWsRpcError(rawCause: unknown, fallbackMessage: string): WsRpcError {
  const cause = unwrapTryPromiseError(rawCause);
  if (Schema.is(WsRpcError)(cause)) {
    return new WsRpcError({ message: cause.message, code: cause.code });
  }
  if (cause instanceof AccountApiError) {
    return new WsRpcError({
      message: cause.message.length > 0 ? cause.message : fallbackMessage,
      code: cause.code,
    });
  }
  return new WsRpcError({ message: fallbackMessage });
}

/** The Sync-Key request carries a short credential, so no cause is attached; only attempts remaining is exposed. */
export function toPairingVerificationWsRpcError(
  rawCause: unknown,
  fallbackMessage: string,
): WsRpcError {
  const cause = unwrapTryPromiseError(rawCause);
  if (cause instanceof PairingVerificationError) {
    return new WsRpcError({
      message: cause.message.length > 0 ? cause.message : fallbackMessage,
      code: "sync_key_verification_failed",
      remainingAttempts: cause.remainingAttempts,
    });
  }
  return toSensitiveWsRpcError(cause, fallbackMessage);
}
