// FILE: askSynMate.ts
// Purpose: Sends a Point and ask question to SynMate: the words (buildPointAskPrompt) and the
//          marked screenshot, through the same send path the composer uses for a queued message
//          (engine, attachments, session start, recovery). The server's "queue" dispatch starts the
//          turn when SynMate is idle and lines it up behind the running one otherwise.
// Layer: Web client action
// Exports: askSynMate

import type { DesktopAppSnapCapture, Mate, MessageId } from "@synara/contracts";

import {
  getProviderStartOptions,
  resolveAssistantDeliveryMode,
  type AppSettings,
} from "~/appSettings";
import { appSnapImageSource } from "~/appSnapIntake";
import { useComposerDraftStore, type ComposerImageAttachment } from "~/composerDraftStore";
import { prepareComposerImageAttachmentsFromFiles } from "~/lib/composerSend";
import { dispatchQueuedComposerTurnHeadless } from "~/lib/queuedComposerDispatch";
import { newMessageId, randomUUID } from "~/lib/utils";
import { useStore } from "~/store";

import { buildPointAskPrompt } from "./pointAsk.logic";

async function screenshotImage(
  capture: DesktopAppSnapCapture,
): Promise<ComposerImageAttachment | null> {
  if (capture.bytes.byteLength === 0) return null;
  const parsed = Date.parse(capture.capturedAt);
  const file = new File([new Uint8Array(capture.bytes)], capture.name, {
    type: capture.mimeType,
    lastModified: Number.isFinite(parsed) ? parsed : Date.now(),
  });
  const { images } = await prepareComposerImageAttachmentsFromFiles({
    files: [file],
    existingAttachmentCount: 0,
  });
  const image = images[0];
  return image ? { ...image, source: await appSnapImageSource(capture) } : null;
}

/** Sends the question to SynMate's chat. Resolves with the message's id, or null if it did not go. */
export async function askSynMate(input: {
  readonly mate: Mate;
  readonly question: string;
  readonly capture: DesktopAppSnapCapture | null;
  readonly settings: AppSettings;
}): Promise<MessageId | null> {
  const { mate, capture, settings } = input;
  const image = capture ? await screenshotImage(capture) : null;
  const draft = useComposerDraftStore.getState().draftsByThreadId[mate.threadId];
  const shell = useStore.getState().threadShellById?.[mate.threadId];
  const modelSelection = mate.modelSelection;
  const providerOptionsForDispatch = getProviderStartOptions(settings, modelSelection.instanceId);
  const messageId = newMessageId();
  const sent = await dispatchQueuedComposerTurnHeadless({
    threadId: mate.threadId,
    messageId,
    dispatchMode: "queue",
    assistantDeliveryMode: resolveAssistantDeliveryMode(settings),
    queuedTurn: {
      id: randomUUID(),
      kind: "chat",
      createdAt: new Date().toISOString(),
      previewText: input.question.trim(),
      prompt: buildPointAskPrompt(input.question, capture),
      assistantSelections: [],
      images: image ? [image] : [],
      files: [],
      browserAnnotations: [],
      terminalContexts: [],
      fileComments: [],
      pastedTexts: [],
      pullRequestContexts: [],
      skills: [],
      mentions: [],
      selectedProvider: modelSelection.provider,
      selectedModel: modelSelection.model,
      selectedPromptEffort: null,
      modelSelection,
      ...(providerOptionsForDispatch ? { providerOptionsForDispatch } : {}),
      // The chat's own access level and mode, as its composer would send them.
      runtimeMode: draft?.runtimeMode ?? shell?.runtimeMode ?? "approval-required",
      interactionMode: draft?.interactionMode ?? shell?.interactionMode ?? "default",
      envMode: "local",
    },
  });
  // The send uploads the file itself; the preview was only the intake's.
  if (image) URL.revokeObjectURL(image.previewUrl);
  return sent ? messageId : null;
}
