// FILE: useKanbanTaskComposerMenu.ts
// Purpose: Wires kanban composer menu discovery to editor insertion/key handling.
// Layer: Kanban UI hook
// Exports: useKanbanTaskComposerMenu

import type {
  ModelSlug,
  ProviderInteractionMode,
  ProviderInstanceId,
  ProviderKind,
  ProviderMentionReference,
  ProviderSkillReference,
} from "@synara/contracts";
import {
  useEffect,
  useState,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";

import type { ComposerPromptEditorHandle } from "~/components/ComposerPromptEditor";
import type { ComposerLocalDirectoryMenuHandle } from "~/components/chat/ComposerLocalDirectoryMenu";
import {
  clampCollapsedComposerCursor,
  collapseExpandedComposerCursor,
  detectComposerTrigger,
  type ComposerTrigger,
} from "~/composer-logic";
import type { TerminalContextDraft } from "~/lib/terminalContext";
import {
  useKanbanTaskComposerDiscovery,
  type UseKanbanTaskComposerDiscoveryInput,
} from "./useKanbanTaskComposerDiscovery";
import { useStandaloneComposerEditor } from "../chat/useStandaloneComposerEditor";
import { useComposerDraftStore } from "../../composerDraftStore";

interface UseKanbanTaskComposerMenuInput extends Omit<
  UseKanbanTaskComposerDiscoveryInput,
  "composerTrigger"
> {
  readonly prompt: string;
  readonly promptRef: MutableRefObject<string>;
  readonly setPrompt: (nextPrompt: string) => void;
  readonly composerEditorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly localDirectoryMenuRef: RefObject<ComposerLocalDirectoryMenuHandle | null>;
  readonly composerTerminalContexts: readonly TerminalContextDraft[];
  readonly composerSkills: readonly ProviderSkillReference[];
  readonly composerMentions: readonly ProviderMentionReference[];
  readonly handleProviderModelChange: (
    provider: ProviderKind,
    model: ModelSlug,
    instanceId?: ProviderInstanceId,
  ) => void;
  readonly setInteractionMode: Dispatch<SetStateAction<ProviderInteractionMode>>;
  readonly onCreate: () => void;
}

export function useKanbanTaskComposerMenu(input: UseKanbanTaskComposerMenuInput) {
  const {
    prompt,
    promptRef,
    setPrompt,
    composerEditorRef,
    localDirectoryMenuRef,
    composerTerminalContexts,
    composerSkills,
    composerMentions,
    scratchThreadId,
    selectedProvider,
    handleProviderModelChange,
    setInteractionMode,
    onCreate,
  } = input;
  const [composerCursorState, setComposerCursor] = useState(() =>
    collapseExpandedComposerCursor(prompt, prompt.length),
  );
  // Clamped at read time so a prompt change never needs a state-syncing effect.
  const composerCursor = clampCollapsedComposerCursor(prompt, composerCursorState);
  const [composerTrigger, setComposerTrigger] = useState<ComposerTrigger | null>(() =>
    detectComposerTrigger(prompt, prompt.length),
  );
  const [composerHighlightedItemId, setComposerHighlightedItemId] = useState<string | null>(null);

  useEffect(() => {
    promptRef.current = prompt;
  }, [prompt, promptRef]);

  const {
    mentionTriggerQuery,
    isLocalFolderBrowserOpen,
    localFolderBrowseRootPath,
    composerMenuItems,
    isComposerMenuLoading,
  } = useKanbanTaskComposerDiscovery({ ...input, composerTrigger });
  const activeComposerMenuItem =
    composerMenuItems.find((item) => item.id === composerHighlightedItemId) ??
    composerMenuItems[0] ??
    null;
  const editor = useStandaloneComposerEditor({
    promptRef,
    setPrompt,
    readSnapshot: () => composerEditorRef.current?.readSnapshot(),
    scheduleFocusAt: (cursor) => {
      window.requestAnimationFrame(() => {
        if (cursor === undefined) composerEditorRef.current?.focusAtEnd();
        else composerEditorRef.current?.focusAt(cursor);
      });
    },
    localDirectoryMenuRef,
    composerCursor,
    setComposerCursor,
    setComposerTrigger,
    composerHighlightedItemId,
    setComposerHighlightedItemId,
    composerMenuItems,
    activeComposerMenuItem,
    isLocalFolderBrowserOpen,
    localFolderBrowseRootPath,
    composerTerminalContexts,
    composerSkills,
    composerMentions,
    setSkills: (skills) => useComposerDraftStore.getState().setSkills(scratchThreadId, skills),
    setMentions: (mentions) =>
      useComposerDraftStore.getState().setMentions(scratchThreadId, mentions),
    setTerminalContexts: (contexts) =>
      useComposerDraftStore.getState().setTerminalContexts(scratchThreadId, contexts),
    onClear: () => useComposerDraftStore.getState().clearComposerContent(scratchThreadId),
    selectedProvider,
    handleProviderModelChange,
    setInteractionMode,
    onCreate,
  });

  return {
    composerCursor,
    composerTrigger,
    mentionTriggerQuery,
    isLocalFolderBrowserOpen,
    localFolderBrowseRootPath,
    composerMenuItems,
    activeComposerMenuItem,
    isComposerMenuLoading,
    setComposerHighlightedItemId,
    ...editor,
  };
}
