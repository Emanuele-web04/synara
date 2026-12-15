import { EnvironmentId, ThreadId } from "@synara/contracts";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { renderHook } from "vitest-browser-react";

import {
  partializeComposerDraftStoreState,
  stageQueuedComposerImageBlobs,
  useComposerDraftStore,
} from "../composerDraftStore";
import { createEmptyThreadDraft } from "../composerDraftDomain";
import {
  hydratePersistedComposerImageBlobs,
  hydrateQueuedTurnPendingImages,
} from "../composerImageBlobHydration";
import { makeImage, makeQueuedChatTurn } from "../composerDraftStoreTestFixtures";
import { useComposerAttachmentPersistence } from "../components/chat/useComposerAttachmentPersistence";
import {
  composerImageBlobKey,
  deleteComposerImageBlob,
  persistComposerImageBlob,
  readComposerImageBlob,
} from "./composerImageBlobStore";
import { executionKey, initializeExecutionContext } from "./hosts/executionContext";

const environmentId = EnvironmentId.makeUnsafe(`fixture-${crypto.randomUUID()}`);
const descriptor = {
  environmentId,
  label: "Controller",
  platform: { os: "darwin" as const, arch: "arm64" as const },
  serverVersion: "1",
  capabilities: { repositoryIdentity: true },
};
initializeExecutionContext({ controller: descriptor, execution: descriptor, remote: null });

const threadId = ThreadId.makeUnsafe("thread-blob-hydration");
const writtenKeys = new Set<string>();

function imageFile(bytes: number[], name = "shot.png"): File {
  return new File([new Uint8Array(bytes)], name, { type: "image/png" });
}

async function storeBlob(imageId: string, file: File): Promise<string> {
  const key = await persistComposerImageBlob({ threadId, imageId, file });
  writtenKeys.add(key);
  return key;
}

const notDisposed = () => false;

beforeEach(() => {
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
});

afterAll(async () => {
  for (const key of writtenKeys) await deleteComposerImageBlob(key);
  indexedDB.deleteDatabase(executionKey("synara-composer-images"));
});

it("restores the available draft image and keeps the reference for missing bytes", async () => {
  const blobKey = await storeBlob("img-1", imageFile([1, 2, 3]));
  useComposerDraftStore.setState({
    draftsByThreadId: {
      [threadId]: {
        ...createEmptyThreadDraft(),
        persistedAttachments: [
          { id: "img-1", name: "shot.png", mimeType: "image/png", sizeBytes: 3, blobKey },
          {
            id: "img-gone",
            name: "gone.png",
            mimeType: "image/png",
            sizeBytes: 3,
            blobKey: composerImageBlobKey(threadId, "img-gone"),
          },
        ],
      },
    },
  });

  await hydratePersistedComposerImageBlobs({
    include: () => true,
    resolveSource: async () => undefined,
    isDisposed: notDisposed,
    label: "test",
  });

  await expect
    .poll(() => useComposerDraftStore.getState().draftsByThreadId[threadId]?.persistedAttachments)
    .toEqual([
      expect.objectContaining({ id: "img-1" }),
      expect.objectContaining({ id: "img-gone" }),
    ]);
  const [restored] = useComposerDraftStore.getState().draftsByThreadId[threadId]!.images;
  expect(restored?.id).toBe("img-1");
  expect(new Uint8Array(await restored!.file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
});

it("retains a temporarily unreadable image across attachment edits and does not resurrect a removal", async () => {
  const blobKey = await storeBlob("pending", imageFile([41, 42]));
  const pending = {
    id: "pending",
    name: "pending.png",
    mimeType: "image/png",
    sizeBytes: 2,
    blobKey,
  };
  const draft = useComposerDraftStore.getState;
  useComposerDraftStore.setState({
    draftsByThreadId: {
      [threadId]: { ...createEmptyThreadDraft(), persistedAttachments: [pending] },
    },
  });
  const restore = () =>
    hydratePersistedComposerImageBlobs({
      include: () => true,
      resolveSource: async () => undefined,
      isDisposed: notDisposed,
      label: "test",
    });
  const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
    throw new DOMException("Temporary storage read failure", "UnknownError");
  });
  try {
    await restore();
  } finally {
    open.mockRestore();
  }
  expect(draft().draftsByThreadId[threadId]?.images).toEqual([]);

  const other = makeImage({ id: "another", previewUrl: "blob:another" });
  draft().addImage(threadId, other);
  const otherAttachment = {
    id: other.id,
    name: other.name,
    mimeType: other.mimeType,
    sizeBytes: other.sizeBytes,
    dataUrl: "data:image/png;base64,QQ==",
  };
  await draft().syncPersistedAttachments(threadId, [pending, otherAttachment]);
  expect(draft().draftsByThreadId[threadId]?.persistedAttachments).toContainEqual(pending);
  await restore();
  const recovered = draft().draftsByThreadId[threadId]?.images.find(
    (image) => image.id === pending.id,
  );
  expect(new Uint8Array(await recovered!.file.arrayBuffer())).toEqual(new Uint8Array([41, 42]));

  draft().removeImage(threadId, pending.id);
  await draft().syncPersistedAttachments(threadId, [pending, otherAttachment]);
  expect(draft().draftsByThreadId[threadId]?.persistedAttachments).toEqual([otherAttachment]);
});

it("restores every image of a reloaded draft while the open composer syncs its attachments", async () => {
  const persistedAttachments = await Promise.all(
    [1, 2, 3].map(async (index) => ({
      id: `img-${index}`,
      name: `shot-${index}.png`,
      mimeType: "image/png",
      sizeBytes: 1,
      blobKey: await storeBlob(`img-${index}`, imageFile([index])),
    })),
  );
  useComposerDraftStore.setState({
    draftsByThreadId: { [threadId]: { ...createEmptyThreadDraft(), persistedAttachments } },
  });
  const noImages: never[] = [];
  // The composer of the reloaded thread is open: each restored image triggers a sync.
  const hook = await renderHook(() =>
    useComposerAttachmentPersistence({
      threadId,
      composerImages: useComposerDraftStore(
        (state) => state.draftsByThreadId[threadId]?.images ?? noImages,
      ),
      composerPromptHistorySavedDraftImages: null,
    }),
  );

  await hydratePersistedComposerImageBlobs({
    include: () => true,
    resolveSource: async () => undefined,
    isDisposed: notDisposed,
    label: "test",
  });

  await expect
    .poll(() =>
      useComposerDraftStore.getState().draftsByThreadId[threadId]?.images.map((image) => image.id),
    )
    .toEqual(["img-1", "img-2", "img-3"]);
  await expect
    .poll(() =>
      useComposerDraftStore
        .getState()
        .draftsByThreadId[threadId]?.persistedAttachments.map((attachment) => attachment.id),
    )
    .toEqual(["img-1", "img-2", "img-3"]);
  for (const { blobKey } of persistedAttachments) {
    expect(await readComposerImageBlob(blobKey)).not.toBeNull();
  }
  await hook.unmount();
});

it("stores queued images by reference and reads them back after a reload", async () => {
  const [staged] = await stageQueuedComposerImageBlobs({
    threadId,
    queuedTurnId: "q1",
    images: [{ ...makeImage({ id: "img-1", previewUrl: "blob:unused" }), file: imageFile([9, 8]) }],
  });
  expect(staged?.blobKey).toBeTruthy();
  writtenKeys.add(staged!.blobKey!);
  expect(
    new Uint8Array(await (await readComposerImageBlob(staged!.blobKey!))!.arrayBuffer()),
  ).toEqual(new Uint8Array([9, 8]));

  const { blobKey, id, name, mimeType, sizeBytes } = staged!;
  useComposerDraftStore.setState({
    draftsByThreadId: {
      [threadId]: {
        ...createEmptyThreadDraft(),
        queuedTurns: [
          {
            ...makeQueuedChatTurn("q1"),
            pendingBlobImages: [{ id, name, mimeType, sizeBytes, blobKey: blobKey! }],
          },
        ],
      },
    },
  });

  await hydrateQueuedTurnPendingImages({ isDisposed: notDisposed });

  const queuedTurn = useComposerDraftStore.getState().draftsByThreadId[threadId]?.queuedTurns[0];
  expect(queuedTurn?.kind === "chat" ? queuedTurn.pendingBlobImages : null).toEqual([]);
  const [restored] = queuedTurn?.kind === "chat" ? queuedTurn.images : [];
  expect(restored?.blobKey).toBe(blobKey);
  expect(new Uint8Array(await restored!.file.arrayBuffer())).toEqual(new Uint8Array([9, 8]));
});

it.each(["missing", "transient error"] as const)(
  "keeps a queued image pending on %s and restores it when available",
  async (failure) => {
    const id = `img-queued-${failure}`;
    const queueId = "q1";
    const file = imageFile([9, 8]);
    const blobKey =
      failure === "missing" ? composerImageBlobKey(threadId, id) : await storeBlob(id, file);
    const pending = { id, name: file.name, mimeType: file.type, sizeBytes: file.size, blobKey };
    useComposerDraftStore.getState().enqueueQueuedTurn(threadId, {
      ...makeQueuedChatTurn(queueId),
      pendingBlobImages: [pending],
    });
    const open = failure === "transient error" ? vi.spyOn(indexedDB, "open") : undefined;
    open?.mockImplementationOnce(() => {
      throw new DOMException("Temporary storage failure", "UnknownError");
    });

    try {
      await hydrateQueuedTurnPendingImages({ isDisposed: notDisposed });
    } finally {
      open?.mockRestore();
    }

    const queued = () =>
      useComposerDraftStore.getState().draftsByThreadId[threadId]?.queuedTurns[0];
    expect(queued()).toMatchObject({ images: [], pendingBlobImages: [pending] });
    const pendingTurn = queued();
    expect(pendingTurn?.kind === "chat" ? (pendingTurn.missingBlobImageKeys ?? []) : []).toEqual(
      failure === "missing" ? [blobKey] : [],
    );
    const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());
    expect(persisted.draftsByThreadId[threadId]?.queuedTurns?.[0]).toMatchObject({
      images: [pending],
    });
    if (failure === "missing") expect(await storeBlob(id, file)).toBe(blobKey);

    await hydrateQueuedTurnPendingImages({ isDisposed: notDisposed });

    expect(queued()).toMatchObject({
      images: [expect.objectContaining({ id, blobKey })],
      pendingBlobImages: [],
    });
  },
);

it("keeps image bytes out of the persisted draft however many images it holds", async () => {
  const imageCount = 20;
  const bytesPerImage = 2 * 1024 * 1024;
  const persistedAttachments = Array.from({ length: imageCount }, (_, index) => ({
    id: `img-${index}`,
    name: `shot-${index}.png`,
    mimeType: "image/png",
    sizeBytes: bytesPerImage,
    blobKey: composerImageBlobKey(threadId, `img-${index}`),
  }));
  useComposerDraftStore.setState({
    draftsByThreadId: {
      [threadId]: {
        ...createEmptyThreadDraft(),
        prompt: "twenty screenshots",
        persistedAttachments,
      },
    },
  });

  const startedAt = performance.now();
  const serialized = JSON.stringify(
    partializeComposerDraftStoreState(useComposerDraftStore.getState()),
  );
  const elapsedMs = performance.now() - startedAt;

  console.info(
    `[composer-images] ${imageCount} images: persisted draft ${serialized.length} chars, ${elapsedMs.toFixed(2)} ms`,
  );
  expect(serialized).not.toContain("data:image");
  // Metadata only: a few hundred characters per image, far from the localStorage quota.
  expect(serialized.length).toBeLessThan(imageCount * 512);
});
