// FILE: ComposerImageBlobCoordinator.tsx
// Purpose: Restores blob-backed composer images in every execution context and
//          sweeps image blobs that no draft or queued turn references anymore.
// Layer: Root web coordinator
// Depends on: composer draft store and composer image blob hydration.

import { useEffect } from "react";

import { isComposerImageBlobReferenced, useComposerDraftStore } from "../composerDraftStore";
import {
  didComposerImageBlobInputsChange,
  hydratePersistedComposerImageBlobs,
  hydrateQueuedTurnPendingImages,
} from "../composerImageBlobHydration";
import {
  composerImageBlobHydrationInFlight,
  deleteOrphanedComposerImageBlobs,
} from "../lib/composerImageBlobStore";
import { normalizeComposerImageSource } from "../lib/composerImageSource";

async function hydrateComposerImageBlobs(isDisposed: () => boolean): Promise<boolean> {
  // AppSnaps are restored by the AppSnap coordinator, which also caches their app icons.
  await hydratePersistedComposerImageBlobs({
    include: (attachment) => attachment.source?.kind !== "appsnap",
    resolveSource: async (attachment) => normalizeComposerImageSource(attachment.source),
    isDisposed,
    label: "composer-images",
  });
  return hydrateQueuedTurnPendingImages({ isDisposed });
}

export function ComposerImageBlobCoordinator(): null {
  useEffect(() => {
    let disposed = false;
    const isDisposed = () => disposed;
    let hydrationQueue = Promise.resolve();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const enqueueHydration = (allowRetry = true) => {
      const hydration = hydrationQueue.then(() => hydrateComposerImageBlobs(isDisposed));
      hydrationQueue = hydration.then(
        (shouldRetry) => {
          if (!shouldRetry || !allowRetry || disposed || retryTimer !== undefined) return;
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            void enqueueHydration(false);
          }, 500);
        },
        () => undefined,
      );
      return hydration;
    };

    void enqueueHydration().then(() => {
      if (disposed) return;
      void deleteOrphanedComposerImageBlobs({
        isReferenced: (blobKey) =>
          composerImageBlobHydrationInFlight.has(blobKey) ||
          isComposerImageBlobReferenced(useComposerDraftStore.getState().draftsByThreadId, blobKey),
      }).catch((error) =>
        console.warn("[composer-images] Could not sweep orphaned composer images", error),
      );
    });
    const unsubscribe = useComposerDraftStore.subscribe((state, previousState) => {
      if (
        didComposerImageBlobInputsChange(state.draftsByThreadId, previousState.draftsByThreadId)
      ) {
        void enqueueHydration();
      }
    });
    return () => {
      disposed = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      unsubscribe();
    };
  }, []);

  return null;
}
