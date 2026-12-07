// FILE: composerImageBlobHydration.ts
// Purpose: Restores composer images whose bytes are persisted as IndexedDB blobs.
// Layer: Web composer persistence
// Depends on: composer draft store and the composer image blob store.
//
// Persisted drafts keep only image metadata in localStorage; the bytes live in
// IndexedDB under a blob key. After a reload these routines read the bytes back
// and turn each entry into a live composer image again.

import { type ThreadId } from "@synara/contracts";

import { didAppSnapHydrationInputsChange } from "./appSnap.logic";
import {
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
  type PersistedComposerImageAttachment,
  useComposerDraftStore,
} from "./composerDraftStore";
import {
  composerImageBlobHydrationInFlight,
  readComposerImageBlob,
} from "./lib/composerImageBlobStore";

interface ComposerImageBlobHydrationTarget {
  attachments: ReadonlyArray<PersistedComposerImageAttachment>;
  images: ReadonlyArray<ComposerImageAttachment>;
  hasAttachment: (attachmentId: string) => boolean;
  addImage: (image: ComposerImageAttachment) => void;
  removeAttachment: (attachmentId: string) => Promise<unknown>;
}

/** The live draft and, while prompt history is browsed, its saved snapshot. */
function hydrationTargetsForDraft(
  threadId: ThreadId,
  draft: ComposerThreadDraftState,
): ComposerImageBlobHydrationTarget[] {
  const targets: ComposerImageBlobHydrationTarget[] = [
    {
      attachments: draft.persistedAttachments,
      images: draft.images,
      hasAttachment: (attachmentId) =>
        useComposerDraftStore
          .getState()
          .draftsByThreadId[threadId]?.persistedAttachments.some(
            (attachment) => attachment.id === attachmentId,
          ) ?? false,
      addImage: (image) => useComposerDraftStore.getState().addImage(threadId, image),
      removeAttachment: (attachmentId) => {
        const latestAttachments =
          useComposerDraftStore.getState().draftsByThreadId[threadId]?.persistedAttachments ?? [];
        return useComposerDraftStore.getState().syncPersistedAttachments(
          threadId,
          latestAttachments.filter((attachment) => attachment.id !== attachmentId),
        );
      },
    },
  ];
  if (draft.promptHistorySavedDraft) {
    targets.push({
      attachments: draft.promptHistorySavedDraft.persistedAttachments,
      images: draft.promptHistorySavedDraft.images,
      hasAttachment: (attachmentId) =>
        useComposerDraftStore
          .getState()
          .draftsByThreadId[threadId]?.promptHistorySavedDraft?.persistedAttachments.some(
            (attachment) => attachment.id === attachmentId,
          ) ?? false,
      addImage: (image) =>
        useComposerDraftStore.getState().addPromptHistorySavedDraftImage(threadId, image),
      removeAttachment: (attachmentId) => {
        const latestAttachments =
          useComposerDraftStore.getState().draftsByThreadId[threadId]?.promptHistorySavedDraft
            ?.persistedAttachments ?? [];
        return useComposerDraftStore.getState().syncPromptHistorySavedDraftPersistedAttachments(
          threadId,
          latestAttachments.filter((attachment) => attachment.id !== attachmentId),
        );
      },
    });
  }
  return targets;
}

/**
 * Restores blob-backed draft images (live draft and prompt-history snapshot)
 * that `include` selects. An entry whose bytes are gone is removed from the
 * draft instead of being kept as an image that can never be sent.
 */
export async function hydratePersistedComposerImageBlobs(input: {
  include: (attachment: PersistedComposerImageAttachment) => boolean;
  resolveSource: (
    attachment: PersistedComposerImageAttachment,
  ) => Promise<ComposerImageAttachment["source"]>;
  isDisposed: () => boolean;
  label: string;
}): Promise<void> {
  // Claim every entry of this pass up front: images are restored one at a time,
  // and each restored image triggers an attachment sync that must keep the
  // entries still waiting their turn.
  const work: Array<{
    target: ComposerImageBlobHydrationTarget;
    attachment: PersistedComposerImageAttachment;
    blobKey: string;
  }> = [];
  const draftsByThreadId = useComposerDraftStore.getState().draftsByThreadId;
  for (const [rawThreadId, draft] of Object.entries(draftsByThreadId)) {
    for (const target of hydrationTargetsForDraft(rawThreadId as ThreadId, draft)) {
      const existingImageIds = new Set(target.images.map((image) => image.id));
      for (const attachment of target.attachments) {
        const blobKey = attachment.blobKey;
        if (
          !blobKey ||
          !input.include(attachment) ||
          existingImageIds.has(attachment.id) ||
          composerImageBlobHydrationInFlight.has(blobKey)
        ) {
          continue;
        }
        composerImageBlobHydrationInFlight.add(blobKey);
        work.push({ target, attachment, blobKey });
      }
    }
  }
  try {
    for (const { target, attachment, blobKey } of work) {
      if (input.isDisposed()) return;
      try {
        const [file, source] = await Promise.all([
          readComposerImageBlob(blobKey),
          input.resolveSource(attachment),
        ]);
        if (!file) {
          composerImageBlobHydrationInFlight.delete(blobKey);
          await target.removeAttachment(attachment.id);
          continue;
        }
        if (input.isDisposed() || !target.hasAttachment(attachment.id)) continue;
        target.addImage({
          type: "image",
          id: attachment.id,
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          previewUrl: URL.createObjectURL(file),
          file,
          ...(source ? { source } : {}),
        });
      } catch (error) {
        console.warn(`[${input.label}] Could not restore a persisted composer image`, error);
      } finally {
        composerImageBlobHydrationInFlight.delete(blobKey);
      }
    }
  } finally {
    for (const { blobKey } of work) composerImageBlobHydrationInFlight.delete(blobKey);
  }
}

/**
 * Reads queued images back into memory. Missing or temporarily unreadable
 * images remain pending so a restored turn cannot dispatch incomplete.
 */
export async function hydrateQueuedTurnPendingImages(input: {
  isDisposed: () => boolean;
}): Promise<boolean> {
  let shouldRetry = false;
  const draftsByThreadId = useComposerDraftStore.getState().draftsByThreadId;
  for (const [rawThreadId, draft] of Object.entries(draftsByThreadId)) {
    const threadId = rawThreadId as ThreadId;
    for (const queuedTurn of draft.queuedTurns) {
      if (input.isDisposed()) return false;
      if (queuedTurn.kind !== "chat" || !queuedTurn.pendingBlobImages?.length) continue;
      const images: ComposerImageAttachment[] = [];
      const missingBlobKeys: string[] = [];
      let retryNeeded = false;
      for (const pending of queuedTurn.pendingBlobImages) {
        const blobKey = pending.blobKey;
        if (!blobKey || composerImageBlobHydrationInFlight.has(blobKey)) {
          retryNeeded = true;
          continue;
        }
        composerImageBlobHydrationInFlight.add(blobKey);
        try {
          const file = await readComposerImageBlob(blobKey);
          if (file) {
            images.push({
              type: "image",
              id: pending.id,
              name: pending.name,
              mimeType: pending.mimeType,
              sizeBytes: pending.sizeBytes,
              previewUrl: URL.createObjectURL(file),
              file,
              blobKey,
            });
          } else {
            missingBlobKeys.push(blobKey);
          }
        } catch (error) {
          retryNeeded = true;
          console.warn("[composer-images] Could not restore a queued turn image", error);
        } finally {
          composerImageBlobHydrationInFlight.delete(blobKey);
        }
      }
      const disposed = input.isDisposed();
      if (disposed || retryNeeded) {
        // Retry the whole turn on the next hydration pass to preserve attachment order.
        for (const image of images) URL.revokeObjectURL(image.previewUrl);
        if (disposed) return false;
        shouldRetry = true;
        continue;
      }
      useComposerDraftStore
        .getState()
        .resolveQueuedTurnPendingImages(threadId, queuedTurn.id, { images, missingBlobKeys });
    }
  }
  return shouldRetry;
}

/** True when a store change can add work for the hydrators above. */
export function didComposerImageBlobInputsChange(
  current: Readonly<Record<string, ComposerThreadDraftState | undefined>>,
  previous: Readonly<Record<string, ComposerThreadDraftState | undefined>>,
): boolean {
  if (didAppSnapHydrationInputsChange(current, previous)) return true;
  for (const threadId of Object.keys(current)) {
    if (current[threadId]?.queuedTurns !== previous[threadId]?.queuedTurns) return true;
  }
  return false;
}
