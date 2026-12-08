import type { AuthClientMetadata, AuthClientMetadataDeviceType } from "@synara/contracts";
import * as Crypto from "node:crypto";

const SESSION_COOKIE_NAME = "synara_session";

/**
 * The cookie this server reads its browser session from.
 *
 * Web deployments get one stable name. Desktop apps get one name per install
 * (`synara_session_<flavor>`): a desktop host listens on an ephemeral loopback
 * port that changes on every launch, and cookies are keyed by host rather than
 * port, so a port-scoped name stranded a fresh name — and a fresh cookie — on
 * every launch, losing the browser session each time and leaving the old
 * cookie behind forever. The install name keeps the per-app separation the
 * port used to provide (Stable/Beta/Canary/CUA/Remote all share 127.0.0.1 and
 * carry different bundle ids). Without an install name (a desktop-mode server
 * started outside the shell) it falls back to the port.
 */
export function resolveSessionCookieName(input: {
  readonly mode: "web" | "desktop";
  readonly port: number;
  readonly installName?: string | null;
}): string {
  if (input.mode !== "desktop") return SESSION_COOKIE_NAME;
  const installName = input.installName?.trim();
  return installName
    ? `${SESSION_COOKIE_NAME}_${installName}`
    : `${SESSION_COOKIE_NAME}_${input.port}`;
}

/** Older desktop builds named the session cookie after the loopback port. */
export function isLegacyDesktopSessionCookieName(name: string): boolean {
  return /^synara_session_\d+$/u.test(name);
}

export function base64UrlEncode(input: string | Uint8Array): string {
  const buffer = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(input);
  return buffer.toString("base64url");
}

export function base64UrlDecodeUtf8(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export function signPayload(payload: string, secret: Uint8Array): string {
  return Crypto.createHmac("sha256", Buffer.from(secret)).update(payload).digest("base64url");
}

export function timingSafeEqualBase64Url(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "base64url");
  const rightBuffer = Buffer.from(right, "base64url");
  return (
    leftBuffer.length === rightBuffer.length && Crypto.timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function normalizeNonEmptyString(value: string | null | undefined): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeIpAddress(value: string | null | undefined): string | undefined {
  const normalized = normalizeNonEmptyString(value);
  return normalized?.startsWith("::ffff:") ? normalized.slice("::ffff:".length) : normalized;
}

function inferDeviceType(userAgent: string | undefined): AuthClientMetadataDeviceType {
  const normalized = userAgent?.toLowerCase() ?? "";
  if (!normalized) return "unknown";
  if (/bot|crawler|spider|slurp|curl|wget/.test(normalized)) return "bot";
  if (/ipad|tablet/.test(normalized)) return "tablet";
  if (/iphone|android.+mobile|mobile/.test(normalized)) return "mobile";
  return "desktop";
}

function inferBrowser(userAgent: string | undefined): string | undefined {
  const normalized = userAgent?.toLowerCase() ?? "";
  if (!normalized) return undefined;
  if (/edg\//.test(normalized)) return "Edge";
  if (/opr\//.test(normalized)) return "Opera";
  if (/firefox\//.test(normalized)) return "Firefox";
  if (/electron\//.test(normalized)) return "Electron";
  if (/chrome\//.test(normalized) || /crios\//.test(normalized)) return "Chrome";
  if (/safari\//.test(normalized) && !/chrome\//.test(normalized)) return "Safari";
  return undefined;
}

function inferOs(userAgent: string | undefined): string | undefined {
  const normalized = userAgent?.toLowerCase() ?? "";
  if (!normalized) return undefined;
  if (/iphone|ipad|ipod/.test(normalized)) return "iOS";
  if (/android/.test(normalized)) return "Android";
  if (/mac os x|macintosh/.test(normalized)) return "macOS";
  if (/windows nt/.test(normalized)) return "Windows";
  if (/linux/.test(normalized)) return "Linux";
  return undefined;
}

export function deriveAuthClientMetadata(input: {
  readonly headers: Record<string, string | undefined>;
  readonly remoteAddress?: string | null;
  readonly label?: string;
}): AuthClientMetadata {
  const userAgent = normalizeNonEmptyString(input.headers["user-agent"]);
  const ipAddress = normalizeIpAddress(input.remoteAddress);
  const os = inferOs(userAgent);
  const browser = inferBrowser(userAgent);

  return {
    ...(input.label ? { label: input.label } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    ...(userAgent ? { userAgent } : {}),
    deviceType: inferDeviceType(userAgent),
    ...(os ? { os } : {}),
    ...(browser ? { browser } : {}),
  };
}
