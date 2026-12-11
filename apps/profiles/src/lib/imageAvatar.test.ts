import { afterEach, describe, expect, it, vi } from "vitest";

import { drawableAvatar, isDrawableAvatarType } from "./imageAvatar";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_AVATAR_BYTES = 2_000_000;

/** A PNG header with real IHDR dimensions; the body past the header is irrelevant here. */
function pngBytes(width: number, height: number, size = 33): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 33));
  bytes.set(PNG_SIGNATURE, 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

/** A minimal JPEG with one SOF0 segment carrying real dimensions. */
function jpegBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(21);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08], 0);
  const view = new DataView(bytes.buffer);
  view.setUint16(7, height);
  view.setUint16(9, width);
  return bytes;
}

function imageResponse(
  body: Uint8Array | ReadableStream<Uint8Array> | string,
  contentType = "image/png",
  headers: HeadersInit = {},
) {
  return new Response(body as BodyInit, { headers: { "content-type": contentType, ...headers } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("drawableAvatar", () => {
  it("returns a data URL for a drawable PNG", async () => {
    const bytes = pngBytes(64, 64);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(bytes)),
    );

    await expect(drawableAvatar("https://example.test/avatar.png")).resolves.toBe(
      `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
    );
  });

  it("returns a data URL for a drawable JPEG", async () => {
    const bytes = jpegBytes(64, 64);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(bytes, "image/jpeg")),
    );

    await expect(drawableAvatar("https://example.test/avatar.jpg")).resolves.toBe(
      `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`,
    );
  });

  it("normalizes a parameterized content type in the data URL", async () => {
    const bytes = pngBytes(64, 64);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(bytes, "IMAGE/PNG; charset=binary")),
    );

    await expect(drawableAvatar("https://example.test/avatar.png")).resolves.toBe(
      `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
    );
  });

  it("bounds the fetch with an abort signal", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      imageResponse(pngBytes(64, 64)),
    );
    vi.stubGlobal("fetch", fetchMock);

    await drawableAvatar("https://example.test/avatar.png");

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
  });

  it("returns null when the fetch aborts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("The operation was aborted.", "AbortError");
      }),
    );

    await expect(drawableAvatar("https://example.test/avatar.png")).resolves.toBeNull();
  });

  it("rejects a streamed body that exceeds the cap", async () => {
    const chunk = new Uint8Array(1_000_000);
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(stream)),
    );

    await expect(drawableAvatar("https://example.test/large.png")).resolves.toBeNull();
    expect(cancelled).toBe(true);
  });

  it("accepts a body exactly at the cap", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(pngBytes(64, 64, MAX_AVATAR_BYTES))),
    );

    await expect(drawableAvatar("https://example.test/at-cap.png")).resolves.toContain(
      "data:image/png;base64,",
    );
  });

  it("rejects a body one byte over the cap", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(pngBytes(64, 64, MAX_AVATAR_BYTES + 1))),
    );

    await expect(drawableAvatar("https://example.test/over-cap.png")).resolves.toBeNull();
  });

  it("rejects a declared body larger than the cap without reading it", async () => {
    const getReader = vi.fn();
    const cancel = vi.fn(async () => {});
    const response = {
      ok: true,
      headers: new Headers({
        "content-type": "image/png",
        "content-length": String(MAX_AVATAR_BYTES + 1),
      }),
      body: { getReader, cancel } as unknown as ReadableStream<Uint8Array>,
    } as Response;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response),
    );

    await expect(drawableAvatar("https://example.test/large.png")).resolves.toBeNull();
    expect(getReader).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("rejects dimensions that exceed the pixel budget", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(pngBytes(4000, 4000))),
    );

    await expect(drawableAvatar("https://example.test/bomb.png")).resolves.toBeNull();
  });

  it("rejects oversized JPEG dimensions", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(jpegBytes(4000, 4000), "image/jpeg")),
    );

    await expect(drawableAvatar("https://example.test/bomb.jpg")).resolves.toBeNull();
  });

  it("rejects bytes that are not a PNG or JPEG", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(new Uint8Array([1, 2, 3, 4]))),
    );

    await expect(drawableAvatar("https://example.test/fake.png")).resolves.toBeNull();
  });

  it("rejects an empty body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(new Uint8Array())),
    );

    await expect(drawableAvatar("https://example.test/empty.png")).resolves.toBeNull();
  });

  it("rejects a non-ok response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(pngBytes(64, 64) as BodyInit, {
            status: 404,
            headers: { "content-type": "image/png" },
          }),
      ),
    );

    await expect(drawableAvatar("https://example.test/missing.png")).resolves.toBeNull();
  });

  it("rejects a non-drawable content type", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => imageResponse(pngBytes(64, 64), "image/webp")),
    );

    await expect(drawableAvatar("https://example.test/avatar.webp")).resolves.toBeNull();
  });

  it("returns null for a missing URL without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(drawableAvatar(null)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("isDrawableAvatarType", () => {
  it("accepts PNG and JPEG content types case-insensitively", () => {
    expect(isDrawableAvatarType("image/png")).toBe(true);
    expect(isDrawableAvatarType("image/jpeg; charset=binary")).toBe(true);
    expect(isDrawableAvatarType("IMAGE/PNG")).toBe(true);
  });

  it("rejects other content types", () => {
    expect(isDrawableAvatarType("image/webp")).toBe(false);
    expect(isDrawableAvatarType(null)).toBe(false);
  });
});
