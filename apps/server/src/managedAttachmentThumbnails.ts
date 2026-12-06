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

/** The thumbnail's type comes from its bytes, never from client metadata. */
export function sniffAttachmentThumbnailMimeType(
  bytes: Uint8Array,
): AttachmentThumbnailMimeType | null {
  if (bytes.length >= 12) {
    const ascii = (start: number, end: number) =>
      String.fromCharCode(...bytes.subarray(start, end));
    if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  return null;
}

// One server process owns the attachments directory; a second upload for the
// same image while one is writing would share its staging file.
const thumbnailWritesInFlight = new Set<string>();

function thumbnailNotFound(): ManagedAttachmentStoreError {
  return new ManagedAttachmentStoreError("Attachment not found.", {
    status: 404,
    code: "attachment_not_found",
  });
}

const unlinkQuietly = (filePath: string) =>
  Effect.tryPromise({ try: () => fs.unlink(filePath), catch: () => undefined }).pipe(Effect.ignore);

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
    if (!sniffAttachmentThumbnailMimeType(input.bytes)) {
      return yield* Effect.fail(
        new ManagedAttachmentStoreError("Thumbnails must be WebP, JPEG or PNG.", {
          status: 415,
          code: "attachment_thumbnail_type_invalid",
        }),
      );
    }
    // Suspended so the check after the write queries again with a fresh clock.
    const findOwnedImage = Effect.suspend(() =>
      input.repository.findServerOwned({
        attachmentId: input.attachmentId,
        ownerThreadId: input.threadId,
        ownerKind: input.principal.ownerKind,
        ownerId: input.principal.ownerId,
        now: new Date().toISOString(),
      }),
    ).pipe(
      Effect.map((blob) =>
        Option.isSome(blob) && blob.value.kind === "image" ? blob.value : null,
      ),
    );
    const owned = yield* findOwnedImage;
    if (!owned) return yield* Effect.fail(thumbnailNotFound());
    const contentPath = resolveAttachmentRelativePath({
      attachmentsDir: input.attachmentsDir,
      relativePath: owned.relativePath,
    });
    if (!contentPath) return yield* Effect.fail(thumbnailNotFound());
    if (thumbnailWritesInFlight.has(input.attachmentId)) {
      return yield* Effect.fail(
        new ManagedAttachmentStoreError("A thumbnail upload is already running.", {
          status: 409,
          code: "attachment_thumbnail_in_progress",
        }),
      );
    }
    const thumbnailPath = managedAttachmentThumbnailPath(contentPath);
    const stagingPath = managedAttachmentThumbnailStagingPath(
      input.attachmentsDir,
      input.attachmentId,
    );
    thumbnailWritesInFlight.add(input.attachmentId);
    return yield* Effect.gen(function* () {
      yield* Effect.tryPromise({
        try: async () => {
          ensurePrivateDirectorySync(path.dirname(stagingPath));
          const handle = await fs.open(stagingPath, "w", 0o600);
          try {
            await handle.writeFile(input.bytes);
            await handle.sync();
          } finally {
            await handle.close();
          }
          await repairPrivateFile(stagingPath);
          // The rename publishes a complete file, so a reader never sees a partial one.
          await fs.rename(stagingPath, thumbnailPath);
        },
        catch: (cause) =>
          new ManagedAttachmentStoreError("Failed to store the thumbnail.", {
            status: 500,
            code: "attachment_thumbnail_write_failed",
            cause,
          }),
      }).pipe(Effect.tapError(() => unlinkQuietly(stagingPath)));
      // Cleanup may have removed the image while the sidecar was being written,
      // after it unlinked the (then missing) sidecar. Remove it here instead.
      if (!(yield* findOwnedImage)) {
        yield* unlinkQuietly(thumbnailPath);
        return yield* Effect.fail(thumbnailNotFound());
      }
    }).pipe(Effect.ensuring(Effect.sync(() => thumbnailWritesInFlight.delete(input.attachmentId))));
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
  const mimeType = sniffAttachmentThumbnailMimeType(bytes);
  return mimeType ? { bytes, mimeType } : null;
}
