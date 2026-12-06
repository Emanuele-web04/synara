import { ThreadId } from "@synara/contracts";
import { beforeEach, describe, expect, it } from "vitest";

import {
  isComposerImageBlobReferenced,
  partializeComposerDraftStoreState,
  queuedComposerTurnHasPendingImages,
  useComposerDraftStore,
  type QueuedComposerChatTurn,
} from "./composerDraftStore";
import {
  normalizeCurrentPersistedComposerDraftStoreState,
  toHydratedThreadDraft,
} from "./composerDraftPersistence";
import {
  makeImage,
  makeQueuedChatTurn,
  resetComposerDraftStore,
} from "./composerDraftStoreTestFixtures";

const threadId = ThreadId.makeUnsafe("thread-queued-image-blobs");

function blobBackedImage(id: string) {
  return { ...makeImage({ id, previewUrl: `blob:${id}` }), blobKey: `${threadId}:queued-q1-${id}` };
}

function roundTripDraft() {
  const persisted = normalizeCurrentPersistedComposerDraftStoreState(
    JSON.parse(JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState()))),
  );
  const persistedDraft = persisted.draftsByThreadId[threadId];
  return {
    persistedDraft,
    hydrated: persistedDraft && toHydratedThreadDraft(threadId, persistedDraft),
  };
}

function queuedChatTurn(): QueuedComposerChatTurn {
  const turn = useComposerDraftStore.getState().draftsByThreadId[threadId]?.queuedTurns[0];
  if (turn?.kind !== "chat") throw new Error("expected a queued chat turn");
  return turn;
}

beforeEach(() => {
  resetComposerDraftStore();
});

describe("queued turn image blobs", () => {
  it("persists queued images by reference and restores them as pending until their bytes load", () => {
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(threadId, makeQueuedChatTurn("q1", blobBackedImage("img-1")));

    const { persistedDraft, hydrated } = roundTripDraft();

    const persistedImages =
      persistedDraft?.queuedTurns?.[0]?.kind === "chat" ? persistedDraft.queuedTurns[0].images : [];
    expect(persistedImages).toEqual([
      expect.objectContaining({ id: "img-1", blobKey: `${threadId}:queued-q1-img-1` }),
    ]);
    expect(persistedImages[0]).not.toHaveProperty("dataUrl");
    const restored = hydrated?.queuedTurns[0];
    expect(restored?.kind === "chat" ? restored.images : null).toEqual([]);
    expect(restored && queuedComposerTurnHasPendingImages(restored)).toBe(true);

    // A reload before the bytes come back keeps the pending reference.
    useComposerDraftStore.setState({ draftsByThreadId: { [threadId]: hydrated! } });
    const second = roundTripDraft().persistedDraft?.queuedTurns?.[0];
    expect(second?.kind === "chat" ? second.images.map((image) => image.blobKey) : []).toEqual([
      `${threadId}:queued-q1-img-1`,
    ]);
  });

  it("keeps a queued turn in memory only when an image has no stored bytes", () => {
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(
        threadId,
        makeQueuedChatTurn("q1", makeImage({ id: "img-1", previewUrl: "blob:img-1" })),
      );

    expect(roundTripDraft().persistedDraft?.queuedTurns ?? []).toEqual([]);
  });

  it("moves read-back images into the turn and drops images whose bytes are gone", () => {
    useComposerDraftStore
      .getState()
      .enqueueQueuedTurn(threadId, makeQueuedChatTurn("q1", blobBackedImage("img-1")));
    useComposerDraftStore.setState({
      draftsByThreadId: { [threadId]: roundTripDraft().hydrated! },
    });
    const [first] = queuedChatTurn().pendingBlobImages ?? [];
    useComposerDraftStore.setState((state) => ({
      draftsByThreadId: {
        [threadId]: {
          ...state.draftsByThreadId[threadId]!,
          queuedTurns: [
            {
              ...queuedChatTurn(),
              pendingBlobImages: [first!, { ...first!, id: "img-2", blobKey: "gone" }],
            },
          ],
        },
      },
    }));

    useComposerDraftStore.getState().resolveQueuedTurnPendingImages(threadId, "q1", {
      images: [blobBackedImage("img-1")],
      settledBlobKeys: [first!.blobKey!],
    });
    expect(queuedChatTurn().images.map((image) => image.id)).toEqual(["img-1"]);
    expect(queuedComposerTurnHasPendingImages(queuedChatTurn())).toBe(true);

    useComposerDraftStore
      .getState()
      .resolveQueuedTurnPendingImages(threadId, "q1", { images: [], settledBlobKeys: ["gone"] });
    expect(queuedChatTurn().images.map((image) => image.id)).toEqual(["img-1"]);
    expect(queuedComposerTurnHasPendingImages(queuedChatTurn())).toBe(false);
  });

  it("treats queued image bytes as referenced until the turn leaves the queue", () => {
    const image = blobBackedImage("img-1");
    useComposerDraftStore.getState().enqueueQueuedTurn(threadId, makeQueuedChatTurn("q1", image));
    const drafts = () => useComposerDraftStore.getState().draftsByThreadId;

    expect(isComposerImageBlobReferenced(drafts(), image.blobKey)).toBe(true);
    useComposerDraftStore.setState({
      draftsByThreadId: { [threadId]: roundTripDraft().hydrated! },
    });
    expect(isComposerImageBlobReferenced(drafts(), image.blobKey)).toBe(true);

    useComposerDraftStore.getState().removeQueuedTurn(threadId, "q1");
    expect(isComposerImageBlobReferenced(drafts(), image.blobKey)).toBe(false);
  });
});
