// FILE: attachmentThumbnailUploads.ts
// Purpose: Uploads a small thumbnail for each sent image while the send is in progress.
// Layer: Web composer send
// Depends on: image preparation (thumbnail encoding) and the execution resource requester.
//
// Transcripts on every device request the thumbnail variant of a sent image, so
// a phone or remote client never downloads the original to draw a 60px tile.
// Thumbnails are best effort: a failure only means the host serves the original.

import { createComposerImageThumbnail } from "./composerImagePreparation";
import type { WorkspaceResourceRequester } from "./hosts/workspaceResources";

// Dispatch waits at most this long for thumbnails still uploading, so devices
// watching live find them; the rest finish in the background.
export const ATTACHMENT_THUMBNAIL_DISPATCH_WAIT_MS = 400;

export interface AttachmentThumbnailUploader {
  /** Queues one image; generation and upload run one at a time, in order. */
  readonly enqueue: (file: File, attachmentId: string) => void;
  /** Resolves when the queue drains or after `maxWaitMs`, whichever is first. */
  readonly settle: (maxWaitMs: number) => Promise<void>;
  /** Stops work that has not started yet; used when the send is abandoned. */
  readonly cancel: () => void;
}

export function createAttachmentThumbnailUploader(input: {
  readonly threadId: string;
  readonly requestResource: WorkspaceResourceRequester;
  readonly createThumbnail?: (file: File) => Promise<Blob | null>;
}): AttachmentThumbnailUploader {
  const createThumbnail = input.createThumbnail ?? createComposerImageThumbnail;
  const lifetime = new AbortController();
  // One image at a time: twenty screenshots must not decode at once.
  let queue: Promise<void> = Promise.resolve();

  const uploadOne = async (file: File, attachmentId: string) => {
    if (lifetime.signal.aborted) return;
    const thumbnail = await createThumbnail(file);
    if (!thumbnail || lifetime.signal.aborted) return;
    const response = await input.requestResource(
      { kind: "attachment-thumbnail-upload", threadId: input.threadId, attachmentId },
      { body: thumbnail, signal: lifetime.signal },
    );
    await response.body?.cancel();
  };

  return {
    enqueue: (file, attachmentId) => {
      queue = queue.then(() =>
        uploadOne(file, attachmentId).catch((error: unknown) => {
          if (!lifetime.signal.aborted) {
            console.warn("[composer-send] Could not upload an image thumbnail", error);
          }
        }),
      );
    },
    settle: (maxWaitMs) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxWaitMs);
      });
      return Promise.race([queue, timeout]).finally(() => clearTimeout(timer));
    },
    cancel: () => lifetime.abort(),
  };
}
