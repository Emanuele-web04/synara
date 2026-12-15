// FILE: draftThreadDispatch.ts
// Purpose: Sends a local draft thread's composer prompt as the first queued turn —
//          promotes the draft to a durable thread when needed. Shared by the Tasks view
//          (delegating a to-do) and Kanban (dropping a Draft card on In Progress).
// Layer: Web orchestration helper
// Exports: dispatchDraftThread, DraftThreadDispatchHooks, DraftThreadDispatchResult,
//          DraftThreadOpenReason

import { observeThreadWrite } from "./temporaryThread";
import type {
  AssistantDeliveryMode,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ProviderKind,
  ProviderStartOptions,
  ThreadEnvironmentMode,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@synara/contracts";
import type { ComposerFileAttachment } from "../composerDraftDomain";
import { revokeObjectPreviewUrl } from "../composerDraftAttachments";
import { hasActiveComposerSend } from "./composerSendOwnership";
import { clearPendingTurnDispatch, markPendingTurnDispatch } from "../pendingTurnDispatch";
import {
  appendPastedTextsToPrompt,
  filterPastedTextsWithText,
  pastedTextTitle,
} from "./composerPastedText";
import { buildPromptThreadTitleFallback } from "@synara/shared/chatThreads";
import { isPendingThreadWorktree } from "@synara/shared/threadEnvironment";
import type { NewChatDefault, ProviderInstanceOption } from "../appSettings";
import { composerDraftHasAttachments, composerDraftsMatchForCleanup } from "../composerDraftDomain";
import {
  resolvePreferredComposerModelSelection,
  useComposerDraftStore,
} from "../composerDraftStore";
import { readNativeApi } from "../nativeApi";
import { useStore } from "../store";
import { getThreadFromState } from "../threadDerivation";
import type { SidebarThreadSummary } from "../types";
import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE } from "../types";
import { appendAssistantSelectionsToPrompt } from "./assistantSelections";
import {
  appendBrowserAnnotationsToPrompt,
  formatBrowserAnnotationLabel,
} from "./browserAnnotations";
import {
  stageUploadComposerAttachments,
  SAVED_COMPOSER_IMAGE_RESTORE_ERROR,
  findPendingBlobComposerAttachments,
  hydratePendingBlobComposerAttachments,
  formatOutgoingComposerPrompt,
  resolvePromptEffortFromModelSelection,
} from "./composerSend";
import { appendFileCommentsToPrompt, formatFileCommentTitleSeed } from "./fileComments";
import {
  filterPromptProviderMentionReferences,
  filterPromptSkillReferences,
} from "./composerMentions";
import {
  appendTerminalContextsToPrompt,
  filterTerminalContextsWithText,
  IMAGE_ONLY_BOOTSTRAP_PROMPT,
} from "./terminalContext";
import { resolveTerminalThreadCreationState } from "./threadBootstrap";
import { promoteThreadCreate } from "./threadCreatePromotion";
import {
  COMPOSER_TURN_UNCERTAIN,
  composerTurnMayHaveBeenSent,
  dispatchOwnedComposerTurn,
  rememberRestoredComposerTurn,
  settlePendingComposerTurn,
} from "./composerTurnSettlement";
import { newCommandId, newMessageId, randomUUID } from "./utils";

export type DraftThreadOpenReason = "empty" | "worktree-pending";

export type DraftThreadDispatchResult =
  | { kind: "dispatched"; warning?: string | undefined; deferred?: true | undefined }
  | { kind: "open-thread"; reason: DraftThreadOpenReason }
  | { kind: "unavailable" }
  /**
   * `outcomeUnknown`: the request died with the connection (timeout, reconnect), so the
   * server may still have started the turn; callers must not treat it as refused.
   */
  | { kind: "error"; message: string; outcomeUnknown?: boolean };

export interface DraftThreadDispatchHooks {
  onDispatchStart?: (start: {
    title: string;
    provider: ProviderKind;
    providerInstanceId: ProviderInstanceId;
    baselineTurnId: TurnId | null;
    startedAtMs: number;
  }) => void;
  onDispatchAbandoned?: () => void;
  renameChatProject?: boolean;
}

interface DraftThreadDispatchInput {
  threadId: ThreadId;
  projectId: ProjectId;
  thread: SidebarThreadSummary | null;
  newChatDefault: NewChatDefault;
  assistantDeliveryMode: AssistantDeliveryMode;
  providerOptions?: ProviderStartOptions | undefined;
  providerInstances?: ReadonlyArray<DraftDispatchProviderInstance> | undefined;
  hooks?: DraftThreadDispatchHooks | undefined;
  sendAsGoal?: boolean;
  promptAsFile?: boolean;
}

export type DraftDispatchProviderInstance = Pick<ProviderInstanceOption, "instanceId" | "provider">;

export interface DraftThreadDispatchTarget {
  readonly modelSelection: ModelSelection;
  readonly provider: ProviderKind;
  readonly instanceId: ProviderInstanceId;
}

function resolveProviderForInstanceId(
  providerInstances: ReadonlyArray<DraftDispatchProviderInstance> | undefined,
  instanceId: ProviderInstanceId,
): ProviderKind | null {
  return (
    providerInstances?.find((instance) => instance.instanceId === instanceId)?.provider ?? null
  );
}

export function resolveDraftThreadDispatchTarget(input: {
  threadId: ThreadId;
  projectId: ProjectId;
  thread: SidebarThreadSummary | null;
  newChatDefault: NewChatDefault;
  providerInstances?: ReadonlyArray<DraftDispatchProviderInstance> | undefined;
}): DraftThreadDispatchTarget {
  const composerStore = useComposerDraftStore.getState();
  const draftComposerState = composerStore.draftsByThreadId[input.threadId] ?? null;
  const project =
    useStore.getState().projects.find((candidate) => candidate.id === input.projectId) ?? null;
  const resolveConfiguredProvider = (instanceId: ProviderInstanceId) =>
    draftComposerState?.modelSelectionByProvider[instanceId]?.provider ??
    resolveProviderForInstanceId(input.providerInstances, instanceId);
  const modelSelection = resolvePreferredComposerModelSelection({
    draft: draftComposerState,
    threadModelSelection: input.thread?.modelSelection ?? null,
    projectModelSelection: project?.defaultModelSelection ?? null,
    newChatDefault: input.newChatDefault,
    resolveProviderForInstanceId: resolveConfiguredProvider,
  });
  return {
    modelSelection,
    provider: modelSelection.provider,
    instanceId: modelSelection.instanceId ?? modelSelection.provider,
  };
}

export const DRAFT_PROMPT_FILE_THRESHOLD_CHARS = 1_000;

function buildDraftPromptFileAttachment(input: {
  messageId: string;
  text: string;
  existingAttachmentCount: number;
}): { attachment: ComposerFileAttachment; reference: string } | null {
  if (input.text.length <= DRAFT_PROMPT_FILE_THRESHOLD_CHARS) {
    return null;
  }
  if (input.existingAttachmentCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
    return null;
  }
  const name = `synara-prompt-${input.messageId}.md`;
  const file = new File([input.text], name, { type: "text/markdown" });
  return {
    attachment: {
      type: "file",
      id: randomUUID(),
      name,
      mimeType: "text/markdown",
      sizeBytes: file.size,
      file,
    },
    reference: `Read this file: ${name}`,
  };
}

// A double click or retry must not queue two turns: the server accepts duplicate thread.turn.start while the session is starting.
const inFlightDispatchByThreadId = new Map<ThreadId, Promise<DraftThreadDispatchResult>>();

export function hasActiveDraftThreadDispatch(threadId: ThreadId): boolean {
  return inFlightDispatchByThreadId.has(threadId);
}

export function waitForDraftThreadDispatchToSettle(
  threadId: ThreadId,
): Promise<DraftThreadDispatchResult | null> {
  return inFlightDispatchByThreadId.get(threadId)?.catch(() => null) ?? Promise.resolve(null);
}

export function dispatchDraftThread(
  input: DraftThreadDispatchInput,
): Promise<DraftThreadDispatchResult> {
  const existing = inFlightDispatchByThreadId.get(input.threadId);
  if (existing) {
    return existing;
  }
  if (hasActiveComposerSend(input.threadId)) {
    return Promise.resolve({ kind: "dispatched", deferred: true });
  }
  const dispatchPromise = Promise.resolve()
    .then(() => dispatchDraftThreadOnce(input))
    .finally(() => {
      inFlightDispatchByThreadId.delete(input.threadId);
    });
  inFlightDispatchByThreadId.set(input.threadId, dispatchPromise);
  observeThreadWrite(input.threadId, dispatchPromise, (result) => result.kind === "dispatched");
  return dispatchPromise;
}

async function dispatchDraftThreadOnce(
  input: DraftThreadDispatchInput,
): Promise<DraftThreadDispatchResult> {
  const { threadId, projectId, thread } = input;
  const api = readNativeApi();
  if (!api) {
    return { kind: "unavailable" };
  }

  const previous = await settlePendingComposerTurn(api, threadId);
  if (previous.status === "unknown") {
    return { kind: "error", message: COMPOSER_TURN_UNCERTAIN, outcomeUnknown: true };
  }
  if (previous.status === "accepted") return { kind: "dispatched" };

  // Re-read the composer at send time so edits made in an open chat win over a stale prompt.
  const composerStore = useComposerDraftStore.getState();
  const draftComposerState = composerStore.draftsByThreadId[threadId] ?? null;
  const draftPrompt = draftComposerState?.prompt ?? "";
  const prompt = draftPrompt.trim();
  if (
    prompt.length === 0 &&
    (draftComposerState === null ||
      (!composerDraftHasAttachments(draftComposerState) &&
        !draftComposerState.pastedTexts.some((pasted) => pasted.text.trim().length > 0)))
  ) {
    return { kind: "open-thread", reason: "empty" };
  }

  const appState = useStore.getState();
  const project = appState.projects.find((candidate) => candidate.id === projectId) ?? null;
  const existingThread = thread ? getThreadFromState(appState, threadId) : null;
  const { modelSelection } = resolveDraftThreadDispatchTarget(input);
  const draftThread = composerStore.getDraftThread(threadId);
  const dispatchEnvironment = {
    envMode: (thread?.envMode ??
      existingThread?.envMode ??
      draftThread?.envMode ??
      null) as ThreadEnvironmentMode | null,
    worktreePath: thread?.worktreePath ?? existingThread?.worktreePath ?? draftThread?.worktreePath,
  };
  if (isPendingThreadWorktree(dispatchEnvironment)) {
    return { kind: "open-thread", reason: "worktree-pending" };
  }
  const runtimeMode =
    draftComposerState?.runtimeMode ??
    existingThread?.runtimeMode ??
    draftThread?.runtimeMode ??
    DEFAULT_RUNTIME_MODE;
  const interactionMode =
    draftComposerState?.interactionMode ??
    existingThread?.interactionMode ??
    thread?.interactionMode ??
    draftThread?.interactionMode ??
    DEFAULT_INTERACTION_MODE;
  const skills = draftComposerState?.skills ?? [];
  const mentions = draftComposerState?.mentions ?? [];
  const liveComposerImages = draftComposerState?.images ?? [];
  const pendingImages = findPendingBlobComposerAttachments({
    persistedAttachments: draftComposerState?.persistedAttachments ?? [],
    images: liveComposerImages,
  });
  const hydratedPendingImages = await hydratePendingBlobComposerAttachments(pendingImages);
  // Headless hydration needs the File only for upload; these preview URLs are not in the composer store, so its cleanup cannot release them.
  for (const image of hydratedPendingImages) revokeObjectPreviewUrl(image.previewUrl);
  if (hydratedPendingImages.length !== pendingImages.length) {
    for (const image of hydratedPendingImages) URL.revokeObjectURL(image.previewUrl);
    return {
      kind: "error",
      message: `${SAVED_COMPOSER_IMAGE_RESTORE_ERROR} Open the chat to retry or remove them before sending.`,
    };
  }
  const composerImages = [...liveComposerImages, ...hydratedPendingImages];

  const composerFiles = draftComposerState?.files ?? [];
  const composerAssistantSelections = draftComposerState?.assistantSelections ?? [];
  const composerBrowserAnnotations = draftComposerState?.browserAnnotations ?? [];
  const composerFileComments = draftComposerState?.fileComments ?? [];
  const sendablePastedTexts = filterPastedTextsWithText(draftComposerState?.pastedTexts ?? []);
  const sendableTerminalContexts = filterTerminalContextsWithText(
    draftComposerState?.terminalContexts ?? [],
  );
  const titleSeed =
    prompt ||
    (sendablePastedTexts[0] ? pastedTextTitle(sendablePastedTexts[0].text) : "") ||
    (composerImages[0] ? `Image: ${composerImages[0].name}` : "") ||
    (composerFiles[0] ? `File: ${composerFiles[0].name}` : "") ||
    (composerAssistantSelections.length > 0 ? "Referenced assistant selection" : "") ||
    (composerBrowserAnnotations[0]
      ? formatBrowserAnnotationLabel(composerBrowserAnnotations[0])
      : "") ||
    (sendableTerminalContexts.length > 0 ? "Attached terminal context" : "") ||
    (composerFileComments.length > 0
      ? formatFileCommentTitleSeed(composerFileComments.length)
      : "") ||
    "New task";
  const fallbackTitle = buildPromptThreadTitleFallback(titleSeed);
  const messageId = newMessageId();
  // Browser annotations serialize outermost so display extraction can validate their message-bound transport before unwrapping the rest.
  const messageText = appendBrowserAnnotationsToPrompt(
    appendPastedTextsToPrompt(
      appendFileCommentsToPrompt(
        appendTerminalContextsToPrompt(
          appendAssistantSelectionsToPrompt(draftPrompt, composerAssistantSelections),
          sendableTerminalContexts,
        ),
        composerFileComments,
      ),
      sendablePastedTexts,
    ),
    composerBrowserAnnotations,
    messageId,
  );
  const fullOutgoingMessageText = formatOutgoingComposerPrompt({
    provider: modelSelection.provider,
    model: modelSelection.model,
    effort: resolvePromptEffortFromModelSelection(modelSelection),
    text: messageText || (composerImages.length > 0 ? IMAGE_ONLY_BOOTSTRAP_PROMPT : ""),
  });
  // After file conversion the sent text is only a pointer, so skill and mention filters must see the full text.
  const mentionedSkills = filterPromptSkillReferences(
    fullOutgoingMessageText,
    skills,
    modelSelection.provider,
  );
  const mentionedMentions = filterPromptProviderMentionReferences(
    fullOutgoingMessageText,
    mentions,
  );
  const promptFile = input.promptAsFile
    ? buildDraftPromptFileAttachment({
        messageId,
        text: fullOutgoingMessageText,
        existingAttachmentCount:
          composerImages.length + composerFiles.length + composerAssistantSelections.length,
      })
    : null;
  const outgoingMessageText = promptFile ? promptFile.reference : fullOutgoingMessageText;
  const filesForSend = promptFile ? [...composerFiles, promptFile.attachment] : composerFiles;
  const turnAttachmentsPromise = stageUploadComposerAttachments({
    threadId,
    images: composerImages,
    files: filesForSend,
    assistantSelections: composerAssistantSelections,
  });
  // Preparation may outlast a failed upload; the original promise still drives rollback.
  void turnAttachmentsPromise.catch(() => undefined);
  // A server-side failure stamps the session with this createdAt, and Kanban's failure check compares it with startedAtMs using >=.
  const startedAtMs = Date.now();
  const createdAt = new Date(startedAtMs).toISOString();
  const { hooks } = input;
  hooks?.onDispatchStart?.({
    title: thread?.title ?? fallbackTitle,
    provider: modelSelection.provider,
    providerInstanceId: modelSelection.instanceId ?? modelSelection.provider,
    baselineTurnId: thread?.latestTurn?.turnId ?? null,
    startedAtMs,
  });

  let goalWarning: string | undefined;
  markPendingTurnDispatch(threadId);
  let attemptedTurnStart = false;
  try {
    if (thread === null) {
      const creationState = resolveTerminalThreadCreationState({
        activeDraftThread: null,
        activeThread: null,
        newChatDefault: input.newChatDefault,
        draftComposerState,
        draftThread,
        options: undefined,
        projectDefaultModelSelection: project?.defaultModelSelection ?? null,
        projectId,
        resolveProviderForInstanceId: (instanceId) =>
          resolveProviderForInstanceId(input.providerInstances, instanceId),
      });
      const promotion = await promoteThreadCreate(
        {
          type: "thread.create",
          commandId: newCommandId(),
          threadId,
          projectId,
          title: fallbackTitle,
          modelSelection,
          runtimeMode,
          interactionMode,
          envMode: creationState.envMode,
          branch: creationState.branch,
          worktreePath: creationState.worktreePath,
          workingDirectory: creationState.workingDirectory,
          lastKnownPr: creationState.lastKnownPr,
          createdAt,
        },
        api,
      );
      if (promotion === "unavailable") {
        await turnAttachmentsPromise.then(
          (staged) => staged.cleanup(),
          () => undefined,
        );
        hooks?.onDispatchAbandoned?.();
        clearPendingTurnDispatch(threadId);
        return { kind: "unavailable" };
      }
      if (hooks?.renameChatProject && project?.kind === "chat") {
        await api.orchestration.dispatchCommand({
          type: "project.meta.update",
          commandId: newCommandId(),
          projectId,
          title: fallbackTitle,
        });
      }
    }

    if (input.sendAsGoal && (prompt.length > 0 || sendablePastedTexts.length > 0)) {
      // Oversized goals are written to a per-thread file server-side and sent as a read-this-file reference, so no client truncation.
      const goal = [prompt, ...sendablePastedTexts.map((pasted) => pasted.text)]
        .filter((part) => part.trim().length > 0)
        .join("\n\n");
      try {
        await api.orchestration.dispatchCommand({
          type: "thread.meta.update",
          commandId: newCommandId(),
          threadId,
          goal,
          goalStartBehavior: "defer",
        });
      } catch (error) {
        goalWarning = `Could not save the goal; the task was started anyway. ${
          error instanceof Error ? error.message : "Unknown error."
        }`;
      }
    }

    const stagedTurnAttachments = await turnAttachmentsPromise;
    await stagedTurnAttachments.runWithDispatch((turnAttachments) => {
      attemptedTurnStart = true;
      return dispatchOwnedComposerTurn(api, {
        type: "thread.turn.start",
        commandId: newCommandId(),
        threadId,
        message: {
          messageId,
          role: "user",
          text: outgoingMessageText,
          attachments: turnAttachments,
          ...(mentionedSkills.length > 0 ? { skills: mentionedSkills } : {}),
          ...(mentionedMentions.length > 0 ? { mentions: mentionedMentions } : {}),
        },
        modelSelection,
        ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
        assistantDeliveryMode: input.assistantDeliveryMode,
        dispatchMode: "queue",
        runtimeMode,
        interactionMode,
        createdAt,
      });
    });
  } catch (error) {
    await turnAttachmentsPromise.then(
      (staged) => staged.cleanup(),
      () => undefined,
    );
    hooks?.onDispatchAbandoned?.();
    const turnUnsettled = attemptedTurnStart && composerTurnMayHaveBeenSent(error);
    if (!turnUnsettled) clearPendingTurnDispatch(threadId);
    if (
      turnUnsettled &&
      composerDraftsMatchForCleanup(
        useComposerDraftStore.getState().draftsByThreadId[threadId],
        draftComposerState,
      )
    ) {
      rememberRestoredComposerTurn(threadId, messageId);
    }
    return {
      kind: "error",
      message: error instanceof Error ? error.message : "Could not send the drafted prompt.",
      ...(turnUnsettled ? { outcomeUnknown: true } : {}),
    };
  }

  // An open composer may have received new text or attachments while the reply was pending, so clear only while we still own the draft.
  const currentStore = useComposerDraftStore.getState();
  if (composerDraftsMatchForCleanup(currentStore.draftsByThreadId[threadId], draftComposerState)) {
    currentStore.clearComposerContent(threadId);
  }
  markPendingTurnDispatch(threadId);
  return { kind: "dispatched", ...(goalWarning ? { warning: goalWarning } : {}) };
}
