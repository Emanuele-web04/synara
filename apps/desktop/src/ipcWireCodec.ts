// FILE: ipcWireCodec.ts
// Purpose: Binary and deduplicated Electron IPC payload helpers shared by preload and main.
// Layer: Desktop IPC wire codec (sandbox-safe; no Node-only imports)
// Exports: sliceTightUint8Array, decodeBase64ToTightUint8Array, parsePngDataUrlToBytes,
//          hashBytesHex, encodeVoiceTranscriptionForIpc, encodeClipboardPngForIpc,
//          createContextMenuIconWireSender, createContextMenuIconWireCache,
//          createNotificationIconWireSender, createNotificationIconWireCache,
//          BrowserPreviewWireResult, DesktopVoiceTranscriptionWireInput

import type { DesktopContextMenuItem, ServerVoiceTranscriptionInput } from "@synara/contracts";

const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

/**
 * Ensures a Uint8Array owns an exact-sized backing ArrayBuffer.
 * Electron IPC uses V8 structured clone, which serializes the entire underlying
 * `view.buffer` — a `.subarray()` of a 64 KiB socket chunk otherwise clones all 64 KiB.
 */
export function sliceTightUint8Array(bytes: Uint8Array): Uint8Array {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes;
  }
  return new Uint8Array(bytes);
}

export function decodeBase64ToTightUint8Array(rawBase64: string): Uint8Array | null {
  const normalized = rawBase64.trim().replace(/\s+/g, "");
  if (normalized.length === 0) return null;
  try {
    const binary = atob(normalized);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function parsePngDataUrlToBytes(dataUrl: string): Uint8Array | null {
  const trimmed = dataUrl.trim();
  if (!trimmed.startsWith(PNG_DATA_URL_PREFIX)) return null;
  const bytes = decodeBase64ToTightUint8Array(trimmed.slice(PNG_DATA_URL_PREFIX.length));
  return bytes && bytes.byteLength > 0 ? bytes : null;
}

/** Deterministic 64-bit FNV-1a hex digest for fast, sandbox-safe binary frame deduplication. */
export function hashBytesHex(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const b = bytes[i]!;
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= b ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}-${bytes.byteLength.toString(16)}`;
}

// ---------------------------------------------------------------------------
// Browser capturePreview binary + unchanged-frame wire contract
// ---------------------------------------------------------------------------

export type BrowserPreviewWireResult =
  | { readonly kind: "unchanged" }
  | { readonly kind: "frame"; readonly hash: string; readonly jpeg: Uint8Array }
  | null;

// ---------------------------------------------------------------------------
// Voice transcription binary IPC contract
// ---------------------------------------------------------------------------

export interface DesktopVoiceTranscriptionWireInput extends Omit<
  ServerVoiceTranscriptionInput,
  "audioBase64"
> {
  readonly audioBytes?: Uint8Array;
  readonly audioBase64?: string;
}

export function encodeVoiceTranscriptionForIpc(
  input: ServerVoiceTranscriptionInput,
): DesktopVoiceTranscriptionWireInput {
  const audioBytes = decodeBase64ToTightUint8Array(input.audioBase64);
  if (!audioBytes) return input;
  const { audioBase64: _dropped, ...rest } = input;
  return { ...rest, audioBytes };
}

// ---------------------------------------------------------------------------
// Clipboard PNG binary IPC helper
// ---------------------------------------------------------------------------

export function encodeClipboardPngForIpc(dataUrl: string): Uint8Array | string {
  const bytes = parsePngDataUrlToBytes(dataUrl);
  return bytes ?? dataUrl;
}

// ---------------------------------------------------------------------------
// Bounded FIFO icon caches (context menus + notifications)
// ---------------------------------------------------------------------------

function touchBoundedKey(order: Set<string>, key: string, maxEntries: number): void {
  if (order.has(key)) {
    order.delete(key);
  } else if (order.size >= maxEntries) {
    const oldest = order.keys().next();
    if (!oldest.done) order.delete(oldest.value);
  }
  order.add(key);
}

function setBoundedCache<V>(
  cache: Map<string, V>,
  key: string,
  value: V,
  maxEntries: number,
): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= maxEntries) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, value);
}

export interface DesktopContextMenuWireItem<T extends string = string> extends Omit<
  DesktopContextMenuItem<T>,
  "children"
> {
  readonly iconCacheKey?: string;
  readonly iconPngBytes?: Uint8Array;
  readonly children?: readonly DesktopContextMenuWireItem<T>[];
}

export function createContextMenuIconWireSender(maxEntries = 128) {
  const sentKeys = new Set<string>();

  const encodeItem = <T extends string>(
    item: DesktopContextMenuItem<T>,
  ): DesktopContextMenuWireItem<T> => {
    const children = item.children ? item.children.map(encodeItem) : undefined;
    if (typeof item.iconDataUrl !== "string") {
      return children ? { ...item, children } : item;
    }
    const pngBytes = parsePngDataUrlToBytes(item.iconDataUrl);
    if (!pngBytes) {
      return children ? { ...item, children } : item;
    }
    const cacheKey = hashBytesHex(pngBytes);
    const { iconDataUrl: _dropped, ...rest } = item;
    if (sentKeys.has(cacheKey)) {
      touchBoundedKey(sentKeys, cacheKey, maxEntries);
      return {
        ...rest,
        iconCacheKey: cacheKey,
        ...(children ? { children } : {}),
      };
    }
    touchBoundedKey(sentKeys, cacheKey, maxEntries);
    return {
      ...rest,
      iconCacheKey: cacheKey,
      iconPngBytes: pngBytes,
      ...(children ? { children } : {}),
    };
  };

  return {
    encode<T extends string>(
      items: readonly DesktopContextMenuItem<T>[],
    ): DesktopContextMenuWireItem<T>[] {
      return items.map(encodeItem);
    },
    clear(): void {
      sentKeys.clear();
    },
  };
}

export function createContextMenuIconWireCache<TIcon>(
  decodePng: (pngBytes: Uint8Array) => TIcon | undefined,
  maxEntries = 128,
) {
  const cache = new Map<string, TIcon>();
  return {
    resolve(item: {
      readonly iconCacheKey?: unknown;
      readonly iconPngBytes?: unknown;
      readonly iconDataUrl?: unknown;
    }): TIcon | undefined {
      const cacheKey = typeof item.iconCacheKey === "string" ? item.iconCacheKey : null;
      if (item.iconPngBytes instanceof Uint8Array && item.iconPngBytes.byteLength > 0) {
        const icon = decodePng(item.iconPngBytes);
        if (icon && cacheKey) {
          setBoundedCache(cache, cacheKey, icon, maxEntries);
        }
        return icon;
      }
      if (cacheKey) {
        const cached = cache.get(cacheKey);
        if (cached !== undefined) {
          setBoundedCache(cache, cacheKey, cached, maxEntries);
          return cached;
        }
      }
      if (typeof item.iconDataUrl === "string") {
        const pngBytes = parsePngDataUrlToBytes(item.iconDataUrl);
        if (!pngBytes) return undefined;
        const icon = decodePng(pngBytes);
        if (icon && cacheKey) {
          setBoundedCache(cache, cacheKey, icon, maxEntries);
        }
        return icon;
      }
      return undefined;
    },
    clear(): void {
      cache.clear();
    },
  };
}

export interface DesktopNotificationWireInput {
  readonly title?: unknown;
  readonly body?: unknown;
  readonly silent?: unknown;
  readonly suppressWhenForeground?: unknown;
  readonly threadId?: unknown;
  readonly icon?: unknown;
  readonly iconCacheKey?: string;
  readonly iconPngBytes?: Uint8Array;
}

export function createNotificationIconWireSender(maxEntries = 32) {
  const sentKeys = new Set<string>();
  return {
    encode(input: DesktopNotificationWireInput): DesktopNotificationWireInput {
      if (typeof input.icon !== "string") return input;
      const pngBytes = parsePngDataUrlToBytes(input.icon);
      if (!pngBytes) return input;
      const cacheKey = hashBytesHex(pngBytes);
      const { icon: _dropped, ...rest } = input;
      if (sentKeys.has(cacheKey)) {
        touchBoundedKey(sentKeys, cacheKey, maxEntries);
        return { ...rest, iconCacheKey: cacheKey };
      }
      touchBoundedKey(sentKeys, cacheKey, maxEntries);
      return { ...rest, iconCacheKey: cacheKey, iconPngBytes: pngBytes };
    },
    clear(): void {
      sentKeys.clear();
    },
  };
}

export function createNotificationIconWireCache<TIcon>(
  decodePng: (pngBytes: Uint8Array) => TIcon | undefined,
  maxBytes: number,
  maxEntries = 32,
) {
  const cache = new Map<string, TIcon>();
  return {
    resolve(input: DesktopNotificationWireInput | null | undefined): TIcon | undefined {
      if (!input) return undefined;
      const cacheKey = typeof input.iconCacheKey === "string" ? input.iconCacheKey : null;
      if (
        input.iconPngBytes instanceof Uint8Array &&
        input.iconPngBytes.byteLength > 0 &&
        input.iconPngBytes.byteLength <= maxBytes
      ) {
        const icon = decodePng(input.iconPngBytes);
        if (icon && cacheKey) {
          setBoundedCache(cache, cacheKey, icon, maxEntries);
        }
        return icon;
      }
      if (cacheKey) {
        const cached = cache.get(cacheKey);
        if (cached !== undefined) {
          setBoundedCache(cache, cacheKey, cached, maxEntries);
          return cached;
        }
      }
      if (typeof input.icon === "string") {
        const pngBytes = parsePngDataUrlToBytes(input.icon);
        if (!pngBytes || pngBytes.byteLength > maxBytes) return undefined;
        const icon = decodePng(pngBytes);
        if (icon && cacheKey) {
          setBoundedCache(cache, cacheKey, icon, maxEntries);
        }
        return icon;
      }
      return undefined;
    },
    clear(): void {
      cache.clear();
    },
  };
}
