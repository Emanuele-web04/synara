// FILE: browserExtension/wire.ts
// Purpose: Wire shapes and limits for the Synara Browser extension link. The frame
//          vocabulary follows anomalyco/browse's relay protocol (MIT, © opencode):
//          `{method, params}` events and `{id, method, params}` -> `{id, result | error}`
//          commands over one WebSocket per browser profile.
// Layer: Desktop browser extension relay

/** The extension protocol this relay speaks. Kept at browse's shape version. */
export const EXTENSION_PROTOCOL_VERSION = 3;
export const MIN_EXTENSION_PROTOCOL_VERSION = 3;

/** The relay's default loopback port; override with SYNARA_BROWSER_EXTENSION_PORT. */
export const DEFAULT_RELAY_PORT = 19_999;
/** The path both the socket and the pairing proofs are bound to. */
export const EXTENSION_PATH = "/extension";
/** The open probe an extension scans before it dials a candidate port. */
export const VERSION_PATH = "/version";

/** Nothing but the handshake is read before authentication, and only this much of it. */
export const MAX_PRE_AUTH_BYTES = 64 * 1024;
export const PRE_AUTH_TIMEOUT_MS = 10_000;
/** A command that never answers fails only itself. */
export const COMMAND_TIMEOUT_MS = 30_000;
export const CDP_TIMEOUT_MS = 60_000;
export const PING_TIMEOUT_MS = 10_000;

export const PAIRING_CODE_LENGTH = 8;
export const PAIRING_CODE_TTL_MS = 10 * 60_000;
export const MAX_PAIRING_FAILURES = 5;
export const MAX_PENDING_CODES = 5;
/** Context for every proof; changing it invalidates every stored token. */
export const PAIRING_CONTEXT = "synara-browser-pairing-v1";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CROCKFORD_SET = new Set(CROCKFORD.split(""));

export type JsonObject = { readonly [key: string]: JsonValue };
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A typed pairing code in canonical form: 8 Crockford characters, I/L read as 1
 * and O as 0, so the printed `XXXX-XXXX` survives a person retyping it.
 */
export function normalizePairingCode(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const code = input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  if (code.length !== PAIRING_CODE_LENGTH) return undefined;
  for (const character of code) if (!CROCKFORD_SET.has(character)) return undefined;
  return code;
}

export function formatPairingCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** `ABCD-EFGH` from random bytes, never carrying a value the code space cannot hold. */
export function newPairingCode(randomBytes: (length: number) => Uint8Array): string {
  const bytes = randomBytes(PAIRING_CODE_LENGTH);
  let code = "";
  for (let index = 0; index < PAIRING_CODE_LENGTH; index += 1) {
    code += CROCKFORD[(bytes[index] ?? 0) % CROCKFORD.length];
  }
  return code;
}

/** The endpoint every proof is bound to: a proof for another port cannot be replayed here. */
export function pairingEndpoint(port: number): string {
  return `127.0.0.1:${port}${EXTENSION_PATH}`;
}

export function validNonce(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 22 &&
    value.length <= 128 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

export function validProfileId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 64 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

export function validToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** Extension -> relay messages accepted before authentication. */
export const PRE_AUTH_METHODS = ["protocol", "hello", "auth.code", "auth.response"] as const;

/** Events an authenticated extension may push. */
export const EXTENSION_EVENTS = [
  "debugger.attached",
  "debugger.detached",
  "debugger.event",
  "tabs.removed",
  "pageStatus",
  "ready",
  "unpair",
] as const;

/** Commands the relay may send an authenticated extension. */
export const EXTENSION_COMMANDS = [
  "ping",
  "debugger.attach",
  "debugger.detach",
  "debugger.readPage",
  "debugger.sendCommand",
  "tabs.create",
  "tabs.adopt",
  "observe.start",
  "observe.read",
  "observe.stop",
  "tabs.remove",
  "tabs.list",
  "tabs.inspect",
  "tabs.keepOpen",
  "network.list",
  "network.quiet",
  "pageStatus.set",
  "pageStatus.clear",
  "action.setBadge",
  "settings.get",
] as const;

export type ExtensionCommandMethod = (typeof EXTENSION_COMMANDS)[number];
export type ExtensionEventMethod = (typeof EXTENSION_EVENTS)[number];

export interface ExtensionCommand {
  readonly id: number;
  readonly method: ExtensionCommandMethod;
  readonly params?: JsonObject;
}

/** `{id, result}` or `{id, error}`; the error is the extension's human-readable reason. */
export type ExtensionReply =
  | { readonly id: number; readonly result?: unknown }
  | { readonly id: number; readonly error: string };

export function parseCommand(value: unknown): ExtensionCommand | null {
  if (!isJsonObject(value)) return null;
  const id = value.id;
  const method = value.method;
  const params = value.params;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return null;
  if (typeof method !== "string") return null;
  if (!(EXTENSION_COMMANDS as readonly string[]).includes(method)) return null;
  if (params !== undefined && !isJsonObject(params)) return null;
  return params === undefined
    ? { id, method: method as ExtensionCommandMethod }
    : { id, method: method as ExtensionCommandMethod, params: params as JsonObject };
}

export function parseReply(value: unknown): ExtensionReply | null {
  if (!isJsonObject(value)) return null;
  const id = value.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return null;
  if (typeof value.error === "string") return { id, error: value.error };
  return "result" in value ? { id, result: value.result } : { id };
}

export function parseEvent(value: unknown): {
  readonly method: ExtensionEventMethod | "hello" | "auth.code" | "auth.response" | "protocol";
  readonly params: Record<string, unknown>;
} | null {
  if (!isJsonObject(value)) return null;
  const method = value.method;
  if (typeof method !== "string") return null;
  if (
    !(EXTENSION_EVENTS as readonly string[]).includes(method) &&
    !(PRE_AUTH_METHODS as readonly string[]).includes(method)
  ) {
    return null;
  }
  const params = value.params;
  if (params !== undefined && !isJsonObject(params)) return null;
  return {
    method: method as ExtensionEventMethod | "hello" | "auth.code" | "auth.response" | "protocol",
    params: (params ?? {}) as Record<string, unknown>,
  };
}

/** WebSocket close codes the extension understands (browse's vocabulary). */
export const CLOSE_CODES = {
  replaced: 4001,
  helloRequired: 4002,
  protocolIncompatible: 4003,
  conflict: 4004,
  pairingRequired: 4005,
  pairingFailed: 4006,
} as const;
