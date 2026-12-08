// FILE: extension/src/protocol.ts
// Purpose: The extension's half of the Synara Browser relay protocol. The frame
//          vocabulary and handshake mirror anomalyco/browse's relay protocol (MIT,
//          © opencode), which this product is built on; the Synara pairing context
//          is ours, so a browse relay and a Synara relay can never accept each
//          other's tokens.
// Layer: Synara Browser extension

export const PROTOCOL_VERSION = 3;
export const DEFAULT_PORT = 19_999;
export const EXTENSION_PATH = "/extension";
export const PAIRING_CONTEXT = "synara-browser-pairing-v1";

export interface JsonObject {
  readonly [key: string]: JsonValue;
}
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

export interface ExtensionEvent {
  readonly method: string;
  readonly params?: JsonObject;
}

export interface ExtensionCommand {
  readonly id: number;
  readonly method: string;
  readonly params?: JsonObject;
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseMessage(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function numberParam(params: Record<string, unknown> | undefined, key: string): number {
  const value = params?.[key];
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`Missing number param: ${key}`);
  return value;
}

export function stringParam(params: Record<string, unknown> | undefined, key: string): string {
  const value = params?.[key];
  if (typeof value !== "string") throw new Error(`Missing string param: ${key}`);
  return value;
}
