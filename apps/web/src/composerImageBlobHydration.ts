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
}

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
    });
  }
  return targets;
}

export async function hydratePersistedComposerImageBlobs(input: {
  include: (attachment: PersistedComposerImageAttachment) => boolean;
  resolveSource: (
    attachment: PersistedComposerImageAttachment,
  ) => Promise<ComposerImageAttachment["source"]>;
  isDisposed: () => boolean;
  label: string;
}): Promise<void> {
  // Claim every entry up front: images restore one at a time and each triggers an attachment sync that must keep entries still waiting.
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
        if (!file || input.isDisposed() || !target.hasAttachment(attachment.id)) continue;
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
