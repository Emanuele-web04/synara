import type { RemoteResource } from "@synara/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createAttachmentThumbnailUploader } from "./attachmentThumbnailUploads";
import type { WorkspaceResourceRequester } from "./hosts/workspaceResources";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const image = (name: string) => new File([name], `${name}.png`, { type: "image/png" });

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("attachment thumbnail uploads", () => {
  it("uploads each image's thumbnail in order and skips images without one", async () => {
    const requests: Array<{ resource: RemoteResource; body: unknown }> = [];
    const requestResource: WorkspaceResourceRequester = async (resource, request) => {
      requests.push({ resource, body: request?.body });
      return new Response(null, { status: 204 });
    };
    const uploader = createAttachmentThumbnailUploader({
      threadId: "thread-1",
      requestResource,
      createThumbnail: async (file) =>
        file.name === "small.png" ? null : new Blob([`thumb:${file.name}`], { type: "image/webp" }),
    });

    uploader.enqueue(image("one"), "att_v2_one");
    uploader.enqueue(image("small"), "att_v2_small");
    uploader.enqueue(image("two"), "att_v2_two");
    await uploader.settle(1_000);

    expect(requests.map((request) => request.resource)).toEqual([
      { kind: "attachment-thumbnail-upload", threadId: "thread-1", attachmentId: "att_v2_one" },
      { kind: "attachment-thumbnail-upload", threadId: "thread-1", attachmentId: "att_v2_two" },
    ]);
    expect(await (requests[1]!.body as Blob).text()).toBe("thumb:two.png");
  });

  it("makes one thumbnail at a time and keeps going after a failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let running = 0;
    let maxRunning = 0;
    const uploaded: string[] = [];
    const uploader = createAttachmentThumbnailUploader({
      threadId: "thread-1",
      requestResource: async (resource) => {
        if (resource.kind !== "attachment-thumbnail-upload") throw new Error("unexpected");
        if (resource.attachmentId === "att_v2_fails") throw new Error("offline");
        uploaded.push(resource.attachmentId);
        return new Response(null, { status: 204 });
      },
      createThumbnail: async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await Promise.resolve();
        running -= 1;
        return new Blob(["thumb"], { type: "image/webp" });
      },
    });

    for (const id of ["att_v2_a", "att_v2_fails", "att_v2_b"]) uploader.enqueue(image(id), id);
    await uploader.settle(1_000);

    expect(maxRunning).toBe(1);
    expect(uploaded).toEqual(["att_v2_a", "att_v2_b"]);
  });

  it("stops waiting after the time limit while the upload continues", async () => {
    vi.useFakeTimers();
    const response = deferred<Response>();
    const requestResource = vi.fn<WorkspaceResourceRequester>(() => response.promise);
    const uploader = createAttachmentThumbnailUploader({
      threadId: "thread-1",
      requestResource,
      createThumbnail: async () => new Blob(["thumb"], { type: "image/webp" }),
    });

    uploader.enqueue(image("slow"), "att_v2_slow");
    let settled = false;
    const settle = uploader.settle(400).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(399);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settle;
    expect(settled).toBe(true);
    expect(requestResource).toHaveBeenCalledTimes(1);
    response.resolve(new Response(null, { status: 204 }));
  });

  it("does not start queued thumbnails once the send is abandoned", async () => {
    const firstThumbnail = deferred<Blob | null>();
    const createThumbnail = vi
      .fn<(file: File) => Promise<Blob | null>>()
      .mockReturnValueOnce(firstThumbnail.promise)
      .mockResolvedValue(new Blob(["thumb"], { type: "image/webp" }));
    const requestResource = vi.fn<WorkspaceResourceRequester>();
    const uploader = createAttachmentThumbnailUploader({
      threadId: "thread-1",
      requestResource,
      createThumbnail,
    });

    uploader.enqueue(image("one"), "att_v2_one");
    uploader.enqueue(image("two"), "att_v2_two");
    await vi.waitFor(() => expect(createThumbnail).toHaveBeenCalledTimes(1));
    uploader.cancel();
    firstThumbnail.resolve(new Blob(["thumb"], { type: "image/webp" }));
    await uploader.settle(1_000);

    expect(createThumbnail).toHaveBeenCalledTimes(1);
    expect(requestResource).not.toHaveBeenCalled();
  });
});
