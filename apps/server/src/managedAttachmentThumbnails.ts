// FILE: managedAttachmentThumbnails.ts
// Purpose: Stores and serves the small thumbnail a client generates for a sent image.
// Layer: Server attachment storage
// Depends on: managed attachment repository and the attachment path rules.
//
// A thumbnail is a sidecar file next to the managed image (`<content path>.thumb`).
// It is optional: the GET route serves the original when no sidecar exists, so
// older messages and clients that never upload one keep working. The sidecar
// shares the image's lifecycle: only the uploading principal can add it while
// the image is staged or claimed, and attachment cleanup removes it.

import fs from "node:fs/promises";
import path from "node:path";

import { ATTACHMENT_THUMBNAIL_MAX_BYTES } from "@synara/contracts";
import { Effect, Option } from "effect";

import { resolveAttachmentRelativePath } from "./attachmentPaths";
import { jpegDimensions } from "./jpegHeader";
import { pngDimensions } from "./pngHeader";
import { makeKeyedLock } from "./provider/keyedLock";
import { webpDimensions } from "./webpHeader";
import type { ManagedAttachmentPrincipal } from "./managedAttachmentPrincipal";
import { ManagedAttachmentStoreError } from "./managedAttachmentStore";
import type { ManagedAttachmentRepositoryShape } from "./persistence/Services/ManagedAttachments";
import { ensurePrivateDirectorySync, repairPrivateFile } from "./privatePathPermissions";

export type AttachmentThumbnailMimeType = "image/webp" | "image/jpeg" | "image/png";

export function managedAttachmentThumbnailPath(contentPath: string): string {
  return `${contentPath}.thumb`;
}

export function managedAttachmentThumbnailStagingPath(
  attachmentsDir: string,
  attachmentId: string,
): string {
  return path.join(attachmentsDir, ".staging", `${attachmentId}.thumb.part`);
}

function thumbnailWebpDimensions(bytes: Uint8Array) {
  const size = webpDimensions(bytes);
  if (!size) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== bytes.byteLength - 8) return null;
  let offset = 12;
  let hasFrame = false;
  while (offset + 8 <= bytes.byteLength) {
    const tag = view.getUint32(offset);
    const length = view.getUint32(offset + 4, true);
    // A thumbnail has one static VP8 or VP8L frame. RIFF pads odd chunk lengths.
    if ((tag === 0x56503820 && length >= 10) || (tag === 0x5650384c && length >= 5)) {
      hasFrame = true;
    }
    offset += 8 + length + (length % 2);
  }
  return hasFrame && offset === bytes.byteLength ? size : null;
}

function thumbnailMimeType(bytes: Uint8Array): AttachmentThumbnailMimeType | null {
  const formats = [
    ["image/png", pngDimensions],
    ["image/jpeg", jpegDimensions],
    ["image/webp", thumbnailWebpDimensions],
  ] as const;
  for (const [mime, dimensions] of formats) {
    const size = dimensions(bytes);
    if (!size) continue;
    const { width, height } = size;
    return width > 0 &&
      height > 0 &&
      Math.max(width, height) <= 1024 &&
      Math.min(width, height) <= 256
      ? mime
      : null;
  }
  return null;
}

const thumbnailLock = makeKeyedLock<string>();

export function withManagedAttachmentThumbnailLock<A, E, R>(
  attachmentsDir: string,
  attachmentId: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return thumbnailLock.withLock(path.join(attachmentsDir, attachmentId), effect);
}

function thumbnailNotFound(): ManagedAttachmentStoreError {
  return new ManagedAttachmentStoreError("Attachment not found.", {
    status: 404,
    code: "attachment_not_found",
  });
}

const removeIfPresent = (filePath: string) =>
  Effect.tryPromise({ try: () => fs.rm(filePath, { force: true }), catch: (cause) => cause });

export function persistManagedAttachmentThumbnail(input: {
  readonly attachmentId: string;
  readonly threadId: string;
  readonly bytes: Uint8Array;
  readonly attachmentsDir: string;
  readonly principal: ManagedAttachmentPrincipal;
  readonly repository: ManagedAttachmentRepositoryShape;
}) {
  return Effect.gen(function* () {
    if (input.bytes.byteLength === 0 || input.bytes.byteLength > ATTACHMENT_THUMBNAIL_MAX_BYTES) {
      return yield* Effect.fail(
        new ManagedAttachmentStoreError("Thumbnail is empty or too large.", {
          status: 413,
          code: "attachment_thumbnail_size_invalid",
        }),
      );
    }
    if (!thumbnailMimeType(input.bytes)) {
      return yield* Effect.fail(
        new ManagedAttachmentStoreError("Thumbnails must be small WebP, JPEG or PNG images.", {
          status: 415,
          code: "attachment_thumbnail_type_invalid",
        }),
      );
    }

    const owner = {
      attachmentId: input.attachmentId,
      ownerThreadId: input.threadId,
      ownerKind: input.principal.ownerKind,
      ownerId: input.principal.ownerId,
    };
    const findOwned = Effect.suspend(() =>
      input.repository.findServerOwned({ ...owner, now: new Date().toISOString() }),
    );
    const setCharge = (bytes: number) =>
      Effect.suspend(() =>
        input.repository.setThumbnailBytes({ ...owner, bytes, now: new Date().toISOString() }),
      );

    // Once an upload starts writing, finish the disk and quota transition even
    // if the HTTP caller disconnects. Cleanup uses the same per-attachment lock.
    return yield* withManagedAttachmentThumbnailLock(
      input.attachmentsDir,
      input.attachmentId,
      Effect.uninterruptible(
        Effect.gen(function* () {
          const owned = yield* findOwned;
          if (Option.isNone(owned) || owned.value.kind !== "image") {
            return yield* Effect.fail(thumbnailNotFound());
          }
          const contentPath = resolveAttachmentRelativePath({
            attachmentsDir: input.attachmentsDir,
            relativePath: owned.value.relativePath,
          });
          if (!contentPath) return yield* Effect.fail(thumbnailNotFound());
          const thumbnailPath = managedAttachmentThumbnailPath(contentPath);
          const stagingPath = managedAttachmentThumbnailStagingPath(
            input.attachmentsDir,
            input.attachmentId,
          );
          if (owned.value.thumbnailBytes > 0) {
            const previous = yield* Effect.promise(() =>
              readManagedAttachmentThumbnail(contentPath),
            );
            if (previous?.bytes.byteLength === owned.value.thumbnailBytes) return;
          }
          if (!(yield* setCharge(input.bytes.byteLength))) {
            if (Option.isNone(yield* findOwned)) return yield* Effect.fail(thumbnailNotFound());
            return yield* Effect.fail(
              new ManagedAttachmentStoreError("Attachment storage is full.", {
                status: 507,
                code: "attachment_thumbnail_quota_exceeded",
              }),
            );
          }

          yield* Effect.gen(function* () {
            yield* Effect.tryPromise({
              try: async () => {
                ensurePrivateDirectorySync(path.dirname(stagingPath));
                // Remove a partial write left by an interrupted host process.
                await fs.rm(stagingPath, { force: true });
                const handle = await fs.open(stagingPath, "wx", 0o600);
                try {
                  await handle.writeFile(input.bytes);
                  await handle.sync();
                } finally {
                  await handle.close();
                }
                await repairPrivateFile(stagingPath);
                await fs.rename(stagingPath, thumbnailPath);
              },
              catch: (cause) =>
                new ManagedAttachmentStoreError("Failed to store the thumbnail.", {
                  status: 500,
                  code: "attachment_thumbnail_write_failed",
                  cause,
                }),
            });
            if (Option.isNone(yield* findOwned)) return yield* Effect.fail(thumbnailNotFound());
          }).pipe(
            Effect.tapError(() =>
              removeIfPresent(stagingPath).pipe(
                Effect.andThen(removeIfPresent(thumbnailPath)),
                Effect.andThen(setCharge(0)),
                // Keep the reservation if a failed unlink leaves bytes on disk.
                Effect.ignore,
              ),
            ),
          );
        }),
      ),
    );
  });
}

/** Reads the sidecar of a managed image, or null when none was stored. */
export async function readManagedAttachmentThumbnail(
  contentPath: string,
): Promise<{ readonly bytes: Uint8Array; readonly mimeType: AttachmentThumbnailMimeType } | null> {
  const thumbnailPath = managedAttachmentThumbnailPath(contentPath);
  let bytes: Uint8Array;
  try {
    const stat = await fs.stat(thumbnailPath);
    if (!stat.isFile() || stat.size === 0 || stat.size > ATTACHMENT_THUMBNAIL_MAX_BYTES) {
      return null;
    }
    bytes = await fs.readFile(thumbnailPath);
  } catch {
    return null;
  }
  if (bytes.byteLength > ATTACHMENT_THUMBNAIL_MAX_BYTES) return null;
  const mimeType = thumbnailMimeType(bytes);
  return mimeType ? { bytes, mimeType } : null;
}
