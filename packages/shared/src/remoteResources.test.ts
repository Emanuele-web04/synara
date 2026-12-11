import { describe, expect, it } from "vitest";

import { decodeRemoteResourceReference, remoteResourceRoute } from "./remoteResources";

const reference = (resource: Record<string, unknown>) =>
  JSON.stringify({ environmentId: "remote:environment", resource });

describe("decodeRemoteResourceReference", () => {
  it("accepts thread ids created on iOS for uploads, exports and voice", () => {
    const threadId = "ios:78B2F93C-528C-4AC3-A6E3-FD448E82695C:thread";
    const upload = decodeRemoteResourceReference(
      reference({
        kind: "attachment-upload",
        threadId,
        type: "image",
        name: "Image.jpg",
        mimeType: "image/jpeg",
      }),
    );
    expect(upload.resource).toMatchObject({ threadId });
    expect(remoteResourceRoute(upload.resource).path).toContain(
      `threadId=${encodeURIComponent(threadId)}`,
    );
    expect(
      decodeRemoteResourceReference(reference({ kind: "thread-export", threadId })).resource,
    ).toMatchObject({ threadId });
    expect(
      decodeRemoteResourceReference(
        reference({
          kind: "voice-upload",
          provider: "openai",
          cwd: "/workspace",
          threadId,
          mimeType: "audio/wav",
          sampleRateHz: 24000,
          durationMs: 1200,
        }),
      ).resource,
    ).toMatchObject({ threadId });
  });

  it("still rejects blank thread ids and unsafe attachment ids", () => {
    expect(() =>
      decodeRemoteResourceReference(reference({ kind: "thread-export", threadId: " " })),
    ).toThrow();
    expect(() =>
      decodeRemoteResourceReference(reference({ kind: "attachment", attachmentId: "../secret" })),
    ).toThrow();
  });
});

describe("attachment thumbnails", () => {
  const attachmentId = "att_v2_0123456789abcdef0123456789abcdef";

  it("routes the thumbnail variant to the same attachment URL", () => {
    const { resource } = decodeRemoteResourceReference(
      reference({ kind: "attachment", attachmentId, variant: "thumbnail" }),
    );
    expect(remoteResourceRoute(resource)).toEqual({
      path: `/attachments/${attachmentId}?variant=thumbnail`,
      method: "GET",
      maxBodyBytes: 0,
    });
    expect(remoteResourceRoute({ kind: "attachment", attachmentId }).path).toBe(
      `/attachments/${attachmentId}`,
    );
    expect(() =>
      decodeRemoteResourceReference(reference({ kind: "attachment", attachmentId, variant: "x" })),
    ).toThrow();
  });

  it("uploads a thumbnail as a small POST bound to its thread", () => {
    const threadId = "ios:78B2F93C-528C-4AC3-A6E3-FD448E82695C:thread";
    const { resource } = decodeRemoteResourceReference(
      reference({ kind: "attachment-thumbnail-upload", threadId, attachmentId }),
    );
    const route = remoteResourceRoute(resource);
    expect(route.method).toBe("POST");
    expect(route.maxBodyBytes).toBe(256 * 1024);
    expect(route.path).toBe(
      `/api/attachments/thumbnail?${new URLSearchParams({ threadId, attachmentId })}`,
    );
  });
});
