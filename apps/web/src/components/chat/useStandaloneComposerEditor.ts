// FILE: useStandaloneComposerEditor.ts
// Purpose: Handles standalone composer insertion, cursor, and menu key behavior.
// Layer: Chat UI hook shared by Kanban and Point and ask
// Exports: useStandaloneComposerEditor

import type {
  ModelSlug,
  ProviderInteractionMode,
  ProviderInstanceId,
  ProviderKind,
  ProviderMentionReference,
  ProviderSkillReference,
  Mate,
} from "@synara/contracts";
import { type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";

import type { ComposerCommandItem } from "~/components/chat/ComposerCommandMenu";
import type { ComposerLocalDirectoryMenuHandle } from "~/components/chat/ComposerLocalDirectoryMenu";
import {
  collapseExpandedComposerCursor,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  replaceTextRange,
  type ComposerCommandKey,
  type ComposerTrigger,
} from "~/composer-logic";
import {
  ensureLeadingSpaceForReplacement,
  extendReplacementRangeForTrailingSpace,
} from "~/composerTriggerInsertion";
import {
  composerMentionPathNeedsQuoting,
  formatComposerMentionToken,
  skillMentionPrefix,
} from "~/lib/composerMentions";
import {
  syncTerminalContextsByIds,
  terminalContextIdListsEqual,
  type TerminalContextDraft,
} from "~/lib/terminalContext";

interface UseStandaloneComposerEditorInput {
  readonly promptRef: MutableRefObject<string>;
  readonly setPrompt: (nextPrompt: string) => void;
  readonly readSnapshot: () =>
    | { value: string; cursor: number; expandedCursor: number }
    | undefined;
  readonly scheduleFocusAt: (cursor?: number) => void;
  readonly localDirectoryMenuRef: RefObject<ComposerLocalDirectoryMenuHandle | null>;
  readonly composerCursor: number;
  readonly setComposerCursor: Dispatch<SetStateAction<number>>;
  readonly setComposerTrigger: Dispatch<SetStateAction<ComposerTrigger | null>>;
  readonly composerHighlightedItemId: string | null;
  readonly setComposerHighlightedItemId: Dispatch<SetStateAction<string | null>>;
  readonly composerMenuItems: readonly ComposerCommandItem[];
  readonly activeComposerMenuItem: ComposerCommandItem | null;
  readonly isLocalFolderBrowserOpen: boolean;
  readonly localFolderBrowseRootPath: string | null;
  readonly composerTerminalContexts: readonly TerminalContextDraft[];
  readonly composerSkills: readonly ProviderSkillReference[];
  readonly composerMentions: readonly ProviderMentionReference[];
  readonly setSkills: (skills: ProviderSkillReference[]) => void;
  readonly setMentions: (mentions: ProviderMentionReference[]) => void;
  readonly setTerminalContexts?: (contexts: TerminalContextDraft[]) => void;
  readonly onSelectMate?: (mate: Mate) => void;
  readonly onClear?: () => void;
  readonly selectedProvider: ProviderKind;
  readonly handleProviderModelChange?: (
    provider: ProviderKind,
    model: ModelSlug,
    instanceId?: ProviderInstanceId,
  ) => void;
  readonly setInteractionMode?: Dispatch<SetStateAction<ProviderInteractionMode>>;
  readonly onCreate: () => void;
}

export function useStandaloneComposerEditor(input: UseStandaloneComposerEditorInput) {
  const {
    promptRef,
    setPrompt,
    readSnapshot,
    scheduleFocusAt,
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
    setSkills,
    setMentions,
    setTerminalContexts,
    onSelectMate,
    onClear,
    selectedProvider,
    handleProviderModelChange,
    setInteractionMode,
    onCreate,
  } = input;

  const scheduleComposerFocus = () => scheduleFocusAt();

  const applyPromptReplacement = (
    rangeStart: number,
    rangeEnd: number,
    replacement: string,
    options?: { expectedText?: string; cursorOffset?: number },
  ): number | false => {
    const currentText = promptRef.current;
    const safeStart = Math.max(0, Math.min(currentText.length, rangeStart));
    const safeEnd = Math.max(safeStart, Math.min(currentText.length, rangeEnd));
    if (
      options?.expectedText !== undefined &&
      currentText.slice(safeStart, safeEnd) !== options.expectedText
    ) {
      return false;
    }
    const next = replaceTextRange(currentText, rangeStart, rangeEnd, replacement);
    let nextCursor = collapseExpandedComposerCursor(next.text, next.cursor);
    if (options?.cursorOffset !== undefined) {
      nextCursor = Math.max(0, nextCursor + options.cursorOffset);
    }
    promptRef.current = next.text;
    setPrompt(next.text);
    setComposerCursor(nextCursor);
    setComposerTrigger(
      detectComposerTrigger(next.text, expandCollapsedComposerCursor(next.text, nextCursor)),
    );
    scheduleFocusAt(nextCursor);
    return nextCursor;
  };

  const readComposerSnapshot = () => {
    const editorSnapshot = readSnapshot();
    if (editorSnapshot) {
      return editorSnapshot;
    }
    return {
      value: promptRef.current,
      cursor: composerCursor,
      expandedCursor: expandCollapsedComposerCursor(promptRef.current, composerCursor),
      selectionCollapsed: true,
      terminalContextIds: composerTerminalContexts.map((context) => context.id),
    };
  };

  const resolveActiveComposerTrigger = (): {
    snapshot: { value: string; cursor: number; expandedCursor: number };
    trigger: ComposerTrigger | null;
  } => {
    const snapshot = readComposerSnapshot();
    return {
      snapshot,
      trigger: detectComposerTrigger(snapshot.value, snapshot.expandedCursor),
    };
  };

  const applyComposerTriggerReplacement = (params: {
    snapshot: { value: string };
    trigger: ComposerTrigger;
    base: string;
    cursorOffset?: number;
    onApplied?: () => void;
  }): number | false => {
    const { snapshot, trigger, base, cursorOffset, onApplied } = params;
    const replacement = ensureLeadingSpaceForReplacement(snapshot.value, trigger.rangeStart, base);
    const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
      snapshot.value,
      trigger.rangeEnd,
      replacement,
    );
    const options: { expectedText: string; cursorOffset?: number } = {
      expectedText: snapshot.value.slice(trigger.rangeStart, replacementRangeEnd),
    };
    if (cursorOffset !== undefined) {
      options.cursorOffset = cursorOffset;
    }
    const applied = applyPromptReplacement(
      trigger.rangeStart,
      replacementRangeEnd,
      replacement,
      options,
    );
    if (applied !== false) {
      onApplied?.();
      setComposerHighlightedItemId(null);
    }
    return applied;
  };

  const handleSelectLocalDirectoryMention = (absolutePath: string) => {
    const { snapshot, trigger } = resolveActiveComposerTrigger();
    if (!trigger) return;
    applyComposerTriggerReplacement({
      snapshot,
      trigger,
      base: `${formatComposerMentionToken(absolutePath)} `,
    });
  };

  const handleNavigateLocalFolder = (absolutePath: string) => {
    const { snapshot, trigger } = resolveActiveComposerTrigger();
    if (!trigger) return;
    const separator = absolutePath.includes("\\") ? "\\" : "/";
    const withTrailingSeparator = absolutePath.endsWith(separator)
      ? absolutePath
      : `${absolutePath}${separator}`;
    const base = composerMentionPathNeedsQuoting(withTrailingSeparator)
      ? `@"${withTrailingSeparator}`
      : `@${withTrailingSeparator}`;
    applyComposerTriggerReplacement({ snapshot, trigger, base });
  };

  const setPromptAtEnd = (nextPrompt: string) => {
    promptRef.current = nextPrompt;
    setPrompt(nextPrompt);
    setComposerCursor(collapseExpandedComposerCursor(nextPrompt, nextPrompt.length));
    setComposerTrigger(detectComposerTrigger(nextPrompt, nextPrompt.length));
    scheduleComposerFocus();
  };

  const appendComposerPromptText = (text: string) => {
    const current = promptRef.current;
    const needsSeparator = current.length > 0 && !/\s$/.test(current);
    setPromptAtEnd(`${current}${needsSeparator ? " " : ""}${text} `);
  };

  const onSelectComposerItem = (item: ComposerCommandItem) => {
    const { snapshot, trigger } = resolveActiveComposerTrigger();
    if (!trigger) return;
    if (item.type === "recipient" && onSelectMate) {
      applyComposerTriggerReplacement({
        snapshot,
        trigger,
        base: "",
        onApplied: () => onSelectMate(item.mate),
      });
      return;
    }
    if (item.type === "path") {
      applyComposerTriggerReplacement({
        snapshot,
        trigger,
        base: `${formatComposerMentionToken(item.path)} `,
      });
      return;
    }
    if (item.type === "local-root") {
      handleNavigateLocalFolder(localFolderBrowseRootPath ?? "/");
      return;
    }
    if (item.type === "provider-native-command") {
      applyComposerTriggerReplacement({ snapshot, trigger, base: `/${item.command} ` });
      return;
    }
    if (item.type === "skill") {
      applyComposerTriggerReplacement({
        snapshot,
        trigger,
        base: `${skillMentionPrefix(selectedProvider)}${item.skill.name} `,
        onApplied: () => {
          const nextSkill = {
            name: item.skill.name,
            path: item.skill.path,
          } satisfies ProviderSkillReference;
          const exists = composerSkills.some(
            (skill) => skill.name === nextSkill.name && skill.path === nextSkill.path,
          );
          if (!exists) {
            setSkills([...composerSkills, nextSkill]);
          }
        },
      });
      return;
    }
    if (item.type === "plugin" || item.type === "thread" || item.type === "connector") {
      applyComposerTriggerReplacement({
        snapshot,
        trigger,
        base: `${formatComposerMentionToken(item.mention.name)} `,
        onApplied: () => {
          const nextWithoutSameName = composerMentions.filter(
            (mention) => mention.name !== item.mention.name,
          );
          setMentions([...nextWithoutSameName, item.mention]);
        },
      });
      return;
    }
    if (item.type === "model" && handleProviderModelChange) {
      handleProviderModelChange(item.provider, item.model, item.instanceId);
      applyComposerTriggerReplacement({ snapshot, trigger, base: "" });
      return;
    }
    if (item.type === "agent") {
      applyComposerTriggerReplacement({
        snapshot,
        trigger,
        base: `@${item.alias}()`,
        cursorOffset: -1,
      });
      return;
    }
    if (item.type === "slash-command" && setInteractionMode) {
      if (item.command === "clear") {
        onClear?.();
        setComposerCursor(0);
        setComposerTrigger(null);
        return;
      }
      if (item.command === "plan" || item.command === "debug" || item.command === "default") {
        setInteractionMode(item.command);
        applyComposerTriggerReplacement({ snapshot, trigger, base: "" });
      }
    }
  };

  const onPromptChange = (
    nextPrompt: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
    terminalContextIds: string[],
  ) => {
    promptRef.current = nextPrompt;
    setPrompt(nextPrompt);
    if (!terminalContextIdListsEqual(composerTerminalContexts, terminalContextIds)) {
      setTerminalContexts?.(
        syncTerminalContextsByIds(composerTerminalContexts, terminalContextIds),
      );
    }
    setComposerCursor(nextCursor);
    setComposerTrigger(
      cursorAdjacentToMention ? null : detectComposerTrigger(nextPrompt, expandedCursor),
    );
  };

  const nudgeComposerMenuHighlight = (key: "ArrowDown" | "ArrowUp") => {
    if (composerMenuItems.length === 0) {
      return;
    }
    const highlightedIndex = composerMenuItems.findIndex(
      (item) => item.id === composerHighlightedItemId,
    );
    const normalizedIndex = highlightedIndex >= 0 ? highlightedIndex : key === "ArrowDown" ? -1 : 0;
    const offset = key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      (normalizedIndex + offset + composerMenuItems.length) % composerMenuItems.length;
    setComposerHighlightedItemId(composerMenuItems[nextIndex]?.id ?? null);
  };

  const onComposerCommandKey = (key: ComposerCommandKey, event: KeyboardEvent) => {
    if (key === "Tab" && event.shiftKey) {
      if (!setInteractionMode) return false;
      setInteractionMode((current) => (current === "plan" ? "default" : "plan"));
      return true;
    }

    if (event.isComposing) return false;
    const { trigger } = resolveActiveComposerTrigger();
    const menuIsActive = trigger !== null;

    if (menuIsActive && isLocalFolderBrowserOpen) {
      if (key === "ArrowDown") {
        localDirectoryMenuRef.current?.moveHighlight("down");
        return true;
      }
      if (key === "ArrowUp") {
        localDirectoryMenuRef.current?.moveHighlight("up");
        return true;
      }
      if (key === "Enter" || key === "Tab") {
        localDirectoryMenuRef.current?.activateHighlighted();
        return true;
      }
    }

    if (menuIsActive) {
      if (key === "ArrowDown" && composerMenuItems.length > 0) {
        nudgeComposerMenuHighlight("ArrowDown");
        return true;
      }
      if (key === "ArrowUp" && composerMenuItems.length > 0) {
        nudgeComposerMenuHighlight("ArrowUp");
        return true;
      }
      if (key === "Tab" || key === "Enter") {
        const selectedItem = activeComposerMenuItem ?? composerMenuItems[0];
        if (selectedItem) {
          onSelectComposerItem(selectedItem);
          return true;
        }
      }
    }

    if (key === "Enter" && !event.shiftKey) {
      onCreate();
      return true;
    }
    return false;
  };

  return {
    scheduleComposerFocus,
    setPromptAtEnd,
    appendComposerPromptText,
    handleSelectLocalDirectoryMention,
    handleNavigateLocalFolder,
    onSelectComposerItem,
    onPromptChange,
    onComposerCommandKey,
  };
}
