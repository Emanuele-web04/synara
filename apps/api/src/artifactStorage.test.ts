import { ARTIFACT_MAX_HTML_BYTES } from "@synara/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createArtifactStorage } from "./artifactStorage";
import type { ArtifactStorageConfig } from "./config";

const config = {
  mode: "copy",
  endpoint: `https://${"a".repeat(32)}.r2.cloudflarestorage.com`,
  bucket: "private-artifacts",
  accessKeyId: "test-access",
  secretAccessKey: "test-secret",
} satisfies ArtifactStorageConfig;
const key = `v1/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/${"b".repeat(64)}`;

function fixture(timeoutMs?: number) {
  const fetcher = vi.fn(
    async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) =>
      new Response(null, { status: 204 }),
  );
  return { fetcher, storage: createArtifactStorage(config, fetcher, timeoutMs) };
}

afterEach(() => vi.useRealTimers());

describe("private artifact R2 adapter", () => {
  it("signs a path-style upload with the R2 region and private caching policy", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-13T12:34:56Z"));
    const { fetcher, storage } = fixture();
    const html = "<main>Ciao, 🌱</main>";
    await storage.put(key, html);

    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${config.endpoint}/${config.bucket}/${key}`, {
      body: new TextEncoder().encode(html),
      headers: expect.objectContaining({
        authorization:
          "AWS4-HMAC-SHA256 Credential=test-access/20261213/auto/s3/aws4_request, " +
          "SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, " +
          "Signature=5c3809b9e0e61969b782ed9c4649ac48766ac71e7398d8aa17d18053012f7343",
        "cache-control": "private, no-store",
        "content-type": "text/html; charset=utf-8",
      }),
      method: "PUT",
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
  });

  it("reads signed UTF-8 bytes across chunk boundaries, preserving a leading BOM", async () => {
    const { fetcher, storage } = fixture();
    const html = "\uFEFF<p>🌱</p>";
    const encoded = new TextEncoder().encode(html);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded.slice(0, 1));
        controller.enqueue(encoded.slice(1, 7));
        controller.enqueue(encoded.slice(7));
        controller.close();
      },
    });
    fetcher.mockResolvedValue(new Response(stream));
    await expect(storage.get(key)).resolves.toBe(html);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${config.endpoint}/${config.bucket}/${key}`, {
      headers: expect.objectContaining({ authorization: expect.stringContaining("/auto/s3/") }),
      method: "GET",
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
  });

  it("treats a missing DELETE as already complete", async () => {
    const { fetcher, storage } = fixture();
    fetcher.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(storage.delete(key)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${config.endpoint}/${config.bucket}/${key}`, {
      headers: expect.objectContaining({ authorization: expect.stringContaining("/auto/s3/") }),
      method: "DELETE",
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
  });

  it("validates the origin and object keys before sending a request", async () => {
    const { fetcher, storage } = fixture();
    expect(() =>
      createArtifactStorage({ ...config, endpoint: "https://example.com" }, fetcher),
    ).toThrow("ARTIFACT_R2_ENDPOINT");
    for (const invalid of [
      "avatars/avatar.png",
      "../../private",
      `${key}?token=bad`,
      `${key}/leaf`,
    ]) {
      await expect(storage.get(invalid)).rejects.toThrow("invalid artifact object key");
      await expect(storage.put(invalid, "<p>test</p>")).rejects.toThrow(
        "invalid artifact object key",
      );
      await expect(storage.delete(invalid)).rejects.toThrow("invalid artifact object key");
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([206, 302, 404, 503])(
    "rejects incomplete or unsuccessful GET status %s",
    async (status) => {
      const { fetcher, storage } = fixture();
      fetcher.mockResolvedValue(new Response("sensitive response content", { status }));
      await expect(storage.get(key)).rejects.toThrow(
        new Error(`artifact storage GET failed with status ${status}`),
      );
    },
  );

  it("scrubs failures from the transport", async () => {
    const { fetcher, storage } = fixture();
    fetcher.mockRejectedValue(new Error(`request failed: ${config.secretAccessKey} ${key}`));
    await expect(storage.put(key, "test")).rejects.toThrow(
      new Error("artifact storage PUT request failed"),
    );
  });

  it("rejects oversized uploads before making a request", async () => {
    const { fetcher, storage } = fixture();
    await expect(storage.put(key, "é".repeat(ARTIFACT_MAX_HTML_BYTES / 2 + 1))).rejects.toThrow(
      "PUT exceeds the HTML size limit",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("accepts a GET at the size limit and cancels oversized streams without trusting Content-Length", async () => {
    const { fetcher, storage } = fixture();
    const html = "x".repeat(ARTIFACT_MAX_HTML_BYTES);
    fetcher.mockResolvedValueOnce(new Response(html));
    await expect(storage.get(key)).resolves.toBe(html);

    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(ARTIFACT_MAX_HTML_BYTES));
        controller.enqueue(Uint8Array.of(1));
      },
      cancel,
    });
    fetcher.mockResolvedValueOnce(new Response(stream, { headers: { "content-length": "1" } }));
    await expect(storage.get(key)).rejects.toThrow("GET exceeds the HTML size limit");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels a response with an oversized Content-Length before reading it", async () => {
    const { fetcher, storage } = fixture();
    const cancel = vi.fn();
    fetcher.mockResolvedValue(
      new Response(new ReadableStream({ cancel }), {
        headers: { "content-length": String(ARTIFACT_MAX_HTML_BYTES + 1) },
      }),
    );
    await expect(storage.get(key)).rejects.toThrow("GET exceeds the HTML size limit");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("rejects corrupt UTF-8 without disclosing response content", async () => {
    const { fetcher, storage } = fixture();
    fetcher.mockResolvedValue(new Response(Uint8Array.of(0xff)));
    await expect(storage.get(key)).rejects.toThrow(
      new Error("artifact storage GET body is invalid"),
    );
  });

  it("applies the deadline while waiting for response headers", async () => {
    const { fetcher, storage } = fixture(20);
    fetcher.mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init!.signal!;
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    await expect(storage.put(key, "test")).rejects.toThrow("artifact storage PUT timed out");
  });

  it("applies the same deadline to a stalled response body", async () => {
    const { fetcher, storage } = fixture(20);
    const cancel = vi.fn();
    fetcher.mockResolvedValue(new Response(new ReadableStream({ cancel })));
    await expect(storage.get(key)).rejects.toThrow("artifact storage GET timed out");
    expect(cancel).toHaveBeenCalledOnce();
  });
});
