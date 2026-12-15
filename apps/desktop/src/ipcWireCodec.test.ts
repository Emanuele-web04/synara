import v8 from "node:v8";
import { describe, expect, it } from "vitest";

import {
  createContextMenuIconWireCache,
  createContextMenuIconWireSender,
  createNotificationIconWireCache,
  createNotificationIconWireSender,
  encodeClipboardPngForIpc,
  encodeVoiceTranscriptionForIpc,
  sliceTightUint8Array,
} from "./ipcWireCodec";

describe("ipcWireCodec", () => {
  it("slices pooled/subarray buffers into tight ArrayBuffers before structured clone", () => {
    const bigChunk = Buffer.alloc(65_536, 0xab);
    const sub = bigChunk.subarray(4, 1_004);
    const tight = sliceTightUint8Array(sub);
    expect(tight.byteLength).toBe(1_000);
    expect(tight.buffer.byteLength).toBe(1_000);
    expect(structuredClone(sub).buffer.byteLength).toBe(65_536);
    expect(structuredClone(tight).buffer.byteLength).toBe(1_000);
  });

  it("encodes voice WAV and clipboard PNG payloads as tight binary Uint8Arrays", () => {
    const rawWav = Buffer.alloc(12_000, 0x33);
    rawWav.write("RIFF", 0, "ascii");
    rawWav.write("WAVE", 8, "ascii");
    const base64Input = {
      audioBase64: rawWav.toString("base64"),
      mimeType: "audio/wav" as const,
      sampleRateHz: 24_000 as const,
      durationMs: 250,
      cwd: "/tmp",
      provider: "codex" as const,
    };
    const encoded = encodeVoiceTranscriptionForIpc(base64Input);
    expect(encoded.audioBytes).toBeInstanceOf(Uint8Array);
    expect(encoded.audioBase64).toBeUndefined();
    expect(Buffer.from(encoded.audioBytes!)).toEqual(rawWav);
    expect(v8.serialize(encoded).byteLength).toBeLessThan(
      v8.serialize(base64Input).byteLength * 0.8,
    );

    const pngBytes = Buffer.alloc(8_000, 0x44);
    const dataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;
    const clipEncoded = encodeClipboardPngForIpc(dataUrl);
    expect(clipEncoded).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(clipEncoded as Uint8Array)).toEqual(pngBytes);
    expect(v8.serialize(clipEncoded).byteLength).toBeLessThan(
      v8.serialize(dataUrl).byteLength * 0.8,
    );
  });

  it("deduplicates context-menu and notification PNG icons across repeated IPC calls", () => {
    const pngBytes = Buffer.alloc(4_000, 0x77);
    const dataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;

    const menuSender = createContextMenuIconWireSender(16);
    const menuCache = createContextMenuIconWireCache((bytes) => Buffer.from(bytes), 16);

    const first = menuSender.encode([
      { id: "copy", label: "Copy", icon: "copy", iconDataUrl: dataUrl },
    ]);
    const second = menuSender.encode([
      { id: "copy", label: "Copy", icon: "copy", iconDataUrl: dataUrl },
    ]);
    expect(first[0]!.iconPngBytes).toBeInstanceOf(Uint8Array);
    expect(second[0]!.iconPngBytes).toBeUndefined();
    expect(second[0]!.iconCacheKey).toBe(first[0]!.iconCacheKey);
    expect(menuCache.resolve(first[0]!)).toEqual(pngBytes);
    expect(menuCache.resolve(second[0]!)).toEqual(pngBytes);
    expect(v8.serialize(second).byteLength).toBeLessThan(v8.serialize(first).byteLength / 10);

    const notifSender = createNotificationIconWireSender(8);
    const notifCache = createNotificationIconWireCache((bytes) => Buffer.from(bytes), 64_000, 8);
    const n1 = notifSender.encode({ title: "Done", icon: dataUrl });
    const n2 = notifSender.encode({ title: "Done 2", icon: dataUrl });
    expect(n1.iconPngBytes).toBeInstanceOf(Uint8Array);
    expect(n2.iconPngBytes).toBeUndefined();
    expect(notifCache.resolve(n1)).toEqual(pngBytes);
    expect(notifCache.resolve(n2)).toEqual(pngBytes);
  });
});
