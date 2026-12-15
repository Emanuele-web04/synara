import type { ProjectId, ThreadId } from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  getProviderInstanceOptions,
  getProviderStartOptions,
  resolveNewChatDefault,
  useAppSettings,
} from "~/appSettings";
import { createGitHubItemContextDraft } from "~/components/chat/environment/environmentPullRequest.logic";
import { useSidechatShortcut } from "~/components/chat/useSidechatShortcut";
import {
  githubItemCardSourceFromIssue,
  githubItemCardSourceFromPullRequest,
  githubItemSidechatContext,
  type GitHubItemAgentTarget,
} from "~/components/pullRequest/githubItemAgentContext";
import { focusPullRequestRow } from "~/components/pullRequest/pullRequestFocus";
import { toastManager } from "~/components/ui/toast";
import {
  resolvePreferredComposerModelSelection,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";
import { addChatPullRequestContext } from "~/lib/chatReferences";
import type { ModelSelection } from "@synara/contracts";
import { githubIssueDetailQueryOptions } from "~/lib/githubInboxQueryOptions";
import { pullRequestDetailQueryOptions } from "~/lib/pullRequestReactQuery";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { createStandaloneSidechat, resolveSidechatRuntimeMode } from "~/lib/sidechatCreation";
import { registerSidechatCreator } from "~/lib/sidechatCreatorRegistry";
import { promoteThreadCreate } from "~/lib/threadCreatePromotion";
import { readNativeApi } from "~/nativeApi";
import { selectRightDockState, useRightDockStore } from "~/rightDockStore";
import { GITHUB_INBOX_DOCK_HOST_ID } from "~/rightDockStore.logic";
import { useStore } from "~/store";
import { createSidechatSummariesForGitHubItemSelector } from "~/storeSelectors";
import type { SidebarThreadSummary } from "~/types";
import type { GitHubInboxSelection } from "./githubInbox.logic";

const EMPTY_SIDECHATS: readonly SidebarThreadSummary[] = [];
const selectNoSidechats = () => EMPTY_SIDECHATS;

/** New side chats start in approval-required so nothing in an item's text can change files or git without the user's say-so. */
const STANDALONE_SIDECHAT_RUNTIME_MODE = "approval-required" as const;

interface GitHubItemKey {
  projectId: ProjectId;
  repository: string;
  number: number;
}

function itemKey(item: GitHubItemKey): string {
  return `${item.repository.toLowerCase()}\u0000${item.number}`;
}

function liveSidechatId(sidechats: readonly SidebarThreadSummary[]): ThreadId | null {
  return sidechats.find((thread) => !thread.sidechatExpiredAt)?.id ?? null;
}

function readItemSidechats(item: GitHubItemKey): readonly SidebarThreadSummary[] {
  return createSidechatSummariesForGitHubItemSelector(item)(useStore.getState());
}

function showSidechat(threadId: ThreadId): void {
  const store = useRightDockStore.getState();
  store.setSidechatPaneThread(GITHUB_INBOX_DOCK_HOST_ID, threadId);
  store.setDockOpen(GITHUB_INBOX_DOCK_HOST_ID, true);
}

function enqueueItemQuestion(input: {
  threadId: ThreadId;
  question: string;
  target: GitHubItemAgentTarget;
  modelSelection: ModelSelection;
  providerOptionsForDispatch: ReturnType<typeof getProviderStartOptions>;
}): void {
  useComposerDraftStore.getState().enqueueQueuedTurn(input.threadId, {
    id: randomUUID(),
    kind: "chat",
    createdAt: new Date().toISOString(),
    previewText: input.question,
    prompt: input.question,
    assistantSelections: [],
    images: [],
    files: [],
    browserAnnotations: [],
    terminalContexts: [],
    fileComments: [],
    pastedTexts: [],
    pullRequestContexts: [createGitHubItemContextDraft(input.target.source, { checkedOut: false })],
    skills: [],
    mentions: [],
    selectedProvider: input.modelSelection.provider,
    selectedModel: input.modelSelection.model,
    selectedPromptEffort: null,
    modelSelection: input.modelSelection,
    ...(input.providerOptionsForDispatch
      ? { providerOptionsForDispatch: input.providerOptionsForDispatch }
      : {}),
    runtimeMode: resolveSidechatRuntimeMode(STANDALONE_SIDECHAT_RUNTIME_MODE, input.modelSelection),
    interactionMode: "default",
    envMode: "local",
  });
}

export function useGitHubInboxSidechat(selection: GitHubInboxSelection | null) {
  const queryClient = useQueryClient();
  const { settings } = useAppSettings();
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const dockState = useRightDockStore(
    useMemo(() => selectRightDockState(GITHUB_INBOX_DOCK_HOST_ID), []),
  );
  const projectId = selection?.projectId ?? null;
  const repository = selection?.repository ?? null;
  const number = selection?.number ?? null;
  const selectedKey =
    projectId !== null && repository !== null && number !== null
      ? itemKey({ projectId, repository, number })
      : null;
  const selectedKeyRef = useRef(selectedKey);
  useLayoutEffect(() => {
    selectedKeyRef.current = selectedKey;
    return () => {
      selectedKeyRef.current = null;
    };
  }, [selectedKey]);
  const selectItemSidechats = useMemo(
    () =>
      projectId !== null && repository !== null && number !== null
        ? createSidechatSummariesForGitHubItemSelector({ repository, number })
        : selectNoSidechats,
    [projectId, repository, number],
  );
  const itemSidechats = useStore(selectItemSidechats);
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const creatingKeys = useRef(new Set<string>());

  useEffect(() => {
    if (!threadsHydrated) return;
    const latest = selectItemSidechats(useStore.getState())[0]?.id ?? null;
    const dock = useRightDockStore.getState();
    dock.setSidechatPaneThread(GITHUB_INBOX_DOCK_HOST_ID, latest);
    if (latest === null) dock.setDockOpen(GITHUB_INBOX_DOCK_HOST_ID, false);
  }, [selectItemSidechats, threadsHydrated]);

  const shortcutConfig = useQuery(serverConfigQueryOptions());
  const { focusSidechat } = useSidechatShortcut({
    threadId: GITHUB_INBOX_DOCK_HOST_ID,
    enabled: selection !== null,
    keybindings: shortcutConfig.data?.keybindings ?? [],
    sidechats: itemSidechats,
    createSidechat: () => createForSelection(),
    revealSidechat: () => undefined,
    onHidden: () => {
      if (selection) focusPullRequestRow(document, selection);
    },
  });

  const defaultModelSelectionFor = (projectId: ProjectId): ModelSelection => {
    const project = useStore.getState().projects.find((entry) => entry.id === projectId);
    const draftStore = useComposerDraftStore.getState();
    return resolvePreferredComposerModelSelection({
      draft: {
        modelSelectionByProvider: draftStore.stickyModelSelectionByProvider,
        activeProvider: draftStore.stickyActiveProvider,
      },
      threadModelSelection: null,
      projectModelSelection: project?.defaultModelSelection ?? null,
      newChatDefault: resolveNewChatDefault(settings),
      resolveProviderForInstanceId: (instanceId) =>
        getProviderInstanceOptions(settings).find((instance) => instance.instanceId === instanceId)
          ?.provider,
    });
  };

  const createForTarget = (target: GitHubItemAgentTarget, question?: string): Promise<void> => {
    const key = itemKey({
      projectId: target.projectId,
      repository: target.source.repository,
      number: target.source.number,
    });
    if (creatingKeys.current.has(key)) return Promise.resolve();
    const api = readNativeApi();
    if (!api) {
      toastManager.add({ type: "error", title: "Could not start a side chat" });
      return Promise.resolve();
    }
    creatingKeys.current.add(key);
    setPendingKeys(new Set(creatingKeys.current));
    const modelSelection = defaultModelSelectionFor(target.projectId);
    return createStandaloneSidechat({
      api,
      projectId: target.projectId,
      context: githubItemSidechatContext(target.source),
      itemTitle: target.source.title,
      modelSelection,
      runtimeMode: STANDALONE_SIDECHAT_RUNTIME_MODE,
      dispatchCreate: (command) => promoteThreadCreate(command, api),
      openSidechat: (threadId) => {
        if (question) {
          enqueueItemQuestion({
            threadId,
            question,
            target,
            modelSelection,
            providerOptionsForDispatch: getProviderStartOptions(
              settings,
              modelSelection.instanceId,
            ),
          });
        } else {
          addChatPullRequestContext(
            threadId,
            createGitHubItemContextDraft(target.source, { checkedOut: false }),
          );
        }
        if (selectedKeyRef.current !== selectedKey) return;
        showSidechat(threadId);
        focusSidechat(threadId);
      },
      syncServerShellSnapshot: (snapshot) => useStore.getState().syncServerShellSnapshot(snapshot),
    })
      .then((result) => {
        if (result.snapshotError) {
          toastManager.add({
            type: "warning",
            title: "Side chat is still syncing",
            description: "It will appear as soon as the thread list refreshes.",
          });
        }
      })
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: "Could not start a side chat",
          description:
            error instanceof Error
              ? error.message
              : "An error occurred while creating the side chat.",
        });
      })
      .finally(() => {
        creatingKeys.current.delete(key);
        setPendingKeys(new Set(creatingKeys.current));
      });
  };

  const ask = (target: GitHubItemAgentTarget) => {
    const existing = liveSidechatId(
      readItemSidechats({
        projectId: target.projectId,
        repository: target.source.repository,
        number: target.source.number,
      }),
    );
    if (existing) {
      showSidechat(existing);
      focusSidechat(existing);
      return;
    }
    void createForTarget(target);
  };

  const askQuestion = (target: GitHubItemAgentTarget, question: string) => {
    const text = question.trim();
    if (!text) return;
    const summaries = readItemSidechats({
      projectId: target.projectId,
      repository: target.source.repository,
      number: target.source.number,
    });
    const existing = liveSidechatId(summaries);
    if (existing) {
      const modelSelection =
        summaries.find((thread) => thread.id === existing)?.modelSelection ??
        defaultModelSelectionFor(target.projectId);
      enqueueItemQuestion({
        threadId: existing,
        question: text,
        target,
        modelSelection,
        providerOptionsForDispatch: getProviderStartOptions(settings, modelSelection.instanceId),
      });
      showSidechat(existing);
      return;
    }
    void createForTarget(target, text);
  };

  const createForSelection = (): Promise<void> => {
    if (!selection) return Promise.resolve();
    const input = {
      projectId: selection.projectId,
      repository: selection.repository,
      number: selection.number,
    };
    const loadSource =
      selection.kind === "issue"
        ? queryClient
            .ensureQueryData(githubIssueDetailQueryOptions(input))
            .then(githubItemCardSourceFromIssue)
        : queryClient
            .ensureQueryData(pullRequestDetailQueryOptions(input))
            .then(githubItemCardSourceFromPullRequest);
    return loadSource.then(
      (source) => createForTarget({ projectId: selection.projectId, source }),
      (error: unknown) => {
        toastManager.add({
          type: "error",
          title: "Could not start a side chat",
          description: error instanceof Error ? error.message : "The item could not be loaded.",
        });
      },
    );
  };

  const shownSidechatId =
    dockState.panes.find((pane) => pane.kind === "sidechat")?.threadId ?? null;
  const createForSelectionRef = useRef(createForSelection);
  useEffect(() => {
    createForSelectionRef.current = createForSelection;
  });
  useEffect(() => {
    if (!shownSidechatId || selectedKey === null) return;
    return registerSidechatCreator(shownSidechatId, () => createForSelectionRef.current());
  }, [selectedKey, shownSidechatId]);

  return {
    dockState,
    ask,
    askQuestion,
    sidechats: itemSidechats,
    openSidechat: (threadId: ThreadId) => {
      showSidechat(threadId);
      focusSidechat(threadId);
    },
    newSidechat: () => void createForSelection(),
    askSelected: () => {
      const existing = liveSidechatId(itemSidechats);
      if (existing) {
        showSidechat(existing);
        focusSidechat(existing);
        return;
      }
      void createForSelection();
    },
    askPending: selectedKey !== null && pendingKeys.has(selectedKey),
  };
}
