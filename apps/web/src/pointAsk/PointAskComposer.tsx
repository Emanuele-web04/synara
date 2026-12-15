// The compact input and chat menu in the panel's document. Keep the temporary draft
// here so it neither overwrites a mate's chat draft nor survives a dismissal.
import type { Mate, ProviderMentionReference, ProviderSkillReference } from "@synara/contracts";
import { resolveModelSelectionInstanceId } from "@synara/shared/providerInstances";
import { useLayoutEffect, useRef, useState, type RefObject, type ReactNode } from "react";
import { ComposerCommandMenu } from "~/components/chat/ComposerCommandMenu";
import {
  ComposerLocalDirectoryMenu,
  type ComposerLocalDirectoryMenuHandle,
} from "~/components/chat/ComposerLocalDirectoryMenu";
import { COMPOSER_ACTION_CIRCLE_CLASS_NAME } from "~/components/chat/composerPickerStyles";
import { useStandaloneComposerEditor } from "~/components/chat/useStandaloneComposerEditor";
import { Button } from "~/components/ui/button";
import {
  collapseExpandedComposerCursor,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  type ComposerTrigger,
} from "~/composer-logic";
import { useTheme } from "~/hooks/useTheme";
import { useTranslation } from "~/i18n";
import {
  filterPromptSkillReferences,
  filterPromptProviderMentionReferences,
  isThreadProviderMentionReference,
} from "~/lib/composerMentions";
import { ComposerSendArrowIcon } from "~/lib/icons";
import type { PointAskDraft } from "./askSynMate";
import { usePointAskMenu } from "./usePointAskMenu";

export function PointAskComposer({
  mate,
  inputRef,
  leading,
  placeholder,
  holdSend,
  onAsk,
  onSelectMate,
  onCycleMate,
}: {
  mate: Mate;
  inputRef: RefObject<HTMLInputElement | null>;
  leading: ReactNode;
  placeholder: string;
  holdSend: boolean;
  onAsk: (draft: PointAskDraft) => Promise<boolean>;
  onSelectMate: (recipient: Mate) => void;
  /** Tab and Shift+Tab on an empty draft move to the next or previous mate. */
  onCycleMate?: ((direction: 1 | -1) => void) | undefined;
}) {
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const promptRef = useRef("");
  const localDirectoryMenuRef = useRef<ComposerLocalDirectoryMenuHandle>(null);
  const [prompt, setPrompt] = useState("");
  const [cursor, setCursor] = useState(0);
  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [skills, setSkills] = useState<ProviderSkillReference[]>([]);
  const [mentions, setMentions] = useState<ProviderMentionReference[]>([]);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const { items, discovery, homeDir } = usePointAskMenu(mate, trigger);
  const active = items.find((item) => item.id === highlight) ?? items[0] ?? null;
  const canSend = !holdSend && !sending && !!prompt.trim();
  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    setFailed(false);
    const sent = await onAsk({ question: prompt, skills, mentions }).catch(() => false);
    setSending(false);
    if (!sent) {
      setFailed(true);
      return;
    }
    promptRef.current = "";
    setPrompt("");
    setCursor(0);
    setTrigger(null);
    setHighlight(null);
    setSkills([]);
    setMentions([]);
    inputRef.current?.focus();
  };
  // Apply a pick in the same commit as its text. A frame in the main window
  // can arrive after the next keystroke in the floating window.
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (pendingCaret.current === null || !input) return;
    const position = expandCollapsedComposerCursor(input.value, pendingCaret.current);
    pendingCaret.current = null;
    input.focus();
    input.setSelectionRange(position, position);
  });
  const editor = useStandaloneComposerEditor({
    promptRef,
    setPrompt,
    readSnapshot: () => {
      const input = inputRef.current;
      if (!input) return;
      const expandedCursor = input.selectionStart ?? input.value.length;
      return {
        value: input.value,
        cursor: collapseExpandedComposerCursor(input.value, expandedCursor),
        expandedCursor,
      };
    },
    scheduleFocusAt: (offset) => {
      pendingCaret.current = offset ?? promptRef.current.length;
    },
    localDirectoryMenuRef,
    composerCursor: cursor,
    setComposerCursor: setCursor,
    setComposerTrigger: setTrigger,
    composerHighlightedItemId: active?.id ?? null,
    setComposerHighlightedItemId: setHighlight,
    composerMenuItems: items,
    activeComposerMenuItem: active,
    isLocalFolderBrowserOpen: discovery.isLocalFolderBrowserOpen,
    localFolderBrowseRootPath: "/",
    composerTerminalContexts: [],
    composerSkills: skills,
    composerMentions: mentions,
    setSkills,
    setMentions,
    selectedProvider: mate.modelSelection.provider,
    onSelectMate: (next) => {
      if (
        resolveModelSelectionInstanceId(next.modelSelection) !==
        resolveModelSelectionInstanceId(mate.modelSelection)
      ) {
        // Provider-specific references belong to the previous engine.
        setSkills([]);
        setMentions((previous) => previous.filter(isThreadProviderMentionReference));
      }
      onSelectMate(next);
    },
    onCreate: () => void submit(),
  });
  return (
    <div
      className="point-ask__composer"
      onKeyDownCapture={(event) => {
        if (trigger && event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          setTrigger(null);
          setHighlight(null);
        }
      }}
    >
      {trigger && !sending ? (
        <div className="point-ask__menu">
          {discovery.isLocalFolderBrowserOpen ? (
            <ComposerLocalDirectoryMenu
              handleRef={localDirectoryMenuRef}
              homeDir={homeDir}
              rootLabel="/"
              mentionQuery={discovery.mentionTriggerQuery}
              onSelectEntry={editor.handleSelectLocalDirectoryMention}
              onNavigateFolder={editor.handleNavigateLocalFolder}
            />
          ) : (
            <ComposerCommandMenu
              items={items}
              resolvedTheme={resolvedTheme}
              isLoading={discovery.isComposerMenuLoading}
              triggerKind={trigger.kind}
              activeItemId={active?.id ?? null}
              onHighlightedItemChange={setHighlight}
              onSelect={editor.onSelectComposerItem}
            />
          )}
        </div>
      ) : null}
      {failed ? (
        <p className="point-ask__source" data-state="failed" role="alert">
          {t("mates:pointAsk_sendFailed")}
        </p>
      ) : null}
      <form
        className="point-ask__line"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {leading}
        <input
          ref={inputRef}
          className="point-ask__input"
          value={prompt}
          placeholder={placeholder}
          aria-label={placeholder}
          readOnly={sending}
          autoComplete="off"
          spellCheck
          onChange={(event) => {
            const { value, selectionStart } = event.currentTarget;
            const caret = selectionStart ?? value.length;
            editor.onPromptChange(
              value,
              collapseExpandedComposerCursor(value, caret),
              caret,
              false,
              [],
            );
            if (skills.length)
              setSkills(filterPromptSkillReferences(value, skills, mate.modelSelection.provider));
            if (mentions.length)
              setMentions(filterPromptProviderMentionReferences(value, mentions));
          }}
          onSelect={(event) => {
            if (!trigger) return;
            const { value, selectionStart, selectionEnd } = event.currentTarget;
            if (
              selectionStart !== selectionEnd ||
              !detectComposerTrigger(value, selectionStart ?? value.length)
            ) {
              setTrigger(null);
              setHighlight(null);
            }
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || sending) return;
            if (!trigger && event.key === "Tab" && onCycleMate && prompt.length === 0) {
              event.preventDefault();
              onCycleMate(event.shiftKey ? -1 : 1);
              return;
            }
            if (!trigger) return;
            const { key } = event;
            if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "Enter" && key !== "Tab")
              return;
            if (
              (key === "Enter" && !active && discovery.isComposerMenuLoading) ||
              editor.onComposerCommandKey(key, event.nativeEvent)
            ) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        />
        <Button
          type="submit"
          variant="prominent"
          size="icon-xs"
          className={COMPOSER_ACTION_CIRCLE_CLASS_NAME}
          aria-label={t("mates:pointAsk_send")}
          disabled={!canSend}
        >
          <ComposerSendArrowIcon aria-hidden className="size-5 shrink-0 translate-y-px" />
        </Button>
      </form>
    </div>
  );
}
