import {
  AccountErrorCode as AccountErrorCodeSchema,
  AccountProfileHandle,
  type AccountErrorCode,
  type AccountMe,
  type AccountProfile,
  type AccountStatus,
} from "@synara/contracts";
import { Schema } from "effect";

export const VERIFICATION_CODE_LENGTH = 6;

export const RESEND_COOLDOWN_SECONDS = 60;

export function readAccountErrorCode(error: unknown): AccountErrorCode | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = (error as { code: unknown }).code;
  return typeof code === "string" ? (code as AccountErrorCode) : null;
}

export function sanitizeVerificationCodeInput(value: string): string {
  return value.replace(/[^0-9]/g, "").slice(0, VERIFICATION_CODE_LENGTH);
}

export function formatResendCountdown(secondsLeft: number): string {
  const clamped = Math.max(0, Math.ceil(secondsLeft));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** Checked structurally, not by instanceof: the rejection crosses serialization and runtime boundaries, so only tags and shapes survive. */
export function isSignInCancellation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if (error instanceof DOMException && error.name === "AbortError") return true;
  const candidate = error as { _tag?: unknown; code?: unknown; message?: unknown };
  if (candidate._tag === "WsTransportRequestInterruptedError") return true;
  if (candidate._tag === "Interrupted" || candidate._tag === "InterruptedException") return true;
  // Matching the message is defense in depth: this runtime wording was seen rendered in the dialog and no account error spells it.
  if (typeof candidate.message === "string" && /fibers?\s+interrupted/i.test(candidate.message)) {
    return true;
  }
  return false;
}

const TRUSTED_ACCOUNT_ERROR_TAGS: ReadonlySet<string> = new Set(["WsRpcError"]);

/** Never show an arbitrary Error.message: transport and runtime internals ("socket hang up") are not copy. */
export function accountErrorMessage(error: unknown, fallback: string): string {
  if (typeof error !== "object" || error === null) return fallback;
  const candidate = error as { _tag?: unknown; code?: unknown; message?: unknown };
  const message = typeof candidate.message === "string" ? candidate.message.trim() : "";
  if (message.length === 0) return fallback;

  const trusted =
    (typeof candidate._tag === "string" && TRUSTED_ACCOUNT_ERROR_TAGS.has(candidate._tag)) ||
    (typeof candidate.code === "string" && Schema.is(AccountErrorCodeSchema)(candidate.code));
  return trusted ? message : fallback;
}

export function sanitizeHandleInput(value: string): string {
  return value
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 30);
}

export function handleFormatError(handle: string): string | null {
  if (handle.length === 0) return "Pick a handle.";
  // Assigned first so the guard doesn't narrow `handle` to the branded type.
  const valid: boolean = Schema.is(AccountProfileHandle)(handle);
  if (valid) return null;
  if (handle.length < 3) return "Handles need at least 3 characters.";
  return "Use lowercase letters, numbers, and hyphens; start and end with a letter or number.";
}

export function accountInitial(name: string): string {
  const first = [...name.trim()][0];
  return first ? first.toUpperCase() : "?";
}

export function accountFirstName(me: AccountMe): string {
  const display = me.profile?.displayName ?? me.name;
  return display.trim().split(/\s+/)[0] ?? display;
}

export function publicProfileUrl(handle: string): string {
  return new URL(
    `/@${encodeURIComponent(handle)}`,
    import.meta.env.VITE_PROFILES_PUBLIC_ORIGIN || "https://trysynara.com",
  ).href;
}

export function publicProfileDisplayUrl(handle: string): string {
  return publicProfileUrl(handle).replace(/^https?:\/\//, "");
}

export function profileShareUrl(
  profile: Pick<AccountProfile, "handle" | "public"> | null | undefined,
  publicProfileAvailable: boolean | undefined,
): string | null {
  return profile?.public === true && publicProfileAvailable === true
    ? publicProfileUrl(profile.handle)
    : null;
}

export interface AccountAvailability {
  readonly me: AccountMe | null;
  readonly statusPending: boolean;
  readonly statusUnavailable: boolean;
  readonly signedOut: boolean;
}

/** me === null cannot tell signed out from could-not-ask; keying sign-in off it showed a failed read (launch, wake, blip) as a lost session. */
export function resolveAccountAvailability(input: {
  readonly status: AccountStatus | null;
  readonly pending: boolean;
  readonly error: boolean;
}): AccountAvailability {
  return {
    me: input.status?.state === "signed-in" ? input.status.me : null,
    statusPending: input.status === null && input.pending,
    statusUnavailable: input.status === null && input.error,
    signedOut: input.status?.state === "signed-out",
  };
}
