import type { DesktopPointedThing, ThreadId } from "@synara/contracts";

import { insertAppSnapCaptureIntoDraft } from "../appSnapIntake";
import { useComposerDraftStore } from "../composerDraftStore";
import { t } from "../i18n";
import { isComposerAppSnapCaptureSource } from "../lib/composerImageSource";
import { createPastedTextDraft } from "../lib/composerPastedText";

export function pointedThingText(thing: DesktopPointedThing): string | null {
  if (thing.image && !thing.text && !thing.pageUrl && !thing.linkUrl) return null;
  const place = [thing.appName, thing.windowTitle === thing.appName ? null : thing.windowTitle]
    .filter(Boolean)
    .join(" · ");
  return [
    place,
    thing.text && t("chat:pointedText", { text: thing.text }),
    thing.linkUrl && t("chat:pointedLink", { url: thing.linkUrl }),
    thing.pageUrl && t("chat:pointedPage", { url: thing.pageUrl }),
  ]
    .filter(Boolean)
    .join("\n");
}

/** What the user has left of it in the draft, or null when they took it out. */
export function attachedParts(
  threadId: ThreadId,
  thing: DesktopPointedThing,
): DesktopPointedThing | null {
  const draft = useComposerDraftStore.getState().draftsByThreadId[threadId];
  const hasText = draft?.pastedTexts.some(({ id }) => id === thing.id) ?? false;
  const hasImage = [...(draft?.images ?? []), ...(draft?.persistedAttachments ?? [])].some(
    ({ source }) => isComposerAppSnapCaptureSource(source, thing.id),
  );
  if (!hasText && !hasImage) return null;
  return {
    ...thing,
    ...(hasText ? {} : { text: null, pageUrl: null, linkUrl: null }),
    image: hasImage ? thing.image : null,
  };
}

/** Returns what was still attached. */
export function detachPointedThing(
  threadId: ThreadId,
  thing: DesktopPointedThing,
): DesktopPointedThing | null {
  const attached = attachedParts(threadId, thing);
  const drafts = useComposerDraftStore.getState();
  drafts.removeAppSnapCapture(thing.id);
  drafts.removePastedText(threadId, thing.id);
  return attached;
}

/** Picks travel as the composer's own attachments, so every send path already carries them. */
export async function attachPointedThing(
  threadId: ThreadId,
  thing: DesktopPointedThing,
): Promise<void> {
  const text = pointedThingText(thing);
  if (text) {
    useComposerDraftStore
      .getState()
      .addPastedTexts(threadId, [
        createPastedTextDraft({ id: thing.id, createdAt: thing.capturedAt, text }),
      ]);
  }
  if (!thing.image) return;
  await insertAppSnapCaptureIntoDraft(threadId, {
    id: thing.id,
    capturedAt: thing.capturedAt,
    name: thing.image.name,
    mimeType: "image/png",
    sizeBytes: thing.image.bytes.byteLength,
    bytes: thing.image.bytes,
    sourceAppName: thing.appName,
    sourceBundleIdentifier: thing.bundleIdentifier,
    sourceAppIconDataUrl: thing.appIconDataUrl,
    sourceWindowTitle: thing.windowTitle,
  });
}
