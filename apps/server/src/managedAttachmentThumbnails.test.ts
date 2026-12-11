import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Deferred, Effect, Fiber, Layer } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL } from "./managedAttachmentPrincipal";
import {
  persistReservedManagedAttachment,
  reserveManagedAttachmentUpload,
} from "./managedAttachmentStore";
import {
  managedAttachmentThumbnailPath,
  persistManagedAttachmentThumbnail,
  readManagedAttachmentThumbnail,
} from "./managedAttachmentThumbnails";
import { makeManagedAttachmentRepositoryLive } from "./persistence/Layers/ManagedAttachments";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import {
  DEFAULT_MANAGED_ATTACHMENT_LIMITS,
  ManagedAttachmentRepository,
  type ManagedAttachmentRepositoryShape,
} from "./persistence/Services/ManagedAttachments";

const WEBP = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
const threadId = "thread-thumbnails";
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

async function makeAttachmentsDir(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "synara-thumbnails-"));
  temporaryRoots.push(root);
  return root;
}

function uploadAttachment(input: {
  readonly attachmentsDir: string;
  readonly repository: ManagedAttachmentRepositoryShape;
  readonly type?: "image" | "file";
}) {
  return Effect.gen(function* () {
    const now = new Date().toISOString();
    const type = input.type ?? "image";
    const reservation = yield* reserveManagedAttachmentUpload({
      type,
      threadId,
      name: type === "image" ? "screen.png" : "notes.txt",
      mimeType: type === "image" ? "image/png" : "text/plain",
      reservedBytes: 4,
      now,
      principal: LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
      repository: input.repository,
    });
    const attachment = yield* persistReservedManagedAttachment({
      reservation,
      bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]),
      attachmentsDir: input.attachmentsDir,
      now,
      principal: LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
      repository: input.repository,
    });
    return {
      attachmentId: attachment.id,
      contentPath: path.join(input.attachmentsDir, reservation.relativePath),
    };
  });
}

function runWithRepository<A, E>(
  program: (repository: ManagedAttachmentRepositoryShape) => Effect.Effect<A, E>,
  homeBytes = DEFAULT_MANAGED_ATTACHMENT_LIMITS.homeBytes,
): Promise<A> {
  return Effect.runPromise(
    Effect.gen(function* () {
      return yield* program(yield* ManagedAttachmentRepository);
    }).pipe(
      Effect.provide(
        makeManagedAttachmentRepositoryLive({
          ...DEFAULT_MANAGED_ATTACHMENT_LIMITS,
          homeBytes,
        }).pipe(Layer.provideMerge(SqlitePersistenceMemory)),
      ),
    ),
  );
}

describe("managed attachment thumbnails", () => {
  it("stores the uploader's thumbnail next to the image and reads it back", async () => {
    const attachmentsDir = await makeAttachmentsDir();
    const { contentPath } = await runWithRepository((repository) =>
      Effect.gen(function* () {
        const uploaded = yield* uploadAttachment({ attachmentsDir, repository });
        yield* persistManagedAttachmentThumbnail({
          attachmentId: uploaded.attachmentId,
          threadId,
          bytes: WEBP,
          attachmentsDir,
          principal: LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
          repository,
        });
        return uploaded;
      }),
    );

    expect(await readManagedAttachmentThumbnail(contentPath)).toEqual({
      bytes: expect.any(Uint8Array),
      mimeType: "image/webp",
    });
    expect(await fs.readdir(path.join(attachmentsDir, ".staging"))).toEqual([]);
  });

  it("refuses thumbnails from another principal, for files, or with invalid bytes", async () => {
    const attachmentsDir = await makeAttachmentsDir();
    const failures = await runWithRepository((repository) =>
      Effect.gen(function* () {
        const image = yield* uploadAttachment({ attachmentsDir, repository });
        const file = yield* uploadAttachment({ attachmentsDir, repository, type: "file" });
        const attempt = (input: {
          attachmentId: string;
          bytes?: Uint8Array;
          ownerId?: string;
          threadId?: string;
        }) =>
          persistManagedAttachmentThumbnail({
            attachmentId: input.attachmentId,
            threadId: input.threadId ?? threadId,
            bytes: input.bytes ?? WEBP,
            attachmentsDir,
            principal: input.ownerId
              ? { ownerKind: "session", ownerId: input.ownerId }
              : LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
            repository,
          }).pipe(
            Effect.flip,
            Effect.map((error) => (error as { readonly status?: number }).status),
          );
        const tooWide = Buffer.from(WEBP);
        tooWide.writeUInt16LE(1025, 26);
        return {
          tooWide: yield* attempt({ attachmentId: image.attachmentId, bytes: tooWide }),
          otherPrincipal: yield* attempt({ attachmentId: image.attachmentId, ownerId: "other" }),
          otherThread: yield* attempt({ attachmentId: image.attachmentId, threadId: "other" }),
          fileAttachment: yield* attempt({ attachmentId: file.attachmentId }),
          notAnImage: yield* attempt({
            attachmentId: image.attachmentId,
            bytes: Buffer.from("<svg/>"),
          }),
          tooLarge: yield* attempt({
            attachmentId: image.attachmentId,
            bytes: new Uint8Array(256 * 1024 + 1),
          }),
          imageContentPath: image.contentPath,
        };
      }),
    );

    expect(failures).toMatchObject({
      otherPrincipal: 404,
      otherThread: 404,
      fileAttachment: 404,
      notAnImage: 415,
      tooLarge: 413,
      tooWide: 415,
    });
    expect(await readManagedAttachmentThumbnail(failures.imageContentPath)).toBeNull();
  });

  it("finishes thumbnail cleanup even when the upload is interrupted during deletion", async () => {
    const attachmentsDir = await makeAttachmentsDir();
    const outcome = await runWithRepository((repository) =>
      Effect.gen(function* () {
        const uploaded = yield* uploadAttachment({ attachmentsDir, repository });
        const rechecking = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        let lookups = 0;
        const racingRepository: ManagedAttachmentRepositoryShape = {
          ...repository,
          findServerOwned: (input) =>
            ++lookups === 1
              ? repository.findServerOwned(input)
              : Deferred.succeed(rechecking, undefined).pipe(
                  Effect.andThen(Deferred.await(resume)),
                  Effect.andThen(repository.findServerOwned(input)),
                ),
        };
        const writing = yield* Effect.forkChild(
          persistManagedAttachmentThumbnail({
            attachmentId: uploaded.attachmentId,
            threadId,
            bytes: WEBP,
            attachmentsDir,
            principal: LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
            repository: racingRepository,
          }),
        );
        // A post-write ownership read has started, but has yet to see deletion.
        yield* Deferred.await(rechecking);
        yield* repository.markCleanupByIds({
          attachmentIds: [uploaded.attachmentId],
          ownerThreadId: threadId,
          reason: "thread-deleted",
          requestedAt: new Date().toISOString(),
        });
        const interrupting = yield* Effect.forkChild(Fiber.interrupt(writing));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(resume, undefined);
        yield* Fiber.join(interrupting);
        return uploaded;
      }),
    );

    await expect(
      fs.stat(managedAttachmentThumbnailPath(outcome.contentPath)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("charges thumbnails to the home quota, including concurrent uploads and retries", async () => {
    const attachmentsDir = await makeAttachmentsDir();
    const result = await runWithRepository(
      (repository) =>
        Effect.gen(function* () {
          const first = yield* uploadAttachment({ attachmentsDir, repository });
          const second = yield* uploadAttachment({ attachmentsDir, repository });
          const put = (attachmentId: string) =>
            persistManagedAttachmentThumbnail({
              attachmentId,
              threadId,
              bytes: WEBP,
              attachmentsDir,
              principal: LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
              repository,
            });
          const sizes = yield* Effect.all(
            [first, second].map((image) =>
              put(image.attachmentId).pipe(
                Effect.match({
                  onFailure: (error) => (error as { readonly status?: number }).status,
                  onSuccess: () => 204,
                }),
              ),
            ),
            { concurrency: 2 },
          );
          const winner = sizes[0] === 204 ? first : second;
          yield* put(winner.attachmentId);
          const usage = yield* repository.getUsage(LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL);
          const originalRefused = yield* uploadAttachment({ attachmentsDir, repository }).pipe(
            Effect.match({ onFailure: (error) => error, onSuccess: () => null }),
          );
          return { sizes, usage, originalRefused, contentPath: winner.contentPath };
        }),
      8 + WEBP.byteLength + 1,
    );
    expect(result.sizes.toSorted()).toEqual([204, 507]);
    expect(result.usage.homeBytes).toBe(8 + WEBP.byteLength);
    expect(result.originalRefused).toMatchObject({
      status: 507,
      code: "attachment_quota_exceeded",
    });
    expect(await readManagedAttachmentThumbnail(result.contentPath)).not.toBeNull();
  });

  it("releases the reserved quota after a failed thumbnail write", async () => {
    const attachmentsDir = await makeAttachmentsDir();
    const result = await runWithRepository((repository) =>
      Effect.gen(function* () {
        const original = yield* uploadAttachment({ attachmentsDir, repository });
        yield* Effect.promise(() => fs.rm(path.dirname(original.contentPath), { recursive: true }));
        const error = yield* persistManagedAttachmentThumbnail({
          attachmentId: original.attachmentId,
          threadId,
          bytes: WEBP,
          attachmentsDir,
          principal: LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
          repository,
        }).pipe(Effect.flip);
        return { error, usage: yield* repository.getUsage(LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL) };
      }),
    );
    expect(result.error).toMatchObject({ status: 500, code: "attachment_thumbnail_write_failed" });
    expect(result.usage.homeBytes).toBe(4);
    expect(await fs.readdir(path.join(attachmentsDir, ".staging"))).toEqual([]);
  });
});
