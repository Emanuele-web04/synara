import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Effect, Layer, Option } from "effect";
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
  sniffAttachmentThumbnailMimeType,
} from "./managedAttachmentThumbnails";
import { ManagedAttachmentRepositoryLive } from "./persistence/Layers/ManagedAttachments";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import {
  ManagedAttachmentRepository,
  type ManagedAttachmentRepositoryShape,
} from "./persistence/Services/ManagedAttachments";

const WEBP = Uint8Array.from([
  ...Buffer.from("RIFF"),
  0x10,
  0,
  0,
  0,
  ...Buffer.from("WEBPVP8 "),
  1,
  2,
  3,
  4,
]);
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
): Promise<A> {
  return Effect.runPromise(
    Effect.gen(function* () {
      return yield* program(yield* ManagedAttachmentRepository);
    }).pipe(
      Effect.provide(
        ManagedAttachmentRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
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
        return {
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
    });
    expect(await readManagedAttachmentThumbnail(failures.imageContentPath)).toBeNull();
  });

  it("removes a thumbnail whose image was deleted while it was being written", async () => {
    const attachmentsDir = await makeAttachmentsDir();
    const outcome = await runWithRepository((repository) =>
      Effect.gen(function* () {
        const uploaded = yield* uploadAttachment({ attachmentsDir, repository });
        let lookups = 0;
        // The second ownership check runs after the write; cleanup got there first.
        const racingRepository: ManagedAttachmentRepositoryShape = {
          ...repository,
          findServerOwned: (input) =>
            ++lookups === 1 ? repository.findServerOwned(input) : Effect.succeed(Option.none()),
        };
        const status = yield* persistManagedAttachmentThumbnail({
          attachmentId: uploaded.attachmentId,
          threadId,
          bytes: WEBP,
          attachmentsDir,
          principal: LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
          repository: racingRepository,
        }).pipe(
          Effect.flip,
          Effect.map((error) => (error as { readonly status?: number }).status),
        );
        return { status, contentPath: uploaded.contentPath };
      }),
    );

    expect(outcome.status).toBe(404);
    await expect(
      fs.stat(managedAttachmentThumbnailPath(outcome.contentPath)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("recognizes only WebP, JPEG and PNG thumbnails", () => {
    expect(sniffAttachmentThumbnailMimeType(WEBP)).toBe("image/webp");
    expect(sniffAttachmentThumbnailMimeType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(
      "image/jpeg",
    );
    expect(
      sniffAttachmentThumbnailMimeType(
        Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    ).toBe("image/png");
    expect(sniffAttachmentThumbnailMimeType(Buffer.from("GIF89a......"))).toBeNull();
  });
});
