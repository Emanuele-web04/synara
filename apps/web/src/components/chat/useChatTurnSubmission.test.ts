import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  ThreadId,
  type ModelSelection,
} from "@synara/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  executePreparedTurn: vi.fn(),
  prepareChatSendWorkspace: vi.fn(),
  persistComposerImageBlob: vi.fn(),
  maybeResolveBrowserPromptAttachment: vi.fn(),
  hydratePendingBlobComposerAttachments: vi.fn(),
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("../../test/reactHookHarness")).reactHookHarnessMock,
}));
vi.mock("~/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/nativeApi")>()),
  readNativeApi: () => ({}),
}));
vi.mock("~/lib/composerTurnSettlement", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/composerTurnSettlement")>()),
  settlePendingComposerTurn: async () => ({ status: "none" }),
}));
vi.mock("~/lib/workspaceEditorSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/workspaceEditorSession")>()),
  flushWorkspaceEditors: async () => true,
}));
vi.mock("~/lib/providerAvailability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/providerAvailability")>()),
  resolveProviderSendAvailabilityWithRefresh: async () => ({ usable: true }),
}));
vi.mock("../../lib/composerImageBlobStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/composerImageBlobStore")>()),
  persistComposerImageBlob: mocks.persistComposerImageBlob,
}));
vi.mock("../../lib/composerSend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/composerSend")>()),
  stageUploadComposerAttachments: async () => ({ attachments: [] }),
  hydratePendingBlobComposerAttachments: mocks.hydratePendingBlobComposerAttachments,
}));
vi.mock("../../lib/browserPromptContext", () => ({
  maybeResolveBrowserPromptAttachment: mocks.maybeResolveBrowserPromptAttachment,
}));
vi.mock("./handleChatAutomationSend", () => ({ handleChatAutomationSend: async () => false }));
vi.mock("./prepareChatSendWorkspace", () => ({
  prepareChatSendWorkspace: mocks.prepareChatSendWorkspace,
}));
vi.mock("./useChatTurnExecution", () => ({
  useChatTurnExecution: () => mocks.executePreparedTurn,
}));

import { useComposerDraftStore } from "../../composerDraftStore";
import {
  makeImage,
  makeQueuedChatTurn,
  resetComposerDraftStore,
} from "../../composerDraftStoreTestFixtures";
import { reactHookHarness } from "../../test/reactHookHarness";
import type { ChatTurnSubmissionInput } from "./chatSendTypes";
import { useChatTurnSubmission } from "./useChatTurnSubmission";

const threadId = ThreadId.makeUnsafe("thread-captures");
const modelSelection: ModelSelection = { provider: "codex", model: "gpt-5" };
const ref = <T>(current: T) => ({ current });
const revoked = vi.fn<(url: string) => void>();

function setup(canQueueFollowUp: boolean) {
  const enqueueQueuedComposerTurn = vi.fn();
  const setOptimisticUserMessages = vi.fn();
  const setter = vi.fn();
  reactHookHarness.beginRender();
  const { onSend } = useChatTurnSubmission({
    threadId,
    hasLiveTurn: canQueueFollowUp,
    canQueueFollowUp,
    lateComposerSendHandlersRef: ref({ handleStandaloneSlashCommand: async () => false }),
    activeThread: { id: threadId, modelSelection },
    activeProject: { id: "project", cwd: "/repo" },
    sendPreflightInFlightRef: ref(false),
    sendInFlightRef: ref(false),
    activeProposedPlan: null,
    clearComposerInput: vi.fn(),
    scheduleComposerFocus: vi.fn(),
    threadWorkspaceCwd: "/repo",
    setTailAnchor: setter,
    setThreadError: setter,
    setComposerHighlightedItemId: setter,
    settings: { followUpBehavior: "queue", anchorSentMessagesToTop: false },
    waitForPendingComposerImages: async () => true,
    turnDispatchSettings: {
      modelSelection,
      enableComputerControl: false,
      computerControlMode: "off",
      runtimeMode: "full-access",
      interactionMode: "default",
      envMode: "local",
    },
    computerControlChangeSequence: ref(0),
    armTranscriptAutoFollow: vi.fn(),
    tailAnchorScrollInFlightRef: ref(false),
    providerStatuses: [],
    setOptimisticUserMessages,
    localDispatchState: { worktreeSetupResolutionRef: ref(null), beginLocalDispatch: vi.fn() },
    pendingInteractions: { activePendingProgress: null },
    draftState: {
      composerEditorRef: ref(null),
      promptRef: ref("look at the page in the browser"),
      composerImages: [],
      composerFiles: [],
      composerAssistantSelections: [],
      composerBrowserAnnotations: [],
      composerFileComments: [],
      composerTerminalContexts: [],
      composerPastedTexts: [],
      composerPullRequestContexts: [],
      restoredQueuedSourceProposedPlanRef: ref(null),
      enqueueQueuedComposerTurn,
      setComposerTrigger: setter,
      promptHistoryNavigationRef: ref(null),
      applyingPromptHistoryNavigationRef: ref(false),
      expectedPromptHistoryPromptRef: ref(null),
      clearComposerDraftContent: useComposerDraftStore.getState().clearComposerContent,
      setComposerCursor: setter,
    },
    composerReferences: {
      selectedComposerSkillsRef: ref([]),
      selectedComposerMentionsRef: ref([]),
    },
    providerModels: { selectedProvider: "codex", selectedModel: "gpt-5" },
    automationState: { activeThreadIdRef: ref(threadId), hasLiveTurnRef: ref(false) },
    automationCreation: {},
  } as unknown as ChatTurnSubmissionInput);
  const optimisticPreviewUrls = () =>
    setOptimisticUserMessages.mock.calls[0]![0]([])[0].attachments.map(
      (attachment: { previewUrl?: string }) => attachment.previewUrl,
    );
  return { onSend, enqueueQueuedComposerTurn, optimisticPreviewUrls };
}

beforeEach(() => {
  reactHookHarness.reset();
  resetComposerDraftStore();
  revoked.mockReset();
  let created = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:created-${++created}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoked);
  mocks.executePreparedTurn.mockReset().mockResolvedValue(true);
  mocks.prepareChatSendWorkspace.mockReset().mockResolvedValue({ threadIdForSend: threadId });
  mocks.persistComposerImageBlob.mockReset().mockResolvedValue("blob-key");
  mocks.maybeResolveBrowserPromptAttachment.mockReset().mockResolvedValue({
    requested: true,
    image: makeImage({ id: "capture", previewUrl: "blob:capture", name: "capture.png" }),
  });
  useComposerDraftStore
    .getState()
    .addImage(threadId, makeImage({ id: "attached", previewUrl: "blob:attached" }));
});

afterEach(() => {
  reactHookHarness.unmount();
  resetComposerDraftStore();
  vi.restoreAllMocks();
});

it("releases only the captured screenshot's preview once a follow-up is queued", async () => {
  const { onSend, enqueueQueuedComposerTurn } = setup(true);
  expect(await onSend()).toBe(true);
  const queued = enqueueQueuedComposerTurn.mock.calls[0]![1];
  expect(queued.images.map((image: { previewUrl: string }) => image.previewUrl)).toEqual([
    "blob:created-1",
    "blob:created-2",
  ]);
  expect(revoked.mock.calls).toEqual([["blob:capture"]]);
});

it("releases a captured screenshot skipped at the attachment limit", async () => {
  for (let index = 1; index < PROVIDER_SEND_TURN_MAX_ATTACHMENTS; index++)
    useComposerDraftStore.getState().addImage(
      threadId,
      makeImage({
        id: `image-${index}`,
        previewUrl: `blob:image-${index}`,
        name: `image-${index}.png`,
      }),
    );
  const { onSend, optimisticPreviewUrls } = setup(false);
  expect(await onSend()).toBe(true);
  expect(optimisticPreviewUrls()).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
  expect(optimisticPreviewUrls()).not.toContain("blob:capture");
  expect(revoked.mock.calls).toEqual([["blob:capture"]]);
});

it("releases the captured screenshot when the queued images cannot be saved", async () => {
  mocks.persistComposerImageBlob.mockRejectedValue(new Error("quota"));
  const { onSend, enqueueQueuedComposerTurn } = setup(true);
  expect(await onSend()).toBe(false);
  expect(enqueueQueuedComposerTurn).not.toHaveBeenCalled();
  expect(revoked.mock.calls).toEqual([["blob:capture"]]);
});

it("releases the captured screenshot when the workspace cannot be prepared", async () => {
  mocks.prepareChatSendWorkspace.mockResolvedValue(false);
  expect(await setup(false).onSend()).toBe(false);
  expect(revoked.mock.calls).toEqual([["blob:capture"]]);

  revoked.mockClear();
  mocks.prepareChatSendWorkspace.mockRejectedValue(new Error("project create failed"));
  await expect(setup(false).onSend()).rejects.toThrow("project create failed");
  expect(revoked.mock.calls).toEqual([["blob:capture"]]);
});

it("hands sent previews to the optimistic message and frees images left out of the send", async () => {
  mocks.prepareChatSendWorkspace.mockImplementation(async () => {
    useComposerDraftStore
      .getState()
      .addImage(threadId, makeImage({ id: "late", previewUrl: "blob:late", name: "late.png" }));
    return { threadIdForSend: threadId };
  });
  const { onSend, optimisticPreviewUrls } = setup(false);
  expect(await onSend()).toBe(true);
  expect(optimisticPreviewUrls()).toEqual(["blob:attached", "blob:capture"]);
  expect(revoked.mock.calls).toEqual([["blob:late"]]);
});

it("releases the captured screenshot of a drained queued turn, which shows a cloned preview", async () => {
  const { onSend, optimisticPreviewUrls } = setup(false);
  const queuedTurn = makeQueuedChatTurn(
    "queued",
    makeImage({ id: "queued-image", previewUrl: "blob:queued" }),
  );
  expect(await onSend(undefined, "queue", queuedTurn)).toBe(true);
  expect(optimisticPreviewUrls()).toEqual(["blob:created-1", "blob:created-2"]);
  expect(revoked.mock.calls).toEqual([["blob:capture"]]);
});

it.each([
  { outcome: "queued", queue: true, workspace: {}, sent: true, expected: [["blob:restored"]] },
  {
    outcome: "not sent",
    queue: false,
    workspace: false,
    sent: false,
    expected: [["blob:restored"]],
  },
  {
    outcome: "sent",
    queue: false,
    workspace: { threadIdForSend: threadId },
    sent: true,
    expected: [],
  },
])(
  "releases a saved image restored for a turn that is $outcome only if nothing shows it",
  async (c) => {
    mocks.maybeResolveBrowserPromptAttachment.mockResolvedValue({ requested: false, image: null });
    mocks.prepareChatSendWorkspace.mockResolvedValue(c.workspace);
    const { draftsByThreadId } = useComposerDraftStore.getState();
    const saved = {
      id: "saved",
      name: "saved.png",
      mimeType: "image/png",
      sizeBytes: 3,
      blobKey: "saved-key",
    };
    useComposerDraftStore.setState({
      draftsByThreadId: {
        ...draftsByThreadId,
        [threadId]: { ...draftsByThreadId[threadId]!, persistedAttachments: [saved] },
      },
    });
    mocks.hydratePendingBlobComposerAttachments.mockResolvedValue([
      makeImage({ id: "saved", previewUrl: "blob:restored", name: "saved.png" }),
    ]);
    expect(await setup(c.queue).onSend()).toBe(c.sent);
    expect(revoked.mock.calls).toEqual(c.expected);
  },
);
