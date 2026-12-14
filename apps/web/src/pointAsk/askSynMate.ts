// FILE: askSynMate.ts
// Purpose: Sends a Point and ask question to the selected mate: the words (buildPointAskPrompt) and the
//          marked screenshot, through the same send path the composer uses for a queued message
//          (engine, attachments, session start, recovery). The server's "queue" dispatch starts the
//          turn when the mate is idle and lines it up behind the running one otherwise.
// Layer: Web client action
// Exports: askSynMate

import { resolveModelSelectionInstanceId } from "@synara/shared/providerInstances";
import type {
  DesktopAppSnapCapture,
  Mate,
  MessageId,
  ProviderMentionReference,
  ProviderSkillReference,
} from "@synara/contracts";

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
  if (!image) return null;
  // A crop shares its pixels only. In particular, omit the original window title.
  return capture.pointer?.selection === "crop"
    ? image
    : { ...image, source: await appSnapImageSource(capture) };
}

export interface PointAskDraft {
  readonly question: string;
  readonly mentions: readonly ProviderMentionReference[];
  readonly skills: readonly ProviderSkillReference[];
}

/** Resolves with the message's id, or null if it did not go. */
export async function askSynMate(
  input: PointAskDraft & {
    readonly mate: Mate;
    readonly capture: DesktopAppSnapCapture | null;
    readonly settings: AppSettings;
  },
): Promise<MessageId | null> {
  const { mate, capture, settings } = input;
  const image = capture ? await screenshotImage(capture) : null;
  if (capture && !image) return null;
  const draft = useComposerDraftStore.getState().draftsByThreadId[mate.threadId];
  const shell = useStore.getState().threadShellById?.[mate.threadId];
  const modelSelection = mate.modelSelection;
  const providerOptionsForDispatch = getProviderStartOptions(
    settings,
    resolveModelSelectionInstanceId(modelSelection),
  );
  const messageId = newMessageId();
  try {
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
        skills: [...input.skills],
        mentions: [...input.mentions],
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
    return sent ? messageId : null;
  } finally {
    if (image) URL.revokeObjectURL(image.previewUrl);
  }
}
