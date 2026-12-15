import { ThreadId } from "@synara/contracts";
import { useEffect } from "react";
import {
  type ComposerImageAttachment,
  type PersistedComposerImageAttachment,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { composerImageBlobKey, persistComposerImageBlob } from "../../lib/composerImageBlobStore";

// A sync superseded mid-write is followed by another for the same images, so a
// write already in flight for a key is joined instead of started again.
const composerImageBlobWritesInFlight = new Map<string, Promise<string>>();

function persistComposerImageBlobOnce(input: {
  threadId: ThreadId;
  imageId: string;
  file: File;
}): Promise<string> {
  const blobKey = composerImageBlobKey(input.threadId, input.imageId);
  const inFlight = composerImageBlobWritesInFlight.get(blobKey);
  if (inFlight) return inFlight;
  const write = persistComposerImageBlob(input).finally(() => {
    if (composerImageBlobWritesInFlight.get(blobKey) === write) {
      composerImageBlobWritesInFlight.delete(blobKey);
    }
  });
  composerImageBlobWritesInFlight.set(blobKey, write);
  return write;
}

/**
 * An entry restored after a reload has no live image until its bytes are read
 * back, so it is kept rather than treated as removed while that read is pending.
 */
function isAwaitingRestore(
  attachment: PersistedComposerImageAttachment,
  liveImageIds: ReadonlySet<string>,
): boolean {
  // Removal updates persisted references explicitly. A transient read error
  // must not make attachment sync interpret an unrestored image as removed.
  return !liveImageIds.has(attachment.id) && attachment.blobKey !== undefined;
}

// Shared by the live-composer and prompt-history attachment sync effects.
// Every image persists its bytes as an IndexedDB blob and only metadata reaches
// localStorage, so persistence cost stays flat however many images a draft
// holds. An image already stored under its expected key is not written again.
// Falls back to the already-persisted attachment when an image cannot be stored.
async function stagePersistedComposerImageAttachments(input: {
  threadId: ThreadId;
  images: ReadonlyArray<ComposerImageAttachment>;
  getPersistedAttachments: () => PersistedComposerImageAttachment[];
}): Promise<PersistedComposerImageAttachment[]> {
  try {
    const existingPersistedById = new Map(
      input.getPersistedAttachments().map((attachment) => [attachment.id, attachment]),
    );
    const stagedAttachmentById = new Map<string, PersistedComposerImageAttachment>();
    // One write at a time: twenty maximum-size images must not open twenty
    // concurrent IndexedDB transactions with their bodies.
    for (const image of input.images) {
      try {
        const existingPersisted = existingPersistedById.get(image.id);
        const expectedBlobKey = composerImageBlobKey(input.threadId, image.id);
        const blobKey =
          existingPersisted?.blobKey === expectedBlobKey
            ? expectedBlobKey
            : await persistComposerImageBlobOnce({
                threadId: input.threadId,
                imageId: image.id,
                file: image.file,
              });
        stagedAttachmentById.set(image.id, {
          id: image.id,
          name: image.name,
          mimeType: image.mimeType,
          sizeBytes: image.sizeBytes,
          blobKey,
          ...(image.source ? { source: image.source } : {}),
        });
      } catch {
        const existingPersisted = existingPersistedById.get(image.id);
        if (existingPersisted) {
          stagedAttachmentById.set(image.id, existingPersisted);
        }
      }
    }
    const liveImageIds = new Set(input.images.map((image) => image.id));
    // Keep the stored order; entries still being restored stay in place.
    const ordered: PersistedComposerImageAttachment[] = [];
    for (const persisted of input.getPersistedAttachments()) {
      const staged = stagedAttachmentById.get(persisted.id);
      if (staged) {
        ordered.push(staged);
        stagedAttachmentById.delete(persisted.id);
      } else if (isAwaitingRestore(persisted, liveImageIds)) {
        ordered.push(persisted);
      }
    }
    ordered.push(...stagedAttachmentById.values());
    return ordered;
  } catch {
    const currentImageIds = new Set(input.images.map((image) => image.id));
    return input
      .getPersistedAttachments()
      .filter(
        (attachment) =>
          currentImageIds.has(attachment.id) || isAwaitingRestore(attachment, currentImageIds),
      );
  }
}
interface ComposerAttachmentPersistenceInput {
  threadId: ThreadId;
  composerImages: readonly ComposerImageAttachment[];
  composerPromptHistorySavedDraftImages: readonly ComposerImageAttachment[] | null;
}

export function useComposerAttachmentPersistence({
  threadId,
  composerImages,
  composerPromptHistorySavedDraftImages,
}: ComposerAttachmentPersistenceInput) {
  const clearComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.clearPersistedAttachments,
  );
  const syncComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.syncPersistedAttachments,
  );
  const syncComposerDraftPromptHistorySavedDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.syncPromptHistorySavedDraftPersistedAttachments,
  );
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (composerImages.length === 0) {
        const hasDeferredBlobAttachment =
          useComposerDraftStore
            .getState()
            .draftsByThreadId[threadId]?.persistedAttachments.some(
              (attachment) => attachment.blobKey,
            ) ?? false;
        if (hasDeferredBlobAttachment) {
          return;
        }
        clearComposerDraftPersistedAttachments(threadId);
        return;
      }
      const staged = await stagePersistedComposerImageAttachments({
        threadId,
        images: composerImages,
        getPersistedAttachments: () =>
          useComposerDraftStore.getState().draftsByThreadId[threadId]?.persistedAttachments ?? [],
      });
      if (cancelled) {
        return;
      }
      // Stage attachments in persisted draft state first so persist middleware can write them.
      void syncComposerDraftPersistedAttachments(threadId, staged);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    clearComposerDraftPersistedAttachments,
    composerImages,
    syncComposerDraftPersistedAttachments,
    threadId,
  ]);

  useEffect(() => {
    if (
      !composerPromptHistorySavedDraftImages ||
      composerPromptHistorySavedDraftImages.length === 0
    ) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const staged = await stagePersistedComposerImageAttachments({
        threadId,
        images: composerPromptHistorySavedDraftImages,
        getPersistedAttachments: () =>
          useComposerDraftStore.getState().draftsByThreadId[threadId]?.promptHistorySavedDraft
            ?.persistedAttachments ?? [],
      });
      if (cancelled) {
        return;
      }
      void syncComposerDraftPromptHistorySavedDraftPersistedAttachments(threadId, staged);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    composerPromptHistorySavedDraftImages,
    syncComposerDraftPromptHistorySavedDraftPersistedAttachments,
    threadId,
  ]);
}
